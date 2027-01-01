/**
 * A person's own marks on a memory through the Console (console #432; MindStone-Agent #188): the list of memories that
 * came up in a conversation and a mark ("This helped", "This prevented a mistake") on one, through the Admin pages'
 * proxy (routes/mindstone.js) and the user agents router (routes/mindstoneUserAgents.js), mounted in the production
 * order. Against a stub gateway that records every request as it arrives, this pins:
 * - exactly the four routes are forwarded, each to its own gateway path, and nothing else new is;
 * - the Admin proxy tells the gateway role "admin" and the session's id; the user router the session's own id and
 *   real role; each request is signed over exactly what the gateway received;
 * - a mark's body is exactly { memoryId, conversationId, outcome }, checked as the gateway checks it, and sent as
 *   rebuilt from those values; anything else is the gateway's 400 `invalid`, and nothing is sent;
 * - the conversation must be the caller's own Console conversation: another person's and an unknown one get the same
 *   404, and nothing is sent;
 * - `Cache-Control: private, no-store` on the list and mark answers of both;
 * - the gateway's 4xx pass through, its 5xx is a generic 502.
 * scripts/mindstone-memory-marks-proxy-mutation.mjs breaks each rule in the code and checks the test named for it
 * fails.
 *
 * requireJwtAuth and requireCapability are stand-ins, as in mindstoneAgentsProxy.spec.js; the per-user limiter is
 * left out (mindstoneUserAgents.spec.js pins it); the Console's conversation record is a stand-in map.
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
jest.mock('~/server/middleware/limiters/mindstoneUserLimiter', () => ({
  mindStoneUserLimiter: (_req, _res, next) => next(),
}));
/** Who owns each Console conversation, by id; an id not here is unknown. `fail` makes the read throw. */
const mockOwners = new Map();
const mockOwnerRead = { fail: false, calls: [] };
jest.mock('~/models', () => ({
  // As the Console's record answers getConvo(user, conversationId), findOne({ user, conversationId }): a record only
  // when both match, exactly as given (no case folding), and otherwise none.
  getConvo: async (user, conversationId) => {
    mockOwnerRead.calls.push([user, conversationId]);
    if (mockOwnerRead.fail) {
      throw new Error('Error getting single conversation');
    }
    return typeof user === 'string' && mockOwners.get(conversationId) === user
      ? { conversationId, user }
      : null;
  },
}));

const { SystemCapabilities } = require('@librechat/data-schemas');
const { mountMindStoneRoutes } = require('../mindstoneMounts');

const KEY = testIdentityKey();
const SIGNATURE = 'x-mindstone-identity-signature';
const SERVICE_TOKEN = 'service-token-synthetic';
const ADMIN_TOKEN = 'admin-token-synthetic';
const NO_STORE = 'private, no-store';
const ALL = [
  SystemCapabilities.ACCESS_ADMIN,
  SystemCapabilities.READ_CONFIGS,
  SystemCapabilities.MANAGE_CONFIGS,
];
const CALLERS = {
  admin: { id: '6650f1c2a9b3e4d5f6a7c001', role: 'ADMIN', capabilities: ALL },
  readOnly: {
    id: '6650f1c2a9b3e4d5f6a7c002',
    role: 'ADMIN',
    capabilities: [SystemCapabilities.ACCESS_ADMIN, SystemCapabilities.READ_CONFIGS],
  },
  one: { id: '6650f1c2a9b3e4d5f6a7c003', role: 'USER', capabilities: [] },
  two: { id: '6650f1c2a9b3e4d5f6a7c004', role: 'USER', capabilities: [] },
  userWithAdminCaps: { id: '6650f1c2a9b3e4d5f6a7c005', role: 'USER', capabilities: ALL },
  customRole: { id: '6650f1c2a9b3e4d5f6a7c006', role: 'OPERATORS', capabilities: ALL },
};
/** Console conversations, one each (LibreChat ids are UUIDs). */
const CONVERSATIONS = {
  admin: '0b6f3c8e-2a41-4c7e-9d3b-5f1e2a7c9d01',
  readOnly: '0b6f3c8e-2a41-4c7e-9d3b-5f1e2a7c9d02',
  one: '0b6f3c8e-2a41-4c7e-9d3b-5f1e2a7c9d03',
  two: '0b6f3c8e-2a41-4c7e-9d3b-5f1e2a7c9d04',
  userWithAdminCaps: '0b6f3c8e-2a41-4c7e-9d3b-5f1e2a7c9d05',
  customRole: '0b6f3c8e-2a41-4c7e-9d3b-5f1e2a7c9d06',
};
const UNKNOWN = '0b6f3c8e-2a41-4c7e-9d3b-5f1e2a7c9dff';
const AGENT = 'ua-aaaaaaaaaaaa';
const MEMORY = 'memory:memory/heron-bell.md';
/** A local document's free-form id: the gateway weighs these too, so it must pass. */
const LOCAL_DOCUMENT = 'local:Projects/Plant notes (v2).docx#3';

