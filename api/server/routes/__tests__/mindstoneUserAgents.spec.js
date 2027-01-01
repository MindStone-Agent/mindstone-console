/**
 * A User's own agents through the Console (console #267): routes/mindstoneUserAgents.js, mounted with the
 * Admin pages' router in the production order (routes/mindstoneMounts.js). Against a stub gateway that
 * records every request as it arrives on the wire and answers in the gateway's own form, this pins:
 * - the three rows forward exactly their gateway paths, for a User and for an Admin, and nothing else does;
 * - the session's own id and real role, signed in request scope over exactly what the gateway received; a User
 *   is never sent as "admin", and identity headers, a query or a body owner from the browser change nothing;
 * - the id rule (^ua-[a-z0-9]{1,61}$), refused with the gateway's own not-found bytes; the gateway's 405 and
 *   404 for what isn't forwarded (the approvals routes among them);
 * - If-Match from ?ifMatch= only, Cache-Control on every answer, the shared per-user limiter;
 * - the answer mapping: 4xx passed through, a 401 or identity refusal a 502 (one create sent, never two),
 *   5xx a generic 502 but for 503 no_models and busy, a timeout a 504 (a DELETE waits 45 s);
 * - the Admin pages' proxy never reaches /user.
 * scripts/mindstone-user-agents-mutation.mjs breaks each rule in the code and checks the test named for it fails.
 *
 * requireJwtAuth and requireCapability are stand-ins, as in mindstoneAgentsProxy.spec.js.
 */
const http = require('http');
const express = require('express');
const request = require('supertest');
const {
  testIdentityKey,
  verifiesFor,
  parseSignature,
  receivedValues,
} = require('../../../../packages/api/src/utils/__tests__/helpers/identity');

jest.mock('@librechat/data-schemas', () => ({
  ...jest.requireActual('@librechat/data-schemas'),
  logger: { error: jest.fn(), warn: jest.fn(), info: jest.fn(), debug: jest.fn() },
}));
jest.mock('~/server/middleware', () => ({
  requireJwtAuth: (req, res, next) =>
    req.user ? next() : res.status(401).json({ message: 'Unauthorized' }),
}));
jest.mock('~/server/middleware/roles/capabilities', () => ({
  requireCapability:
    (capability, options = {}) =>
    (req, res, next) => {
      if (options.platformOnly && req.user.tenantId) {
        return res.status(403).json({ message: 'Forbidden' });
      }
      return req.user.capabilities.includes(capability)
        ? next()
        : res.status(403).json({ message: 'Forbidden' });
    },
}));

const { logger, SystemCapabilities } = require('@librechat/data-schemas');
const { mountMindStoneRoutes } = require('../mindstoneMounts');
const userAgents = require('../mindstoneUserAgents');

const KEY = testIdentityKey();
const SIGNATURE = 'x-mindstone-identity-signature';
const SERVICE_TOKEN = 'service-token-synthetic';
const ADMIN_TOKEN = 'admin-token-synthetic';
const ALL = [
  SystemCapabilities.ACCESS_ADMIN,
  SystemCapabilities.READ_CONFIGS,
  SystemCapabilities.MANAGE_CONFIGS,
];
const NO_STORE = 'private, no-store';
/** An agent etag as the gateway writes one: a strong, quoted 32-digit hex. */
const ETAG = '"0123456789abcdef0123456789abcdef"';
const ETAG_QUERY = `ifMatch=${encodeURIComponent(ETAG)}`;
/** A minted id (ua- and 12), and the longest the gateway's route check takes (ua- and 61, 64 in all). */
const ID = 'ua-aaaaaaaaaaaa';
const LONG_ID = `ua-${'a1b2c3d4e5'.repeat(6)}z`;
/**
 * The gateway's own answers, written here from its source so the router's copies are checked against them:
 * MindStone-Agent packages/mindstone-gateway/src/index.ts AGENT_UNAVAILABLE_BODY, user-api.ts NOT_FOUND and the
 * 405s at the end of handleUserRequest.
 */
const GW_AGENT_UNAVAILABLE = {
  ok: false,
  error: 'there is no agent with that id that this request can use',
  code: 'agent_unavailable',
};
const GW_NOT_FOUND = { ok: false, error: 'not found' };
const GENERIC_502 = { ok: false, error: "the MindStone gateway couldn't handle the request" };
/** The gateway's fixed identity refusals, written from MindStone-Agent identity-signature.ts REFUSAL_TEXT. */
const GW_IDENTITY_REFUSALS = [
  [
    401,
    'identity_signature_required',
    'A request that names a user must be signed by the Console. A script using the service token sends no user or role headers.',
  ],
  [401, 'identity_signature_invalid', "The request's identity signature isn't valid."],
  [
    401,
    'identity_signature_expired',
    "The request's identity signature is outside its time window. Check the Console's and the gateway's clocks, then send it again.",
  ],
  [401, 'identity_signature_replayed', 'This signed request was already used. Send it again.'],
  [
    401,
    'identity_signature_before_restart',
    'The gateway restarted after this request was signed. Send it again.',
  ],
  [403, 'identity_signature_scope', "This identity signature isn't accepted on this route."],
  [
    503,
    'identity_replay_cache_full',
    "The gateway can't check more signed requests right now. Try again shortly.",
  ],
];
/** Headers fetch adds on its own to a request (undici's cache-control and pragma come with an if-match). */
const FETCH_OWN_HEADERS = [
  'accept',
  'accept-encoding',
  'accept-language',
  'cache-control',
  'connection',
  'content-length',
  'host',
  'pragma',
  'sec-fetch-mode',
  'user-agent',
];

/** The five forwards the client makes (client/src/components/MindStone/agents/useAgentsApi.ts). */
const FORWARDS = [
  { method: 'get', path: '', gateway: 'GET /user/agents' },
  { method: 'get', path: '/options', gateway: 'GET /user/agents/options' },
  {
    method: 'post',
    path: '',
    gateway: 'POST /user/agents',
    body: { name: 'Scout', purpose: 'Finds sources.', model: 'stub/chat', rankedRecall: true },
  },
  {
    method: 'patch',
    path: `/${ID}?${ETAG_QUERY}`,
    gateway: `PATCH /user/agents/${ID}`,
    body: { name: 'Scout two', purpose: 'Finds more sources.' },
  },
  { method: 'delete', path: `/${ID}?${ETAG_QUERY}`, gateway: `DELETE /user/agents/${ID}` },
];

/** Signed-in callers by id; each test makes its own, so the per-user limit counts each test on its own. */
const CALLERS = new Map();
let seq = 0;
function caller(role, capabilities = []) {
  const id = `6650f1c2a9b3e4d5f6a7${String((seq += 1)).padStart(4, '0')}`;
  const who = { id, role, capabilities };
  CALLERS.set(id, who);
  return who;
}

let gateway;
let consoleServer;
/** What the gateway received, in order. */
let seen;
/** The gateway's answer to a request: { status, body, type, delayMs }. */
let answer;
let savedEnv;
let savedAgent;
let one;
let two;
let admin;
let custom;

/** An answer as the gateway writes one (index.ts sendJson: two-space JSON, utf-8). */
const gw = (status, body) => ({
  status,
  body: JSON.stringify(body, null, 2),
  type: 'application/json; charset=utf-8',
});