/** The gateway's own answers, written here from its source (MindStone-Agent agent-data-routes.ts, user-api.ts). */
const FEEDBACK_SHAPE =
  'send { "memoryId" (or "chunkId"), "conversationId" (the conversation it came up in), "outcome" ("helped" or "prevented") }';
const GW_INVALID = { ok: false, error: FEEDBACK_SHAPE, code: 'invalid' };
const GW_AGENT_UNAVAILABLE = {
  ok: false,
  error: 'there is no agent with that id that this request can use',
  code: 'agent_unavailable',
};
const GW_NOT_FOUND = { ok: false, error: 'not found' };
const GW_CONVERSATION_INVALID = {
  ok: false,
  error: "a conversation's memories need a conversation id (one line, at most 256 characters)",
  code: 'conversation_invalid',
};
const GW_MEMORY_NOT_FOUND = {
  ok: false,
  error:
    "no memory you can mark came up in that conversation with that id (it may not exist, it may not be weighable, it may come from someone else's conversations, or it didn't come up in that conversation)",
  code: 'memory_not_found',
};
/** The Console's own answer for a conversation the caller can't use. */
const CONVERSATION_NOT_FOUND = {
  ok: false,
  error: 'there is no conversation with that id that this request can use',
  code: 'conversation_not_found',
};
const ADMIN_UNKNOWN = { ok: false, error: 'unknown MindStone admin endpoint' };
const GENERIC_502 = { ok: false, error: "the MindStone gateway couldn't handle the request" };
/** Headers fetch adds on its own to a request. */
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

let gateway;
let consoleServer;
/** What the gateway received, in order. */
let seen;
/** The gateway's answer to a request: { status, body }. */
let answer;
let savedEnv;
let savedAgent;

/** An answer as the gateway writes one (index.ts sendJson: two-space JSON, utf-8). */
const gw = (status, body) => ({ status, body: JSON.stringify(body, null, 2) });
const LISTED = {
  ok: true,
  conversationId: CONVERSATIONS.admin,
  memories: [
    {
      memoryId: MEMORY,
      title: 'Heron bell tower',
      how: ['injected'],
      lastAt: '2027-01-01T10:00:00.000Z',
      canMark: true,
    },
  ],
};
const APPLIED = {
  ok: true,
  memoryId: MEMORY,
  outcome: 'helped',
  result: 'applied',
  weights: { hits: 1, last_applied: '2027-01-01T10:00:01.000Z' },
};
const CAPPED = { ...APPLIED, result: 'capped' };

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
      const fallback = /\/memories$/.test(req.url) ? gw(200, LISTED) : gw(200, APPLIED);
      const { status, body } = { ...fallback, ...answer(req) };
      res.writeHead(status, { 'content-type': 'application/json; charset=utf-8' });
      res.end(body);
    });
  });
  await new Promise((resolve) => gateway.listen(0, '127.0.0.1', resolve));
  process.env.MINDSTONE_GATEWAY_URL = `http://127.0.0.1:${gateway.address().port}/v1`;
  process.env.MINDSTONE_GATEWAY_TOKEN = SERVICE_TOKEN;
  process.env.MINDSTONE_ADMIN_TOKEN = ADMIN_TOKEN;
  process.env.MINDSTONE_IDENTITY_SIGNING_KEY = KEY.privateKey;

  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    const caller = CALLERS[req.headers['x-test-caller']];
    req.user = caller ? { ...caller } : undefined;
    next();
  });
  // The production order, through the same helper index.js uses.
  mountMindStoneRoutes(app, {
    mindstoneUserAgents: require('../mindstoneUserAgents'),
    mindstone: require('../mindstone'),
  });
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
  mockOwners.clear();
  for (const [who, conversationId] of Object.entries(CONVERSATIONS)) {
    mockOwners.set(conversationId, CALLERS[who].id);
  }
  mockOwnerRead.fail = false;
  mockOwnerRead.calls = [];
});

/** One request from the browser, as `who` (undefined: signed out). */
function send(who, method, path, body) {
  const req = request(consoleServer)[method](path);
  if (who) req.set('x-test-caller', who);
  return body === undefined ? req : req.send(body);
}

/** One request with its path sent exactly as written: no client resolves its dot segments. */
function rawSend(who, method, path, body) {
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        host: '127.0.0.1',
        port: consoleServer.address().port,
        method,
        path,
        headers: { 'x-test-caller': who, 'content-type': 'application/json' },
      },
      (res) => {
        const chunks = [];
        res.on('data', (chunk) => chunks.push(chunk));
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          let json;
          try {
            json = JSON.parse(text);
          } catch {
            json = text;
          }
          resolve({ status: res.statusCode, body: json, headers: res.headers });
        });
      },
    );
    req.on('error', reject);
    req.end(body === undefined ? undefined : JSON.stringify(body));
  });
}