beforeAll(async () => {
  savedEnv = Object.fromEntries(
    [
      'MINDSTONE_GATEWAY_URL',
      'MINDSTONE_GATEWAY_TOKEN',
      'MINDSTONE_ADMIN_TOKEN',
      'MINDSTONE_IDENTITY_SIGNING_KEY',
    ].map((name) => [name, process.env[name]]),
  );
  gateway = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (chunk) => chunks.push(chunk));
    req.on('end', () => {
      seen.push({
        method: req.method,
        url: req.url,
        body: Buffer.concat(chunks),
        headers: req.headers,
      });
      const { status, body, type, delayMs = 0 } = { ...gw(200, { ok: true }), ...answer(req) };
      setTimeout(() => {
        if (res.destroyed) return;
        res.writeHead(status, { 'content-type': type });
        res.end(body);
      }, delayMs);
    });
  });
  await new Promise((resolve) => gateway.listen(0, '127.0.0.1', resolve));
  process.env.MINDSTONE_GATEWAY_URL = `http://127.0.0.1:${gateway.address().port}/v1`;
  process.env.MINDSTONE_GATEWAY_TOKEN = SERVICE_TOKEN;
  process.env.MINDSTONE_ADMIN_TOKEN = ADMIN_TOKEN;
  process.env.MINDSTONE_IDENTITY_SIGNING_KEY = KEY.privateKey;

  const app = express();
  app.use(express.json());
  // As index.js: cookies are parsed before the routers, so a cookie can't decide who is asking either.
  app.use(require('cookie-parser')());
  app.use((req, _res, next) => {
    const who = CALLERS.get(req.headers['x-test-caller']);
    req.user = who ? { ...who } : undefined;
    next();
  });
  // The production order, through the same helper index.js uses.
  mountMindStoneRoutes(app, {
    mindstoneUserAgents: userAgents,
    mindstone: require('../mindstone'),
  });
  app.use('/api/mindstone-plan', require('../mindstonePlan'));
  savedAgent = http.globalAgent;
  http.globalAgent = new http.Agent({ keepAlive: false });
  await new Promise((resolve) => {
    consoleServer = app.listen(0, '127.0.0.1', resolve);
  });
});

afterAll(async () => {
  http.globalAgent = savedAgent;
  await new Promise((resolve) => consoleServer.close(resolve));
  gateway.closeAllConnections?.();
  await new Promise((resolve) => gateway.close(resolve));
  for (const [name, value] of Object.entries(savedEnv)) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
});

beforeEach(() => {
  seen = [];
  answer = () => ({});
  one = caller('USER');
  two = caller('USER');
  admin = caller('ADMIN', ALL);
  // Every admin capability, but a custom role: sent as its own role.
  custom = caller('OPERATORS', ALL);
  jest.clearAllMocks();
});

/** One request from the browser to /api/mindstone/agents<path>, as `who` (undefined: signed out). */
function send(who, method, path, body) {
  const req = request(consoleServer)[method](`/api/mindstone/agents${path}`);
  if (who) req.set('x-test-caller', who.id);
  return body === undefined ? req : req.send(body);
}

/** One request with its path sent exactly as written: no client resolves its dot segments. */
function rawSend(who, method, path, extraHeaders = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        host: '127.0.0.1',
        port: consoleServer.address().port,
        method,
        path,
        headers: { 'x-test-caller': who.id, 'content-type': 'application/json', ...extraHeaders },
      },
      (res) => {
        const chunks = [];
        res.on('data', (chunk) => chunks.push(chunk));
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          let body;
          try {
            body = JSON.parse(text);
          } catch {
            body = text;
          }
          resolve({ status: res.statusCode, body, headers: res.headers });
        });
      },
    );
    req.on('error', reject);
    req.end(method === 'PATCH' ? '{}' : undefined);
  });
}

/** The signature on a received request verifies for exactly what was received. */
function signedAsReceived(received) {
  return verifiesFor(received.headers[SIGNATURE], KEY.publicKey, {
    method: received.method,
    target: received.url,
    body: received.body,
    values: receivedValues(received.headers),
  });
}

/** Runs `fn` with the gateway's address pointing at a port nothing listens on, so a fetch fails outright. */
async function withNothingListening(fn) {
  const closed = http.createServer();
  await new Promise((resolve) => closed.listen(0, '127.0.0.1', resolve));
  const { port } = closed.address();
  await new Promise((resolve) => closed.close(resolve));
  const url = process.env.MINDSTONE_GATEWAY_URL;
  process.env.MINDSTONE_GATEWAY_URL = `http://127.0.0.1:${port}/v1`;
  try {
    return await fn(port);
  } finally {
    process.env.MINDSTONE_GATEWAY_URL = url;
  }
}

/** Holds Date.now still, so a burst falls in one limiter window however slow the host is. */
function holdClock() {
  const now = Date.now();
  return jest.spyOn(Date, 'now').mockReturnValue(now);
}

describe('the route table', () => {
  it('MT1 a User reaches the router: it is mounted ahead of the Admin pages', async () => {
    const res = await send(one, 'get', '');
    expect([res.status, res.body]).toEqual([200, { ok: true }]);
    expect(seen.map((r) => `${r.method} ${r.url}`)).toEqual(['GET /user/agents']);
  });

  it.each(FORWARDS.map((f) => [f.gateway.split(' ')[0], f.path.split('?')[0] || '/', f]))(
    'F forwards: %s %s',
    async (_method, _path, forward) => {
      for (const who of [one, admin]) {
        seen = [];
        const res = await send(who, forward.method, forward.path, forward.body);
        expect([who.role, res.status]).toEqual([who.role, 200]);
        expect(seen).toHaveLength(1);
        // Exactly the gateway path: no query string.
        expect(`${seen[0].method} ${seen[0].url}`).toBe(forward.gateway);
        const sent = seen[0].body.toString('utf8');
        expect(sent).toBe(forward.body ? JSON.stringify(forward.body) : '');
        expect(seen[0].headers['content-type']).toBe(forward.body ? 'application/json' : undefined);
      }
    },
  );

  it('T1 a DELETE waits 45 s for the gateway, every other forward 15 s', () => {
    const waits = {};
    for (const row of userAgents.ROUTES) {
      for (const [method, options] of Object.entries(row.methods)) {
        waits[`${method} ${row.name}`] = options.timeoutMs ?? userAgents.TIMEOUT_MS;
      }
    }
    expect(waits).toEqual({
      'GET list': 15_000,
      'POST list': 15_000,
      'GET options': 15_000,
      'PATCH agent': 15_000,
      'DELETE agent': 45_000,
      'GET conversation-memories': 15_000,
      'POST memory-feedback': 15_000,
    });
  });
});