const adminList = (conversationId) =>
  `/api/mindstone/admin/conversations/${encodeURIComponent(conversationId)}/memories`;
const ADMIN_MARK = '/api/mindstone/admin/memory/feedback';
const userList = (conversationId, agentId = AGENT) =>
  `/api/mindstone/agents/${agentId}/conversations/${conversationId}/memories`;
const userMark = (agentId = AGENT) => `/api/mindstone/agents/${agentId}/memory/feedback`;
const mark = (conversationId, outcome = 'helped', memoryId = MEMORY) => ({
  memoryId,
  conversationId,
  outcome,
});

/** The signature on a received request verifies for exactly what was received. */
function signedAsReceived(received) {
  return verifiesFor(received.headers[SIGNATURE], KEY.publicKey, {
    method: received.method,
    target: received.url,
    body: received.body,
    values: receivedValues(received.headers),
  });
}

/** The body the gateway received, parsed, with its bytes: the order of its keys is part of what is checked. */
const sentText = (received) => received.body.toString('utf8');

/**
 * Marks whose JSON holds a `__proto__` or `constructor` key, as raw text (an object literal can't carry a
 * `__proto__` key as data): as an extra key, and in place of one of the three.
 */
function prototypeMarks(conversationId) {
  const ids = `"memoryId":"${MEMORY}","conversationId":"${conversationId}"`;
  return [
    ['an extra __proto__ key', `{${ids},"outcome":"helped","__proto__":{"x":1}}`],
    ['an extra constructor key', `{${ids},"outcome":"helped","constructor":{"x":1}}`],
    ['__proto__ in place of outcome', `{${ids},"__proto__":"helped"}`],
    ['constructor in place of outcome', `{${ids},"constructor":"helped"}`],
  ];
}

/** One mark sent as this raw JSON text, as `who`. */
const sendRaw = (who, path, text) =>
  request(consoleServer)
    .post(path)
    .set('x-test-caller', who)
    .set('content-type', 'application/json')
    .send(text);

/** Every body a mark can't be, each with what is wrong with it. */
function badMarks(conversationId) {
  const good = mark(conversationId);
  return [
    ['an extra key', { ...good, userId: CALLERS.two.id }],
    ['chunkId instead', { chunkId: MEMORY, conversationId, outcome: 'helped' }],
    ['both ids', { ...good, chunkId: MEMORY }],
    ['no outcome', { memoryId: MEMORY, conversationId }],
    ['another outcome', { ...good, outcome: 'hurt' }],
    ['an outcome in capitals', { ...good, outcome: 'Helped' }],
    ['an empty memoryId', { ...good, memoryId: '' }],
    ['a blank memoryId', { ...good, memoryId: '   ' }],
    ['a memoryId over 1024', { ...good, memoryId: 'm'.repeat(1025) }],
    ['a control character in memoryId', { ...good, memoryId: 'memory:a\u0001b.md' }],
    ['a newline in memoryId', { ...good, memoryId: 'memory:a\nb.md' }],
    ['a memoryId that is a number', { ...good, memoryId: 5 }],
    ['no conversationId', { memoryId: MEMORY, outcome: 'helped' }],
    ['an empty conversationId', { ...good, conversationId: '' }],
    ['a dot conversationId', { ...good, conversationId: '..' }],
    ['a newline in conversationId', { ...good, conversationId: 'a\nb' }],
    ['a conversationId over 256', { ...good, conversationId: 'c'.repeat(257) }],
    ['a conversationId that is a number', { ...good, conversationId: 7 }],
    ['an array', [good]],
  ];
}

describe('the admin proxy', () => {
  it('MA1 Admin list forwarded: GET conversations/<id>/memories reaches the gateway once, with no query, and its answer passes through', async () => {
    const res = await send('admin', 'get', `${adminList(CONVERSATIONS.admin)}?all=1&userId=x`);
    expect([res.status, res.body]).toEqual([200, LISTED]);
    expect(seen.map((r) => `${r.method} ${r.url}`)).toEqual([
      `GET /admin/conversations/${CONVERSATIONS.admin}/memories`,
    ]);
    expect(sentText(seen[0])).toBe('');
    // A 256-character id, the longest the gateway takes, is forwarded too.
    const long = 'c'.repeat(256);
    mockOwners.set(long, CALLERS.admin.id);
    seen = [];
    const longRes = await send('admin', 'get', adminList(long));
    expect(longRes.status).toBe(200);
    expect(seen.map((r) => r.url)).toEqual([`/admin/conversations/${long}/memories`]);
  });

  it('MA2 Admin mark forwarded: helped and prevented reach POST memory/feedback with exactly the three values, rebuilt; applied and capped pass through', async () => {
    for (const outcome of ['helped', 'prevented']) {
      seen = [];
      // The keys in another order and the id padded: what is sent is rebuilt, in one order, the id trimmed.
      const res = await send('admin', 'post', ADMIN_MARK, {
        outcome,
        conversationId: CONVERSATIONS.admin,
        memoryId: `  ${MEMORY} `,
      });
      expect([outcome, res.status, res.body]).toEqual([outcome, 200, APPLIED]);
      expect(seen.map((r) => `${r.method} ${r.url}`)).toEqual(['POST /admin/memory/feedback']);
      expect([outcome, sentText(seen[0])]).toEqual([
        outcome,
        JSON.stringify({ memoryId: MEMORY, conversationId: CONVERSATIONS.admin, outcome }),
      ]);
      expect(seen[0].headers['content-type']).toBe('application/json');
    }
    answer = () => gw(200, CAPPED);
    const capped = await send('admin', 'post', ADMIN_MARK, mark(CONVERSATIONS.admin));
    expect([capped.status, capped.body]).toEqual([200, CAPPED]);
    // A local document's free-form id, and an id of 1024 characters, pass.
    for (const memoryId of [LOCAL_DOCUMENT, 'm'.repeat(1024)]) {
      seen = [];
      const res = await send(
        'admin',
        'post',
        ADMIN_MARK,
        mark(CONVERSATIONS.admin, 'helped', memoryId),
      );
      expect([memoryId.slice(0, 20), res.status]).toEqual([memoryId.slice(0, 20), 200]);
      expect(JSON.parse(sentText(seen[0])).memoryId).toBe(memoryId);
    }
  });

  it('MA3 Admin identity: role admin and the session id, forged identity replaced, signed for exactly what the gateway received', async () => {
    const forged = (req) =>
      req
        .set('x-mindstone-user-id', CALLERS.two.id)
        .set('x-mindstone-user-role', 'user')
        .set(SIGNATURE, 'v1;kid=0000000000000000;ts=1;scope=request;nonce=x;model=;sig=forged')
        .set('x-mindstone-admin-token', 'forged')
        .set('authorization', 'Bearer forged')
        .set('x-mindstone-conversation-id', CONVERSATIONS.two);
    await forged(send('admin', 'get', adminList(CONVERSATIONS.admin)));
    await forged(send('admin', 'post', ADMIN_MARK, mark(CONVERSATIONS.admin)));
    expect(seen).toHaveLength(2);
    for (const received of seen) {
      const { headers } = received;
      expect([received.url, headers['x-mindstone-user-id']]).toEqual([
        received.url,
        CALLERS.admin.id,
      ]);
      expect(headers['x-mindstone-user-role']).toBe('admin');
      expect(headers.authorization).toBe(`Bearer ${SERVICE_TOKEN}`);
      expect(headers['x-mindstone-admin-token']).toBe(ADMIN_TOKEN);
      expect(headers['x-mindstone-conversation-id']).toBeUndefined();
      expect(parseSignature(headers[SIGNATURE])).toMatchObject({ scope: 'request', model: null });
      expect([received.url, signedAsReceived(received)]).toEqual([received.url, true]);
      const values = receivedValues(headers);
      expect(
        verifiesFor(headers[SIGNATURE], KEY.publicKey, {
          method: received.method,
          target: received.url,
          body: received.body,
          values: [values[0], 'user', ...values.slice(2)],
        }),
      ).toBe(false);
      if (received.method === 'POST') {
        expect(
          verifiesFor(headers[SIGNATURE], KEY.publicKey, {
            method: received.method,
            target: received.url,
            body: Buffer.from(JSON.stringify(mark(CONVERSATIONS.admin, 'prevented'))),
            values,
          }),
        ).toBe(false);
      }
    }
  });

  it('MA4 Admin role and capabilities: anyone not an Admin by role is refused on both, and a read-only Admin lists but cannot mark', async () => {
    for (const who of ['one', 'userWithAdminCaps', 'customRole']) {
      const list = await send(who, 'get', adminList(CONVERSATIONS[who]));
      const marked = await send(who, 'post', ADMIN_MARK, mark(CONVERSATIONS[who]));
      expect([who, list.status, marked.status]).toEqual([who, 403, 403]);
    }
    expect(seen).toEqual([]);
    const signedOut = await send(undefined, 'get', adminList(CONVERSATIONS.admin));
    expect(signedOut.status).toBe(401);
    expect(seen).toEqual([]);
    const list = await send('readOnly', 'get', adminList(CONVERSATIONS.readOnly));
    expect(list.status).toBe(200);
    const marked = await send('readOnly', 'post', ADMIN_MARK, mark(CONVERSATIONS.readOnly));
    expect(marked.status).toBe(403);
    expect(seen.map((r) => `${r.method} ${r.url}`)).toEqual([
      `GET /admin/conversations/${CONVERSATIONS.readOnly}/memories`,
    ]);
  });

  it('MA5 Admin path rules: dot ids, encoded slashes, control characters, a long id, extra segments and other methods are 404, and nothing is sent', async () => {
    const id = CONVERSATIONS.admin;
    const paths = [
      ['GET', '/api/mindstone/admin/conversations/./memories'],
      ['GET', '/api/mindstone/admin/conversations/../memories'],
      ['GET', '/api/mindstone/admin/conversations/%2E/memories'],
      ['GET', '/api/mindstone/admin/conversations/%2E%2E/memories'],
      ['GET', '/api/mindstone/admin/conversations/a%2Fb/memories'],
      // An encoded slash that would make up the path, once joined.
      [`GET`, `/api/mindstone/admin/conversations%2F${id}/memories`],
      [`GET`, `/api/mindstone/admin/conversations/${id}%2Fmemories`],
      ['GET', '/api/mindstone/admin/conversations/a%00b/memories'],
      ['GET', '/api/mindstone/admin/conversations/a%0Ab/memories'],
      ['GET', '/api/mindstone/admin/conversations/a%7Fb/memories'],
      ['GET', `/api/mindstone/admin/conversations/${'c'.repeat(257)}/memories`],
      ['GET', '/api/mindstone/admin/conversations//memories'],
      ['GET', `/api/mindstone/admin/conversations/${id}/memories/x`],
      ['GET', `/api/mindstone/admin/conversations/${id}/memories/`],
      ['GET', `/api/mindstone/admin/x/conversations/${id}/memories`],
      ['GET', `/api/mindstone/admin/Conversations/${id}/memories`],
      ['GET', `/api/mindstone/admin/conversations/${id}/Memories`],
      ['POST', `/api/mindstone/admin/conversations/${id}/memories`],
      ['PUT', `/api/mindstone/admin/conversations/${id}/memories`],
      ['DELETE', `/api/mindstone/admin/conversations/${id}/memories`],
      ['GET', '/api/mindstone/admin/memory/feedback'],
      ['PUT', '/api/mindstone/admin/memory/feedback'],
      ['PATCH', '/api/mindstone/admin/memory/feedback'],
      ['DELETE', '/api/mindstone/admin/memory/feedback'],
      ['POST', '/api/mindstone/admin/memory/feedback/x'],
      ['POST', '/api/mindstone/admin/memory%2Ffeedback'],
      ['POST', '/api/mindstone/admin/Memory/feedback'],
      ['POST', '/api/mindstone/admin/memory/Feedback'],
    ];
    for (const [method, path] of paths) {
      const res = await rawSend('admin', method, path, method === 'GET' ? undefined : mark(id));
      expect([method, path, res.status, res.body]).toEqual([method, path, 404, ADMIN_UNKNOWN]);
    }
    expect(seen).toEqual([]);
  });

  it('MA6 Admin body rules: a mark that is not exactly memoryId, conversationId and outcome is the gateway 400 invalid, and nothing is sent', async () => {
    for (const [what, body] of badMarks(CONVERSATIONS.admin)) {
      const res = await send('admin', 'post', ADMIN_MARK, body);
      expect([what, res.status, res.body]).toEqual([what, 400, GW_INVALID]);
    }
    for (const [what, text] of prototypeMarks(CONVERSATIONS.admin)) {
      const res = await sendRaw('admin', ADMIN_MARK, text);
      expect([what, res.status, res.body]).toEqual([what, 400, GW_INVALID]);
    }
    expect(seen).toEqual([]);
  });
});