describe('who the gateway is told', () => {
  it('W1 a User is sent with their own id and role USER, never admin, signed over exactly what was received', async () => {
    for (const forward of FORWARDS) {
      seen = [];
      const res = await send(one, forward.method, forward.path, forward.body);
      expect(res.status).toBe(200);
      const [received] = seen;
      const { headers } = received;
      expect([forward.gateway, headers['x-mindstone-user-id']]).toEqual([forward.gateway, one.id]);
      expect([forward.gateway, headers['x-mindstone-user-role']]).toEqual([
        forward.gateway,
        'USER',
      ]);
      expect(headers.authorization).toBe(`Bearer ${SERVICE_TOKEN}`);
      expect(headers['x-mindstone-admin-token']).toBe(ADMIN_TOKEN);
      for (const name of [
        'x-mindstone-conversation-id',
        'x-mindstone-history',
        'x-mindstone-parent-message-id',
      ]) {
        expect([name, headers[name]]).toEqual([name, undefined]);
      }
      expect(parseSignature(headers[SIGNATURE])).toMatchObject({ scope: 'request', model: null });
      expect([forward.gateway, signedAsReceived(received)]).toEqual([forward.gateway, true]);
      // Signed for USER: the same signature doesn't verify for role admin.
      const values = receivedValues(headers);
      expect(
        verifiesFor(headers[SIGNATURE], KEY.publicKey, {
          method: received.method,
          target: received.url,
          body: received.body,
          values: [values[0], 'admin', ...values.slice(2)],
        }),
      ).toBe(false);
    }
  });

  it("W2 two Users: the second User's request carries their id, never the first's", async () => {
    await send(one, 'get', '');
    await send(two, 'get', '');
    await send(one, 'post', '', FORWARDS[2].body);
    await send(two, 'patch', `/${ID}?${ETAG_QUERY}`, { name: 'Two' });
    expect(seen.map((r) => r.headers['x-mindstone-user-id'])).toEqual([
      one.id,
      two.id,
      one.id,
      two.id,
    ]);
    expect(seen.every(signedAsReceived)).toBe(true);
  });

  it('W3 an Admin is sent with their own id and role ADMIN', async () => {
    for (const forward of FORWARDS) {
      seen = [];
      await send(admin, forward.method, forward.path, forward.body);
      expect([forward.gateway, seen.length]).toEqual([forward.gateway, 1]);
      expect(seen[0].headers['x-mindstone-user-id']).toBe(admin.id);
      expect(seen[0].headers['x-mindstone-user-role']).toBe('ADMIN');
      expect(signedAsReceived(seen[0])).toBe(true);
    }
  });

  it('W4 a custom role with every admin capability is sent as its own role, never admin', async () => {
    for (const forward of FORWARDS) {
      seen = [];
      await send(custom, forward.method, forward.path, forward.body);
      expect([forward.gateway, seen.length]).toEqual([forward.gateway, 1]);
      expect([forward.gateway, seen[0].headers['x-mindstone-user-role']]).toEqual([
        forward.gateway,
        'OPERATORS',
      ]);
      expect(seen[0].headers['x-mindstone-user-id']).toBe(custom.id);
    }
  });

  it('FG1 forged identity from the browser is replaced: headers, signature, query and body owner', async () => {
    for (const forward of FORWARDS) {
      seen = [];
      const path = forward.path.includes('?')
        ? `${forward.path}&userId=${two.id}&role=admin`
        : `${forward.path}?userId=${two.id}&role=admin&ifMatch=${encodeURIComponent(ETAG)}`;
      const body = forward.body
        ? { ...forward.body, ownerKey: `console:${two.id}`, userId: two.id, role: 'admin' }
        : undefined;
      const res = await send(one, forward.method, path, body)
        .set('x-mindstone-user-id', two.id)
        .set('x-mindstone-user-role', 'admin')
        .set(SIGNATURE, 'v1;kid=0000000000000000;ts=1;scope=request;nonce=x;model=;sig=forged')
        .set('x-mindstone-admin-token', 'forged')
        .set('authorization', 'Bearer forged')
        .set('x-mindstone-conversation-id', 'forged-conversation')
        .set('x-mindstone-history', 'forged')
        .set('cookie', `role=admin; userId=${two.id}`)
        .set('x-forwarded-for', '203.0.113.9')
        .set('x-forwarded-host', 'forged.example')
        .set('x-mindstone-agent-id', 'ua-zzzzzzzzzzzz');
      expect(res.status).toBe(200);
      const [received] = seen;
      expect(`${received.method} ${received.url}`).toBe(forward.gateway);
      const { headers } = received;
      expect([forward.gateway, headers['x-mindstone-user-id']]).toEqual([forward.gateway, one.id]);
      expect(headers['x-mindstone-user-role']).toBe('USER');
      expect(headers.authorization).toBe(`Bearer ${SERVICE_TOKEN}`);
      expect(headers['x-mindstone-admin-token']).toBe(ADMIN_TOKEN);
      expect(headers['x-mindstone-conversation-id']).toBeUndefined();
      expect(headers['x-mindstone-history']).toBeUndefined();
      expect(signedAsReceived(received)).toBe(true);
      // Exactly the router's own headers reach the gateway; fetch's own defaults aside, nothing from the browser.
      const writes = forward.gateway.startsWith('PATCH') || forward.gateway.startsWith('DELETE');
      expect([
        forward.gateway,
        Object.keys(headers)
          .filter((name) => !FETCH_OWN_HEADERS.includes(name))
          .sort(),
      ]).toEqual([
        forward.gateway,
        [
          'authorization',
          ...(forward.body ? ['content-type'] : []),
          ...(writes ? ['if-match'] : []),
          'x-mindstone-admin-token',
          'x-mindstone-identity-signature',
          'x-mindstone-user-id',
          'x-mindstone-user-role',
        ].sort(),
      ]);
      // The body goes as sent (the gateway ignores an owner in it); the identity is the session's.
      expect(received.body.toString('utf8')).toBe(body ? JSON.stringify(body) : '');
    }
  });

  it("W5 a refusal of the signed identity is a 502 with the gateway's own sentence and code, never a 401 or 403", async () => {
    for (const [status, code, error] of GW_IDENTITY_REFUSALS) {
      // Any other field the gateway adds (a path, a key id) is not passed on.
      answer = () =>
        gw(status, { ok: false, error, code, detail: '/srv/mindstone/keys/console.pem' });
      for (const forward of FORWARDS) {
        const res = await send(caller('USER'), forward.method, forward.path, forward.body);
        expect([forward.gateway, code, res.status, res.body]).toEqual([
          forward.gateway,
          code,
          502,
          { ok: false, error, code },
        ]);
      }
    }
  });

  it('W8 a 401 with a code the Console does not know, or a known code with other text, is the generic 502', async () => {
    const [, knownCode, knownText] = GW_IDENTITY_REFUSALS[0];
    const answers = [
      [
        401,
        {
          ok: false,
          error: 'No such key at /srv/mindstone/keys/console.pem.',
          code: 'key_missing',
        },
      ],
      [401, { ok: false, error: knownText, code: 'something_new' }],
      [401, { ok: false, error: `${knownText} (/srv/mindstone/data)`, code: knownCode }],
      [403, { ok: false, error: `${knownText} at 10.0.0.5`, code: 'identity_signature_scope' }],
      [503, { ok: false, error: 'Retry later.', code: 'identity_replay_cache_full' }],
      // Another code's sentence, the sentence padded, and the sentence in a form NFKC folds.
      [401, { ok: false, error: GW_IDENTITY_REFUSALS[1][2], code: knownCode }],
      [401, { ok: false, error: `${knownText} `, code: knownCode }],
      [401, { ok: false, error: knownText.replace('.', '\uFF0E'), code: knownCode }],
    ];
    for (const [status, body] of answers) {
      answer = () => gw(status, body);
      for (const forward of FORWARDS) {
        const res = await send(caller('USER'), forward.method, forward.path, forward.body);
        expect([forward.gateway, status, body.code, res.status, res.body]).toEqual([
          forward.gateway,
          status,
          body.code,
          502,
          GENERIC_502,
        ]);
      }
    }
  });

  it('W7 the gateway not configured: 503, and nothing is sent', async () => {
    for (const name of [
      'MINDSTONE_GATEWAY_URL',
      'MINDSTONE_GATEWAY_TOKEN',
      'MINDSTONE_ADMIN_TOKEN',
    ]) {
      const saved = process.env[name];
      delete process.env[name];
      try {
        const res = await send(caller('USER'), 'get', '');
        expect([name, res.status, res.body, res.headers['cache-control']]).toEqual([
          name,
          503,
          { ok: false, error: 'the MindStone gateway is not configured' },
          NO_STORE,
        ]);
      } finally {
        process.env[name] = saved;
      }
    }
    expect(seen).toEqual([]);
  });

  it('W6 signed out: 401, and nothing reaches the gateway', async () => {
    for (const forward of FORWARDS) {
      const res = await send(undefined, forward.method, forward.path, forward.body);
      expect([forward.gateway, res.status]).toEqual([forward.gateway, 401]);
    }
    expect(seen).toEqual([]);
  });
});

/** The spec's own copy of the gateway's own answers for the five methods, by name; a forwarded pair names the request the gateway sees. */
const AGENTS = '/api/mindstone/agents';
const RS1_ANSWERS = {
  NF: [404, GW_NOT_FOUND],
  UA: [404, GW_AGENT_UNAVAILABLE],
  A405: [
    405,
    { ok: false, error: 'This route takes PATCH or DELETE.', code: 'method_not_allowed' },
  ],
  L405: [405, { ok: false, error: 'This route takes GET or POST.', code: 'method_not_allowed' }],
  O405: [405, { ok: false, error: 'This route takes GET.', code: 'method_not_allowed' }],
  // A mount spelled differently is no match for this router: the Admin pages' router answers, and nothing is sent.
  ADMIN: [403, { message: 'Forbidden' }],
};
const RS1_METHODS = ['GET', 'POST', 'PATCH', 'DELETE', 'PUT'];
/**
 * Every spelling of a path under the mount, and for each method the gateway's answer to the same path under /user
 * at MindStone-Agent 62daf41a: its own not-found (NF), agent_unavailable (UA), its 405s, or the one request it
 * would take as that route. The gateway reads its path with new URL(...).pathname, so a query or a fragment is
 * not part of it, dot segments are resolved, and an empty segment is no route.
 */
const RS1_TABLE = [
  [`${AGENTS}`, [`GET /user/agents`, `POST /user/agents`, 'L405', 'L405', 'L405']],
  [`${AGENTS}/`, ['NF', 'NF', 'NF', 'NF', 'NF']],
  [`${AGENTS}//`, ['NF', 'NF', 'NF', 'NF', 'NF']],
  [`${AGENTS}%2F`, ['ADMIN', 'ADMIN', 'ADMIN', 'ADMIN', 'ADMIN']],
  [`${AGENTS}%2f`, ['ADMIN', 'ADMIN', 'ADMIN', 'ADMIN', 'ADMIN']],
  [`${AGENTS}/%2F`, ['A405', 'A405', 'UA', 'UA', 'A405']],
  [`${AGENTS}/%2f`, ['A405', 'A405', 'UA', 'UA', 'A405']],
  [`${AGENTS}%252F`, ['ADMIN', 'ADMIN', 'ADMIN', 'ADMIN', 'ADMIN']],
  [`${AGENTS}/%252F`, ['A405', 'A405', 'UA', 'UA', 'A405']],
  [`${AGENTS};x`, ['ADMIN', 'ADMIN', 'ADMIN', 'ADMIN', 'ADMIN']],
  [`${AGENTS}/;x`, ['A405', 'A405', 'UA', 'UA', 'A405']],
  [`${AGENTS}/.`, ['NF', 'NF', 'NF', 'NF', 'NF']],
  [`${AGENTS}/..`, ['NF', 'NF', 'NF', 'NF', 'NF']],
  [`${AGENTS}/./`, ['NF', 'NF', 'NF', 'NF', 'NF']],
  // Encoded dot segments: the gateway's parser resolves %2e as it does '.'.
  [`${AGENTS}/%2e`, ['NF', 'NF', 'NF', 'NF', 'NF']],
  [`${AGENTS}/%2E%2E`, ['NF', 'NF', 'NF', 'NF', 'NF']],
  [`${AGENTS}/.%2e`, ['NF', 'NF', 'NF', 'NF', 'NF']],
  [`${AGENTS}/%2e/options`, [`GET /user/agents/options`, 'O405', 'O405', 'O405', 'O405']],
  [
    `${AGENTS}/x/%2E%2E/${ID}`,
    ['A405', 'A405', `PATCH /user/agents/${ID}`, `DELETE /user/agents/${ID}`, 'A405'],
  ],
  // A backslash: the gateway's parser reads it as '/' in an http URL.
  [`${AGENTS}/x\\..\\options`, [`GET /user/agents/options`, 'O405', 'O405', 'O405', 'O405']],
  [`${AGENTS}/${ID}\\`, ['NF', 'NF', 'NF', 'NF', 'NF']],
  [`${AGENTS}/options`, [`GET /user/agents/options`, 'O405', 'O405', 'O405', 'O405']],
  [`${AGENTS}/options%2F`, ['A405', 'A405', 'UA', 'UA', 'A405']],
  [`${AGENTS}/options%2f`, ['A405', 'A405', 'UA', 'UA', 'A405']],
  [`${AGENTS}/%2Foptions`, ['A405', 'A405', 'UA', 'UA', 'A405']],
  [`${AGENTS}/options%252F`, ['A405', 'A405', 'UA', 'UA', 'A405']],
  [`${AGENTS}/options/`, ['NF', 'NF', 'NF', 'NF', 'NF']],
  [`${AGENTS}//options`, ['NF', 'NF', 'NF', 'NF', 'NF']],
  [`${AGENTS}/options//`, ['NF', 'NF', 'NF', 'NF', 'NF']],
  [`${AGENTS}/options;x`, ['A405', 'A405', 'UA', 'UA', 'A405']],
  [`${AGENTS}/option%73`, ['A405', 'A405', 'UA', 'UA', 'A405']],
  [`${AGENTS}/%6Fptions`, ['A405', 'A405', 'UA', 'UA', 'A405']],
  [`${AGENTS}/./options`, [`GET /user/agents/options`, 'O405', 'O405', 'O405', 'O405']],
  [`${AGENTS}/options/.`, ['NF', 'NF', 'NF', 'NF', 'NF']],
  [`${AGENTS}/options/..`, ['NF', 'NF', 'NF', 'NF', 'NF']],
  [`${AGENTS}/x/../options`, [`GET /user/agents/options`, 'O405', 'O405', 'O405', 'O405']],
  [`${AGENTS}/OPTIONS`, ['A405', 'A405', 'UA', 'UA', 'A405']],
  [
    `${AGENTS}/${ID}`,
    ['A405', 'A405', `PATCH /user/agents/${ID}`, `DELETE /user/agents/${ID}`, 'A405'],
  ],
  [`${AGENTS}/${ID}%2F`, ['A405', 'A405', 'UA', 'UA', 'A405']],
  [`${AGENTS}/${ID}%2f`, ['A405', 'A405', 'UA', 'UA', 'A405']],
  [`${AGENTS}/%2F${ID}`, ['A405', 'A405', 'UA', 'UA', 'A405']],
  [`${AGENTS}/${ID}%252F`, ['A405', 'A405', 'UA', 'UA', 'A405']],
  [`${AGENTS}/${ID}/`, ['NF', 'NF', 'NF', 'NF', 'NF']],
  [`${AGENTS}//${ID}`, ['NF', 'NF', 'NF', 'NF', 'NF']],
  [`${AGENTS}/${ID}//`, ['NF', 'NF', 'NF', 'NF', 'NF']],
  [`${AGENTS}/${ID};x`, ['A405', 'A405', 'UA', 'UA', 'A405']],
  [`${AGENTS}/ua-%61bc`, ['A405', 'A405', 'UA', 'UA', 'A405']],
  [`${AGENTS}/${ID}/.`, ['NF', 'NF', 'NF', 'NF', 'NF']],
  [`${AGENTS}/${ID}/..`, ['NF', 'NF', 'NF', 'NF', 'NF']],
  [
    `${AGENTS}/./${ID}`,
    ['A405', 'A405', `PATCH /user/agents/${ID}`, `DELETE /user/agents/${ID}`, 'A405'],
  ],
  [
    `${AGENTS}/x/../${ID}`,
    ['A405', 'A405', `PATCH /user/agents/${ID}`, `DELETE /user/agents/${ID}`, 'A405'],
  ],
  [`/api/mindstone/agent%73`, ['ADMIN', 'ADMIN', 'ADMIN', 'ADMIN', 'ADMIN']],
  [`/api/mindstone/Agents`, ['NF', 'NF', 'NF', 'NF', 'NF']],
  [`/api/mindstone/Agents/options`, ['NF', 'NF', 'NF', 'NF', 'NF']],
  [`/api/mindstone/AGENTS/${ID}`, ['NF', 'NF', 'NF', 'NF', 'NF']],
  [`${AGENTS}?a=1`, [`GET /user/agents`, `POST /user/agents`, 'L405', 'L405', 'L405']],
  [`${AGENTS}?a=/../b`, [`GET /user/agents`, `POST /user/agents`, 'L405', 'L405', 'L405']],
  [`${AGENTS}?a=%2F..%2Fb`, [`GET /user/agents`, `POST /user/agents`, 'L405', 'L405', 'L405']],
  [`${AGENTS}#frag`, [`GET /user/agents`, `POST /user/agents`, 'L405', 'L405', 'L405']],
  [`${AGENTS}#/../x`, [`GET /user/agents`, `POST /user/agents`, 'L405', 'L405', 'L405']],
  [`${AGENTS}?a=b#c`, [`GET /user/agents`, `POST /user/agents`, 'L405', 'L405', 'L405']],
  [`${AGENTS}?a?b`, [`GET /user/agents`, `POST /user/agents`, 'L405', 'L405', 'L405']],
  [`${AGENTS}/?a=1`, ['NF', 'NF', 'NF', 'NF', 'NF']],
  [`${AGENTS}/..?a=1`, ['NF', 'NF', 'NF', 'NF', 'NF']],
  [`${AGENTS}/options?a=1`, [`GET /user/agents/options`, 'O405', 'O405', 'O405', 'O405']],
  [`${AGENTS}/options?a=/../x`, [`GET /user/agents/options`, 'O405', 'O405', 'O405', 'O405']],
  [`${AGENTS}/options?a=%2e%2e/x`, [`GET /user/agents/options`, 'O405', 'O405', 'O405', 'O405']],
  [`${AGENTS}/options#frag`, [`GET /user/agents/options`, 'O405', 'O405', 'O405', 'O405']],
  [`${AGENTS}/options#/../x`, [`GET /user/agents/options`, 'O405', 'O405', 'O405', 'O405']],
  [`${AGENTS}/options?a=b#c`, [`GET /user/agents/options`, 'O405', 'O405', 'O405', 'O405']],
  [`${AGENTS}/options%3Fa=1`, ['A405', 'A405', 'UA', 'UA', 'A405']],
  [`${AGENTS}/options%23frag`, ['A405', 'A405', 'UA', 'UA', 'A405']],
  [
    `${AGENTS}/${ID}?a=1`,
    ['A405', 'A405', `PATCH /user/agents/${ID}`, `DELETE /user/agents/${ID}`, 'A405'],
  ],
  [
    `${AGENTS}/${ID}?a=/../b`,
    ['A405', 'A405', `PATCH /user/agents/${ID}`, `DELETE /user/agents/${ID}`, 'A405'],
  ],
  [
    `${AGENTS}/${ID}#frag`,
    ['A405', 'A405', `PATCH /user/agents/${ID}`, `DELETE /user/agents/${ID}`, 'A405'],
  ],
  [
    `${AGENTS}/${ID}?a=b#c`,
    ['A405', 'A405', `PATCH /user/agents/${ID}`, `DELETE /user/agents/${ID}`, 'A405'],
  ],
  [`${AGENTS}/${ID}%3Fa=1`, ['A405', 'A405', 'UA', 'UA', 'A405']],
  [`${AGENTS}/${ID}%23frag`, ['A405', 'A405', 'UA', 'UA', 'A405']],
  [`${AGENTS}/x/../options?a=/../b`, [`GET /user/agents/options`, 'O405', 'O405', 'O405', 'O405']],
];