describe('the user agents router', () => {
  it("MU1 User list forwarded: the agent's list reaches the gateway's own path for it, for a User and for an Admin on their own agent", async () => {
    for (const who of ['one', 'admin']) {
      seen = [];
      const res = await send(who, 'get', `${userList(CONVERSATIONS[who])}?userId=x`);
      expect([who, res.status, res.body]).toEqual([who, 200, LISTED]);
      expect(seen.map((r) => `${r.method} ${r.url}`)).toEqual([
        `GET /user/agents/${AGENT}/conversations/${CONVERSATIONS[who]}/memories`,
      ]);
      expect(sentText(seen[0])).toBe('');
    }
  });

  it('MU2 User mark forwarded: helped and prevented reach the gateway with exactly the three values, rebuilt', async () => {
    for (const outcome of ['helped', 'prevented']) {
      seen = [];
      const res = await send('one', 'post', userMark(), {
        conversationId: CONVERSATIONS.one,
        outcome,
        memoryId: ` ${LOCAL_DOCUMENT}  `,
      });
      expect([outcome, res.status, res.body]).toEqual([outcome, 200, APPLIED]);
      expect(seen.map((r) => `${r.method} ${r.url}`)).toEqual([
        `POST /user/agents/${AGENT}/memory/feedback`,
      ]);
      expect([outcome, sentText(seen[0])]).toEqual([
        outcome,
        JSON.stringify({ memoryId: LOCAL_DOCUMENT, conversationId: CONVERSATIONS.one, outcome }),
      ]);
    }
    answer = () => gw(200, CAPPED);
    const capped = await send('one', 'post', userMark(), mark(CONVERSATIONS.one));
    expect([capped.status, capped.body]).toEqual([200, CAPPED]);
  });

  it('MU3 User identity: the session id and real role, never admin for a User, signed for exactly what the gateway received', async () => {
    const cases = [
      ['one', 'USER'],
      ['admin', 'ADMIN'],
      ['customRole', 'OPERATORS'],
    ];
    for (const [who, role] of cases) {
      seen = [];
      await send(who, 'get', userList(CONVERSATIONS[who]))
        .set('x-mindstone-user-id', CALLERS.two.id)
        .set('x-mindstone-user-role', 'admin')
        .set('x-mindstone-conversation-id', CONVERSATIONS.two);
      await send(who, 'post', userMark(), mark(CONVERSATIONS[who])).set(
        'x-mindstone-user-role',
        'admin',
      );
      expect([who, seen.length]).toEqual([who, 2]);
      for (const received of seen) {
        const { headers } = received;
        expect([who, received.url, headers['x-mindstone-user-id']]).toEqual([
          who,
          received.url,
          CALLERS[who].id,
        ]);
        expect([who, received.url, headers['x-mindstone-user-role']]).toEqual([
          who,
          received.url,
          role,
        ]);
        expect(headers['x-mindstone-conversation-id']).toBeUndefined();
        expect([who, received.url, signedAsReceived(received)]).toEqual([who, received.url, true]);
        const values = receivedValues(headers);
        expect(
          verifiesFor(headers[SIGNATURE], KEY.publicKey, {
            method: received.method,
            target: received.url,
            body: received.body,
            values: [values[0], 'admin', ...values.slice(2)],
          }),
        ).toBe(false);
        // Only the router's own headers reach the gateway, fetch's own defaults aside.
        expect(
          Object.keys(headers)
            .filter((name) => !FETCH_OWN_HEADERS.includes(name))
            .sort(),
        ).toEqual(
          [
            'authorization',
            ...(received.method === 'POST' ? ['content-type'] : []),
            'x-mindstone-admin-token',
            'x-mindstone-identity-signature',
            'x-mindstone-user-id',
            'x-mindstone-user-role',
          ].sort(),
        );
      }
    }
  });

  it("MU4 User methods: any other method on either route gets the gateway's own 405, and nothing is sent", async () => {
    const cases = [
      ['post', userList(CONVERSATIONS.one), 'This route takes GET.'],
      ['patch', userList(CONVERSATIONS.one), 'This route takes GET.'],
      ['delete', userList(CONVERSATIONS.one), 'This route takes GET.'],
      ['put', userList(CONVERSATIONS.one), 'This route takes GET.'],
      ['get', userMark(), 'This route takes POST.'],
      ['patch', userMark(), 'This route takes POST.'],
      ['delete', userMark(), 'This route takes POST.'],
      ['put', userMark(), 'This route takes POST.'],
    ];
    for (const [method, path, error] of cases) {
      const res = await send('one', method, path, method === 'get' ? undefined : {});
      expect([method, path, res.status, res.body]).toEqual([
        method,
        path,
        405,
        { ok: false, error, code: 'method_not_allowed' },
      ]);
    }
    expect(seen).toEqual([]);
  });

  it("MU5 User ids: a malformed agent id gets the gateway's not-found bytes, a malformed or percent-encoded conversation id its 400, and nothing is sent", async () => {
    for (const agentId of ['UA-abc', 'ua-', `ua-${'a'.repeat(62)}`, 'ua-%61bc', 'default']) {
      const list = await send('one', 'get', userList(CONVERSATIONS.one, agentId));
      const marked = await send('one', 'post', userMark(agentId), mark(CONVERSATIONS.one));
      for (const res of [list, marked]) {
        expect([agentId, res.status, res.text]).toEqual([
          agentId,
          404,
          JSON.stringify(GW_AGENT_UNAVAILABLE),
        ]);
      }
      // The agent id is checked before the conversation id, as at the gateway.
      const both = await send('one', 'get', userList('a%00b', agentId));
      expect([agentId, both.status, both.body]).toEqual([agentId, 404, GW_AGENT_UNAVAILABLE]);
    }
    // A conversation id owned by the caller, but percent-encoded: never read as its decoded form.
    mockOwners.set('c1', CALLERS.one.id);
    for (const conversationId of ['%63%31', 'a%00b', 'a%0Ab', 'a%7Fb', 'c'.repeat(257), 'a%2Fb']) {
      const res = await send('one', 'get', userList(conversationId));
      expect([conversationId.slice(0, 12), res.status, res.body]).toEqual([
        conversationId.slice(0, 12),
        400,
        GW_CONVERSATION_INVALID,
      ]);
    }
    expect(seen).toEqual([]);
    expect(mockOwnerRead.calls).toEqual([]);
  });

  it('MU6 User body rules: a mark that is not exactly memoryId, conversationId and outcome is the gateway 400 invalid, and nothing is sent', async () => {
    for (const [what, body] of badMarks(CONVERSATIONS.one)) {
      const res = await send('one', 'post', userMark(), body);
      expect([what, res.status, res.body]).toEqual([what, 400, GW_INVALID]);
    }
    for (const [what, text] of prototypeMarks(CONVERSATIONS.one)) {
      const res = await sendRaw('one', userMark(), text);
      expect([what, res.status, res.body]).toEqual([what, 400, GW_INVALID]);
    }
    expect(seen).toEqual([]);
  });
});