describe('the id rule and what is not forwarded', () => {
  it('ID1 a 61-character id after ua- reaches the gateway, on PATCH and DELETE', async () => {
    expect(LONG_ID).toHaveLength(64);
    for (const method of ['patch', 'delete']) {
      seen = [];
      const res = await send(
        one,
        method,
        `/${LONG_ID}?${ETAG_QUERY}`,
        method === 'patch' ? {} : undefined,
      );
      expect([method, res.status]).toEqual([method, 200]);
      expect(seen.map((r) => `${r.method} ${r.url}`)).toEqual([
        `${method.toUpperCase()} /user/agents/${LONG_ID}`,
      ]);
    }
  });

  it("ID2 an id outside the gateway's check gets its not-found answer, and nothing reaches the gateway", async () => {
    const ids = [
      `ua-${'a'.repeat(62)}`,
      'ua-',
      'UA-abc',
      'Ua-abc',
      'ua-ABC',
      'ua-a_b',
      'ua-a-b',
      'ua-a.b',
      'ua-a%2Fb',
      'ua-a%00',
      'ua-a%20',
      encodeURIComponent('ua-١٢٣'),
      'ua-%E0%A4%A',
      'ua-%61bc',
      '%75%61%2d%61%62%63',
      'agent',
      'default',
    ];
    for (const id of ids) {
      for (const method of ['patch', 'delete']) {
        const res = await send(
          caller('USER'),
          method,
          `/${id}?${ETAG_QUERY}`,
          method === 'patch' ? {} : undefined,
        );
        expect([method, id, res.status, res.body]).toEqual([method, id, 404, GW_AGENT_UNAVAILABLE]);
      }
    }
    expect(seen).toEqual([]);
  });

  it("ID3 the router's refusal has the same bytes as the gateway's not-found passed through", async () => {
    answer = () => gw(404, GW_AGENT_UNAVAILABLE);
    const passed = await send(one, 'patch', `/${ID}?${ETAG_QUERY}`, {});
    const passedOther = await send(one, 'delete', '/ua-zzzzzzzzzzzz');
    expect(seen).toHaveLength(2);
    const refused = await send(one, 'patch', `/ua-${'a'.repeat(62)}?${ETAG_QUERY}`, {});
    const refusedCase = await send(one, 'delete', '/UA-abc');
    expect(seen).toHaveLength(2);
    const form = (res) => [
      res.status,
      res.text,
      res.headers['content-type'],
      res.headers['cache-control'],
    ];
    expect(form(passed)).toEqual([
      404,
      JSON.stringify(GW_AGENT_UNAVAILABLE),
      'application/json; charset=utf-8',
      NO_STORE,
    ]);
    expect(form(passedOther)).toEqual(form(passed));
    expect(form(refused)).toEqual(form(passed));
    expect(form(refusedCase)).toEqual(form(passed));
  });

  it("ID4 the approvals routes and every other path get the gateway's plain not-found, never forwarded", async () => {
    const paths = [
      ['get', `/${ID}/approvals`],
      ['get', `/${ID}/approvals?all=1`],
      ['post', `/${ID}/approvals/0b6f3c8e-2a41-4c7e-9d3b-5f1e2a7c9d00/approve`],
      ['post', `/${ID}/approvals/0b6f3c8e-2a41-4c7e-9d3b-5f1e2a7c9d00/reject`],
      ['get', `/${ID}/x`],
      ['patch', `/${ID}/`],
      ['get', '/options/x'],
      ['get', '/options/'],
      ['get', '//options'],
      ['delete', `/x/${ID}`],
      // Only the two memory-mark routes are forwarded (console #432): no other memory or conversation path.
      ['get', `/${ID}/memory/weights?id=memory%3Amemory%2Fa.md`],
      ['post', `/${ID}/memory/settings`],
      ['get', `/${ID}/memory/learned`],
      ['get', `/${ID}/conversations/c1/plan`],
      ['get', `/${ID}/conversations/c1`],
      ['get', `/${ID}/conversations/c1/memories/x`],
      ['post', `/${ID}/memory/feedback/x`],
    ];
    for (const [method, path] of paths) {
      const res = await send(caller('USER'), method, path, method === 'get' ? undefined : {});
      expect([method, path, res.status, res.body]).toEqual([method, path, 404, GW_NOT_FOUND]);
    }
    expect(seen).toEqual([]);
  });

  it("MA1 a method a route doesn't take gets the gateway's own 405, and nothing reaches the gateway", async () => {
    const list = 'This route takes GET or POST.';
    const options = 'This route takes GET.';
    const agent = 'This route takes PATCH or DELETE.';
    const cases = [
      ['put', '', list],
      ['patch', '', list],
      ['delete', '', list],
      ['post', '/options', options],
      ['delete', '/options', options],
      ['get', `/${ID}`, agent],
      ['post', `/${ID}`, agent],
      ['put', `/${ID}`, agent],
      // The gateway checks the method before the id.
      ['get', '/UA-BAD', agent],
    ];
    for (const [method, path, error] of cases) {
      const res = await send(caller('USER'), method, path, method === 'get' ? undefined : {});
      expect([method, path, res.status, res.body]).toEqual([
        method,
        path,
        405,
        { ok: false, error, code: 'method_not_allowed' },
      ]);
    }
    expect(seen).toEqual([]);
  });

  it('LT1 a percent-encoded literal segment is an id, as at the gateway: GET and PATCH on /option%73 get its own answers', async () => {
    for (const path of ['/option%73', '/%6Fptions']) {
      const get = await send(caller('USER'), 'get', path);
      expect([path, get.status, get.body]).toEqual([
        path,
        405,
        { ok: false, error: 'This route takes PATCH or DELETE.', code: 'method_not_allowed' },
      ]);
      const patch = await send(caller('USER'), 'patch', path, {});
      expect([path, patch.status, patch.body]).toEqual([path, 404, GW_AGENT_UNAVAILABLE]);
    }
    expect(seen).toEqual([]);
  });

  it("RS1 each spelling of a route is read as the gateway reads its own path, on every method and under any Host: anything it doesn't take as that route gets its own answer, and nothing else is sent", async () => {
    expect(RS1_TABLE.length * RS1_METHODS.length).toBe(395);
    for (const headers of [
      {},
      { host: 'evil.example' },
      { host: 'evil.example:8080' },
      { host: 'not a host:99' },
      { 'x-forwarded-host': 'not a host:99', 'x-forwarded-proto': 'not a scheme' },
    ]) {
      for (const [path, answers] of RS1_TABLE) {
        for (const [i, method] of RS1_METHODS.entries()) {
          seen = [];
          const res = await rawSend(caller('USER'), method, path, headers);
          const refusal = RS1_ANSWERS[answers[i]];
          expect([
            headers,
            method,
            path,
            res.status,
            res.body,
            seen.map((r) => `${r.method} ${r.url}`),
          ]).toEqual([
            headers,
            method,
            path,
            ...(refusal ? [refusal[0], refusal[1], []] : [200, { ok: true }, [answers[i]]]),
          ]);
        }
      }
    }
  });

  it("AP1 the Admin pages' proxy never reaches the gateway's /user routes", async () => {
    const cases = [
      ['get', '/api/mindstone/admin/user/agents'],
      ['post', '/api/mindstone/admin/user/agents'],
      ['patch', `/api/mindstone/admin/user/agents/${ID}?${ETAG_QUERY}`],
      ['delete', `/api/mindstone/admin/user/agents/${ID}?${ETAG_QUERY}`],
      ['get', '/api/mindstone/admin/..%2Fuser/agents'],
      ['get', '/api/mindstone/admin/x%2F..%2F..%2Fuser/agents'],
    ];
    for (const [method, path] of cases) {
      const req = request(consoleServer)[method](path).set('x-test-caller', admin.id);
      const res = await (method === 'get' ? req : req.send({}));
      expect([method, path, res.status, res.body]).toEqual([
        method,
        path,
        404,
        { ok: false, error: 'unknown MindStone admin endpoint' },
      ]);
    }
    for (const path of [
      '/api/mindstone/admin/../user/agents',
      '/api/mindstone/admin/%2e%2e/user/agents',
      `/api/mindstone/admin/%2e%2e/user/agents/${ID}`,
    ]) {
      const res = await rawSend(admin, 'GET', path);
      expect([path, res.status, res.body]).toEqual([
        path,
        404,
        { ok: false, error: 'unknown MindStone admin endpoint' },
      ]);
    }
    expect(seen).toEqual([]);
  });
});