describe('whose conversation', () => {
  it("OWN1 admin proxy: another person's conversation and an unknown one get the same 404, on the list and the mark, and nothing is sent", async () => {
    const answers = [];
    // The Admin's own conversation id in another case is another id: unknown, never read as the Admin's own.
    const otherCase = CONVERSATIONS.admin.toUpperCase();
    for (const conversationId of [
      CONVERSATIONS.one,
      CONVERSATIONS.readOnly,
      UNKNOWN,
      otherCase,
    ]) {
      answers.push(await send('admin', 'get', adminList(conversationId)));
      answers.push(await send('admin', 'post', ADMIN_MARK, mark(conversationId)));
    }
    for (const res of answers) {
      expect([
        res.status,
        res.text,
        res.headers['content-type'],
        res.headers['cache-control'],
      ]).toEqual([
        404,
        JSON.stringify(CONVERSATION_NOT_FOUND),
        'application/json; charset=utf-8',
        NO_STORE,
      ]);
    }
    expect(seen).toEqual([]);
    // Each was read from the Console's own record, by the caller and the id named, exactly as sent.
    const asked = (id) => [CALLERS.admin.id, id];
    expect(mockOwnerRead.calls).toEqual([
      asked(CONVERSATIONS.one),
      asked(CONVERSATIONS.one),
      asked(CONVERSATIONS.readOnly),
      asked(CONVERSATIONS.readOnly),
      asked(UNKNOWN),
      asked(UNKNOWN),
      asked(otherCase),
      asked(otherCase),
    ]);
    // The Admin's own conversation still goes.
    const own = await send('admin', 'get', adminList(CONVERSATIONS.admin));
    expect(own.status).toBe(200);
    expect(seen).toHaveLength(1);
  });

  it("OWN2 user router: on one's own agent, another User's conversation and an unknown one get the same 404, on the list and the mark, and nothing is sent", async () => {
    const answers = [];
    // User one's own conversation id in another case is another id: unknown, never read as hers.
    const otherCase = CONVERSATIONS.one.toUpperCase();
    for (const conversationId of [CONVERSATIONS.two, CONVERSATIONS.admin, UNKNOWN, otherCase]) {
      answers.push(await send('one', 'get', userList(conversationId)));
      answers.push(await send('one', 'post', userMark(), mark(conversationId)));
    }
    for (const res of answers) {
      expect([
        res.status,
        res.text,
        res.headers['content-type'],
        res.headers['cache-control'],
      ]).toEqual([
        404,
        JSON.stringify(CONVERSATION_NOT_FOUND),
        'application/json; charset=utf-8',
        NO_STORE,
      ]);
    }
    expect(seen).toEqual([]);
    expect(mockOwnerRead.calls.map(([user]) => user)).toEqual(Array(8).fill(CALLERS.one.id));
    // User two's own conversation is his: he reaches it on his own agent.
    const own = await send('two', 'get', userList(CONVERSATIONS.two));
    expect(own.status).toBe(200);
    expect(seen.map((r) => r.headers['x-mindstone-user-id'])).toEqual([CALLERS.two.id]);
  });

  it("OWN3 the Console's record can't be read: a 500, and nothing is sent, on both proxies", async () => {
    mockOwnerRead.fail = true;
    const answers = [
      await send('admin', 'get', adminList(CONVERSATIONS.admin)),
      await send('admin', 'post', ADMIN_MARK, mark(CONVERSATIONS.admin)),
      await send('one', 'get', userList(CONVERSATIONS.one)),
      await send('one', 'post', userMark(), mark(CONVERSATIONS.one)),
    ];
    for (const res of answers) {
      expect([res.status, res.body]).toEqual([
        500,
        { ok: false, error: 'the conversation could not be checked' },
      ]);
    }
    expect(seen).toEqual([]);
  });
});