describe('If-Match', () => {
  it('IM1 PATCH and DELETE carry ?ifMatch= to the gateway as If-Match', async () => {
    for (const method of ['patch', 'delete']) {
      seen = [];
      const res = await send(
        one,
        method,
        `/${ID}?${ETAG_QUERY}`,
        method === 'patch' ? {} : undefined,
      );
      expect(res.status).toBe(200);
      expect([method, seen[0].headers['if-match'], seen[0].url]).toEqual([
        method,
        ETAG,
        `/user/agents/${ID}`,
      ]);
      expect(signedAsReceived(seen[0])).toBe(true);
    }
  });

  it("IM2 without ?ifMatch= no If-Match is sent, and the gateway's 428 reaches the page", async () => {
    answer = (req) =>
      req.headers['if-match']
        ? gw(200, { ok: true })
        : gw(428, {
            ok: false,
            error: 'Send the etag read with the agent (If-Match).',
            code: 'etag_required',
          });
    for (const method of ['patch', 'delete']) {
      seen = [];
      const res = await send(one, method, `/${ID}`, method === 'patch' ? {} : undefined);
      expect([method, seen.length]).toEqual([method, 1]);
      expect(seen[0].headers['if-match']).toBeUndefined();
      expect([method, res.status, res.body.code]).toEqual([method, 428, 'etag_required']);
    }
  });

  it('IM3 a weak, wildcard or malformed ifMatch is refused with 400, never sent on or dropped', async () => {
    const values = [
      '*',
      `W/${ETAG}`,
      '0123abc',
      '"0123ABC"',
      `${ETAG},${ETAG}`,
      '',
      `"${'a'.repeat(99)}"`,
    ];
    for (const method of ['patch', 'delete']) {
      for (const value of values) {
        const res = await send(
          caller('USER'),
          method,
          `/${ID}?ifMatch=${encodeURIComponent(value)}`,
          method === 'patch' ? {} : undefined,
        );
        expect([method, value, res.status, res.body]).toEqual([
          method,
          value,
          400,
          { ok: false, error: 'ifMatch must be the etag the page read' },
        ]);
      }
      const twice = await send(
        caller('USER'),
        method,
        `/${ID}?${ETAG_QUERY}&${ETAG_QUERY}`,
        method === 'patch' ? {} : undefined,
      );
      expect([method, 'twice', twice.status]).toEqual([method, 'twice', 400]);
    }
    expect(seen).toEqual([]);
  });

  it("IM4 the browser's own If-Match header is never sent, nor ifMatch on a route that doesn't take it", async () => {
    await send(one, 'patch', `/${ID}`, {}).set('if-match', ETAG);
    await send(one, 'delete', `/${ID}`).set('if-match', ETAG);
    await send(one, 'patch', `/${ID}?${ETAG_QUERY}`, {}).set(
      'if-match',
      '"ffffffffffffffffffffffffffffffff"',
    );
    await send(one, 'get', `?${ETAG_QUERY}`);
    await send(one, 'post', `?${ETAG_QUERY}`, {});
    expect(seen.map((r) => [r.method, r.url, r.headers['if-match']])).toEqual([
      ['PATCH', `/user/agents/${ID}`, undefined],
      ['DELETE', `/user/agents/${ID}`, undefined],
      ['PATCH', `/user/agents/${ID}`, ETAG],
      ['GET', '/user/agents', undefined],
      ['POST', '/user/agents', undefined],
    ]);
  });
});