describe('what else is forwarded', () => {
  it('NX1 nothing else new: no other memory or conversation path is forwarded by either proxy', async () => {
    const id = CONVERSATIONS.admin;
    const admin = [
      ['get', `/api/mindstone/admin/conversations/${id}/plan`],
      ['get', `/api/mindstone/admin/conversations/${id}`],
      ['get', '/api/mindstone/admin/conversations'],
      ['post', '/api/mindstone/admin/memory/settings'],
      ['get', '/api/mindstone/admin/memory/settings'],
      ['post', `/api/mindstone/admin/conversations/${id}/memories/mark`],
      ['post', `/api/mindstone/admin/user/agents/${AGENT}/memory/feedback`],
      ['get', `/api/mindstone/admin/user/agents/${AGENT}/conversations/${id}/memories`],
    ];
    for (const [method, path] of admin) {
      const res = await send('admin', method, path, method === 'get' ? undefined : mark(id));
      expect([method, path, res.status, res.body]).toEqual([method, path, 404, ADMIN_UNKNOWN]);
    }
    const user = [
      ['get', `/${AGENT}/memory/weights?id=memory%3Amemory%2Fa.md`],
      ['post', `/${AGENT}/memory/settings`],
      ['get', `/${AGENT}/memory/learned`],
      ['get', `/${AGENT}/conversations/${CONVERSATIONS.one}/plan`],
      ['get', `/${AGENT}/conversations/${CONVERSATIONS.one}`],
      ['get', `/${AGENT}/conversations`],
      ['get', `/${AGENT}/conversations/${CONVERSATIONS.one}/memories/x`],
      ['post', `/${AGENT}/memory/feedback/x`],
      ['post', `/${AGENT}/memory`],
      ['get', `/conversations/${CONVERSATIONS.one}/memories`],
      ['post', '/memory/feedback'],
    ];
    for (const [method, path] of user) {
      const res = await send(
        'one',
        method,
        `/api/mindstone/agents${path}`,
        method === 'get' ? undefined : mark(CONVERSATIONS.one),
      );
      expect([method, path, res.status, res.body]).toEqual([method, path, 404, GW_NOT_FOUND]);
    }
    expect(seen).toEqual([]);
  });

  it("ER1 the gateway's answers: its 404 memory_not_found and 409 pass through, its 503 is a generic 502, on both proxies", async () => {
    const STORE = { ok: false, error: 'The memory file changed while it was written.' };
    const cases = [
      [404, GW_MEMORY_NOT_FOUND, 404, GW_MEMORY_NOT_FOUND],
      [409, STORE, 409, STORE],
      [
        503,
        { ok: false, error: 'the conversation could not be read', code: 'service_unavailable' },
        502,
        GENERIC_502,
      ],
      [500, { ok: false, error: 'internal at /srv/mindstone' }, 502, GENERIC_502],
    ];
    for (const [status, body, shownStatus, shown] of cases) {
      answer = () => gw(status, body);
      const answers = [
        await send('admin', 'post', ADMIN_MARK, mark(CONVERSATIONS.admin)),
        await send('one', 'post', userMark(), mark(CONVERSATIONS.one)),
        await send('admin', 'get', adminList(CONVERSATIONS.admin)),
        await send('one', 'get', userList(CONVERSATIONS.one)),
      ];
      for (const res of answers) {
        expect([status, res.status, res.body]).toEqual([status, shownStatus, shown]);
      }
    }
  });

  it("CC1 Cache-Control: private, no-store on the list and mark answers of both proxies, these routes' own refusals included", async () => {
    // The refusals these routes make themselves: a bad mark, a conversation that isn't the caller's, a gateway
    // failure. The Admin proxy's shared sign-in and role checks answer before these routes and set no header here.
    const answers = [
      ['admin list', await send('admin', 'get', adminList(CONVERSATIONS.admin))],
      ['admin mark', await send('admin', 'post', ADMIN_MARK, mark(CONVERSATIONS.admin))],
      ['admin bad mark', await send('admin', 'post', ADMIN_MARK, { outcome: 'x' })],
      ['admin not own', await send('admin', 'get', adminList(CONVERSATIONS.one))],
      ['user list', await send('one', 'get', userList(CONVERSATIONS.one))],
      ['user mark', await send('one', 'post', userMark(), mark(CONVERSATIONS.one))],
      ['user bad mark', await send('one', 'post', userMark(), { outcome: 'x' })],
      ['user not own', await send('one', 'get', userList(CONVERSATIONS.two))],
    ];
    answer = () => gw(503, { ok: false, error: 'x', code: 'service_unavailable' });
    answers.push(['admin 502', await send('admin', 'get', adminList(CONVERSATIONS.admin))]);
    answers.push([
      'admin mark 502',
      await send('admin', 'post', ADMIN_MARK, mark(CONVERSATIONS.admin)),
    ]);
    for (const [label, res] of answers) {
      expect([label, res.headers['cache-control']]).toEqual([label, NO_STORE]);
    }
  });
});