describe('cache and limiter', () => {
  it('C1 Cache-Control: private, no-store on every answer, refusals included', async () => {
    const answers = [];
    const take = async (label, pending) => {
      const res = await pending;
      answers.push([label, res.status, res.headers['cache-control']]);
    };
    await take('forward', send(caller('USER'), 'get', ''));
    await take('created', send(caller('USER'), 'post', '', {}));
    await take('ifMatch', send(caller('USER'), 'patch', `/${ID}?ifMatch=*`, {}));
    await take('signed out', send(undefined, 'get', ''));
    await take('bad id', send(caller('USER'), 'delete', '/UA-x'));
    await take('no row', send(caller('USER'), 'get', `/${ID}/approvals`));
    await take('method', send(caller('USER'), 'put', '', {}));
    answer = () => gw(500, { ok: false, error: 'the user API hit an internal error' });
    await take('5xx', send(caller('USER'), 'get', ''));
    answer = () => gw(503, { ok: false, error: 'Busy.', code: 'busy' });
    await take('503 busy', send(caller('USER'), 'get', ''));
    answer = () => gw(412, { ok: false, error: 'Stale.', code: 'stale' });
    await take('4xx', send(caller('USER'), 'patch', `/${ID}?${ETAG_QUERY}`, {}));
    answer = () =>
      gw(401, { ok: false, error: GW_IDENTITY_REFUSALS[1][2], code: GW_IDENTITY_REFUSALS[1][1] });
    await take('identity 502', send(caller('USER'), 'get', ''));
    answer = () => gw(401, { ok: false, error: 'the admin API needs the admin credential' });
    await take('credential 502', send(caller('USER'), 'get', ''));
    answer = () => gw(401, { ok: false, error: 'No such key.', code: 'key_missing' });
    await take('unknown 401 502', send(caller('USER'), 'get', ''));
    answer = () => gw(401, { ok: false, error: 'Other text.', code: GW_IDENTITY_REFUSALS[1][1] });
    await take('altered identity 502', send(caller('USER'), 'get', ''));
    answer = () => ({ status: 200, body: '<html>', type: 'text/html' });
    await take('not JSON 502', send(caller('USER'), 'get', ''));
    await withNothingListening(() => take('fetch error 502', send(caller('USER'), 'get', '')));
    answer = () => ({});
    const clock = holdClock();
    try {
      const burst = caller('USER');
      for (let i = 0; i < 10; i += 1) await send(burst, 'get', '/options');
      await take('limited', send(burst, 'get', '/options'));
    } finally {
      clock.mockRestore();
    }
    const row = userAgents.ROUTES.find((r) => r.name === 'options');
    row.methods.GET.timeoutMs = 150;
    answer = () => ({ delayMs: 600 });
    try {
      await take('timeout', send(caller('USER'), 'get', '/options'));
    } finally {
      delete row.methods.GET.timeoutMs;
    }
    expect(answers.map(([label, status]) => [label, status])).toEqual([
      ['forward', 200],
      ['created', 200],
      ['ifMatch', 400],
      ['signed out', 401],
      ['bad id', 404],
      ['no row', 404],
      ['method', 405],
      ['5xx', 502],
      ['503 busy', 503],
      ['4xx', 412],
      ['identity 502', 502],
      ['credential 502', 502],
      ['unknown 401 502', 502],
      ['altered identity 502', 502],
      ['not JSON 502', 502],
      ['fetch error 502', 502],
      ['limited', 429],
      ['timeout', 504],
    ]);
    for (const [label, , cacheControl] of answers) {
      expect([label, cacheControl]).toEqual([label, NO_STORE]);
    }
  });

  describe('the per-user limiter', () => {
    let clock;
    beforeEach(() => {
      clock = holdClock();
    });
    afterEach(() => clock.mockRestore());

    it('L1 the 11th request in a second from one user is 429, and the gateway saw 10', async () => {
      const statuses = [];
      for (let i = 0; i < 11; i += 1) statuses.push((await send(one, 'get', '')).status);
      expect(statuses).toEqual([...Array(10).fill(200), 429]);
      const limited = await send(one, 'post', '', {});
      expect([limited.status, limited.body]).toEqual([
        429,
        {
          ok: false,
          error: 'Too many requests to MindStone. Try again in a moment.',
          code: 'rate_limited',
        },
      ]);
      expect(seen).toHaveLength(10);
    });

    it("L2 the count is shared with the plan route, and one user's count never holds back another", async () => {
      answer = () => gw(200, { ok: true, items: [] });
      for (let i = 0; i < 10; i += 1) {
        const res = await request(consoleServer)
          .get('/api/mindstone-plan/conversations/c1')
          .set('x-test-caller', one.id);
        expect(res.status).toBe(200);
      }
      expect((await send(one, 'get', '')).status).toBe(429);
      expect((await send(two, 'get', '')).status).toBe(200);
      expect(seen.filter((r) => r.url.startsWith('/user/'))).toHaveLength(1);
    });
  });
});

describe('the answer mapping', () => {
  it("X1 the gateway's 4xx and 2xx JSON pass through as sent", async () => {
    const cases = [
      [
        'post',
        '',
        400,
        {
          ok: false,
          error:
            "A User's agents need the user they belong to (x-mindstone-user-id) and their role (x-mindstone-user-role).",
          code: 'user_required',
        },
      ],
      ['post', '', 400, { ok: false, error: 'the request body must be a JSON object' }],
      [
        'patch',
        `/${ID}?${ETAG_QUERY}`,
        403,
        { ok: false, error: 'This model stays fixed.', code: 'model_fixed', field: 'model' },
      ],
      ['patch', `/${ID}?${ETAG_QUERY}`, 404, GW_AGENT_UNAVAILABLE],
      ['get', '', 404, GW_NOT_FOUND],
      [
        'get',
        '/options',
        405,
        { ok: false, error: 'This route takes GET.', code: 'method_not_allowed' },
      ],
      [
        'post',
        '',
        409,
        {
          ok: false,
          error: 'You already have an agent with that name.',
          code: 'name_taken',
          field: 'name',
        },
      ],
      [
        'delete',
        `/${ID}?${ETAG_QUERY}`,
        412,
        { ok: false, error: 'The agent changed since you read it.', code: 'stale' },
      ],
      [
        'post',
        '',
        422,
        { ok: false, error: 'A name is 1 to 60 characters.', code: 'name_invalid', field: 'name' },
      ],
      [
        'delete',
        `/${ID}`,
        428,
        {
          ok: false,
          error: 'Send the etag read with the agent (If-Match).',
          code: 'etag_required',
        },
      ],
      ['post', '', 201, { ok: true, agent: { id: ID, name: 'Scout', etag: ETAG } }],
      [
        'delete',
        `/${ID}?${ETAG_QUERY}`,
        202,
        { ok: true, removed: ID, finished: false, error: 'Send the removal again.' },
      ],
    ];
    for (const [method, path, status, body] of cases) {
      answer = () => gw(status, body);
      const res = await send(
        caller('USER'),
        method,
        path,
        method === 'get' || method === 'delete' ? undefined : {},
      );
      expect([method, path, res.status, res.body]).toEqual([method, path, status, body]);
    }
  });

  it('X2 any other 5xx is a generic 502, with none of the gateway text', async () => {
    const cases = [
      [500, { ok: false, error: 'the user API hit an internal error' }],
      [
        503,
        {
          ok: false,
          error: 'The model list is invalid at /srv/x.',
          code: 'model_list_invalid',
          field: 'model',
        },
      ],
      [
        503,
        {
          ok: false,
          error: 'The agents folder at /srv/agents is odd.',
          code: 'agents_unavailable',
        },
      ],
      [503, { ok: false, error: 'Files at /srv/agents/x.', code: 'agent_files_unavailable' }],
      [503, { ok: false, error: 'identity at /srv', code: 'something_else' }],
      [502, { ok: false, error: 'upstream at /srv' }],
      [504, { ok: false, error: 'upstream at /srv' }],
    ];
    for (const [status, body] of cases) {
      answer = () => gw(status, body);
      for (const forward of [FORWARDS[0], FORWARDS[2]]) {
        const res = await send(caller('USER'), forward.method, forward.path, forward.body);
        expect([status, body.code, res.status, res.body]).toEqual([
          status,
          body.code,
          502,
          GENERIC_502,
        ]);
        expect(res.text).not.toContain('/srv');
      }
    }
  });

  it('X3 503 no_models and 503 busy are shown as sent; anything else in them is the generic 502', async () => {
    const noModels = {
      ok: false,
      error: 'No model is set up for new agents yet. Ask your administrator to set one.',
      code: 'no_models',
      field: 'model',
    };
    const busy = {
      ok: false,
      error: 'Another change to the agents is in progress. Try again in a moment.',
      code: 'busy',
    };
    for (const [forward, body] of [
      [FORWARDS[2], noModels],
      [FORWARDS[2], busy],
      [FORWARDS[3], busy],
      [FORWARDS[4], busy],
    ]) {
      answer = () => gw(503, body);
      const res = await send(caller('USER'), forward.method, forward.path, forward.body);
      expect([forward.gateway, body.code, res.status, res.body]).toEqual([
        forward.gateway,
        body.code,
        503,
        body,
      ]);
    }
    answer = () => gw(503, { ok: false, error: { text: 'busy' }, code: 'busy' });
    const odd = await send(one, 'post', '', {});
    expect([odd.status, odd.body]).toEqual([502, GENERIC_502]);
    // A 503 no_models with no sentence is not shown either.
    answer = () => gw(503, { ok: false, code: 'no_models' });
    const blank = await send(one, 'post', '', {});
    expect([blank.status, blank.body]).toEqual([502, GENERIC_502]);
  });

  it("X4 a gateway 401 for the Console's credentials is a 502, never a 401", async () => {
    const cases = [
      { ok: false, error: 'the admin API needs the admin credential' },
      { ok: false, error: 'unauthorized' },
    ];
    for (const body of cases) {
      answer = () => gw(401, body);
      for (const forward of FORWARDS) {
        const res = await send(caller('USER'), forward.method, forward.path, forward.body);
        expect([forward.gateway, body.error, res.status, res.body]).toEqual([
          forward.gateway,
          body.error,
          502,
          { ok: false, error: "the MindStone gateway refused the Console's credentials" },
        ]);
      }
    }
  });

  it('X4b a create answered 401 by the gateway: the browser gets 502, and exactly one create reached the gateway', async () => {
    answer = () => gw(401, { ok: false, error: 'the admin API needs the admin credential' });
    const res = await send(one, 'post', '', FORWARDS[2].body);
    expect(res.status).toBe(502);
    expect(seen.filter((r) => r.method === 'POST' && r.url === '/user/agents')).toHaveLength(1);
    expect(seen).toHaveLength(1);
  });

  it("X5 an answer that isn't a JSON object, a gateway that doesn't answer, and one that answers too late", async () => {
    for (const [type, body] of [
      ['text/html', '<html>proxy error at /srv</html>'],
      ['application/json', 'null'],
      ['application/json', '[1]'],
      ['application/json', '"text"'],
    ]) {
      answer = () => ({ status: 200, body, type });
      const res = await send(caller('USER'), 'get', '');
      expect([body, res.status, res.body]).toEqual([body, 502, GENERIC_502]);
    }
    // Nothing listening.
    const closed = http.createServer();
    await new Promise((resolve) => closed.listen(0, '127.0.0.1', resolve));
    const { port } = closed.address();
    await new Promise((resolve) => closed.close(resolve));
    const url = process.env.MINDSTONE_GATEWAY_URL;
    process.env.MINDSTONE_GATEWAY_URL = `http://127.0.0.1:${port}/v1`;
    try {
      const res = await send(caller('USER'), 'get', '');
      expect([res.status, res.body]).toEqual([
        502,
        { ok: false, error: "the MindStone gateway didn't answer" },
      ]);
    } finally {
      process.env.MINDSTONE_GATEWAY_URL = url;
    }
    // Too late: each row's own wait, made short here; the DELETE row's included.
    const options = userAgents.ROUTES.find((r) => r.name === 'options').methods.GET;
    const removal = userAgents.ROUTES.find((r) => r.name === 'agent').methods.DELETE;
    const savedRemoval = removal.timeoutMs;
    options.timeoutMs = 150;
    removal.timeoutMs = 150;
    answer = () => ({ delayMs: 600 });
    try {
      for (const [method, path] of [
        ['get', '/options'],
        ['delete', `/${ID}?${ETAG_QUERY}`],
      ]) {
        const res = await send(caller('USER'), method, path);
        expect([method, res.status, res.body]).toEqual([
          method,
          504,
          {
            ok: false,
            error: "the MindStone gateway didn't answer in time; it may still finish",
            code: 'gateway_timeout',
          },
        ]);
      }
    } finally {
      delete options.timeoutMs;
      removal.timeoutMs = savedRemoval;
    }
  });

  it('LG1 the log names the route, method, status and code, never a body, an etag, a user or a token', async () => {
    const outcomes = [
      () => gw(500, { ok: false, error: 'internal' }),
      () => gw(401, { ok: false, error: 'the admin API needs the admin credential' }),
      () => gw(401, { ok: false, error: 'no', code: 'identity_signature_invalid' }),
      () => ({ status: 200, body: '<html>', type: 'text/html' }),
    ];
    const users = [];
    for (const outcome of outcomes) {
      answer = outcome;
      const who = caller('USER');
      users.push(who.id);
      for (const forward of FORWARDS) {
        await send(who, forward.method, forward.path, forward.body);
      }
    }
    // A fetch that fails outright: its message and cause name the gateway's host and port; the log must not.
    const unreachable = caller('USER');
    users.push(unreachable.id);
    const port = await withNothingListening(async (closedPort) => {
      const res = await send(unreachable, 'get', '');
      expect(res.status).toBe(502);
      return closedPort;
    });
    const lines = [
      ...logger.error.mock.calls,
      ...logger.warn.mock.calls,
      ...logger.info.mock.calls,
    ].map((call) => JSON.stringify(call));
    expect(lines.length).toBeGreaterThan(0);
    for (const secret of [
      'Scout',
      'Finds',
      '0123456789abcdef',
      ...users,
      SERVICE_TOKEN,
      ADMIN_TOKEN,
      ID,
      '127.0.0.1',
      String(port),
    ]) {
      expect([secret, lines.filter((line) => line.includes(secret))]).toEqual([secret, []]);
    }
  });
});
