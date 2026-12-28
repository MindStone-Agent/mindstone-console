/**
 * The Agents page's routes through the Console's admin proxy (routes/mindstone.js; MindStone-Agent #534):
 * GET agents, GET agents/options, POST agents, and PATCH or DELETE agents/<id>. Four rules, each pinned here
 * on the wire, against a stub gateway that records every request as it arrives:
 * - the allowlist lets each of those through, with an id such as `research_bot`;
 * - an id that starts with a dot (`.x`), and every other agents path or method, never reaches the gateway;
 * - the page's ifMatch reaches the gateway as If-Match, and the gateway's etag refusals reach the page;
 * - the gateway is told role "admin" and the session user's id, only an Admin by role gets that far, and the
 *   request is signed (`request` scope) over exactly what the gateway received.
 * scripts/mindstone-agents-proxy-mutation.mjs breaks each rule in the code and checks the test named for it fails.
 *
 * requireCapability is a stand-in that checks the capability names the route asks for, as in mindstone.spec.js.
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

const { SystemCapabilities } = require('@librechat/data-schemas');

const KEY = testIdentityKey();
const SIGNATURE = 'x-mindstone-identity-signature';
const ALL = [
  SystemCapabilities.ACCESS_ADMIN,
  SystemCapabilities.READ_CONFIGS,
  SystemCapabilities.MANAGE_CONFIGS,
];
const CALLERS = {
  manage: { id: '6650f1c2a9b3e4d5f6a7b801', role: 'ADMIN', capabilities: ALL },
  readOnly: {
    id: '6650f1c2a9b3e4d5f6a7b802',
    role: 'ADMIN',
    capabilities: [SystemCapabilities.ACCESS_ADMIN, SystemCapabilities.READ_CONFIGS],
  },
  // Every capability, but not the Admin role: never told "admin" (#391).
  user: { id: '6650f1c2a9b3e4d5f6a7b803', role: 'USER', capabilities: [] },
  userWithAdminCaps: { id: '6650f1c2a9b3e4d5f6a7b804', role: 'USER', capabilities: ALL },
  customRoleWithAdminCaps: { id: '6650f1c2a9b3e4d5f6a7b805', role: 'OPERATORS', capabilities: ALL },
};
/** An agent etag as the gateway writes one: a strong, quoted 32-digit hex. */
const ETAG = '"0123456789abcdef0123456789abcdef"';
const ETAG_QUERY = `ifMatch=${encodeURIComponent(ETAG)}`;

/** The five agents routes, each with a body the page sends (the talk switch and a pair among them). */
const ROUTES = [
  { method: 'get', path: 'agents', write: false },
  { method: 'get', path: 'agents/options', write: false },
  {
    method: 'post',
    path: 'agents',
    write: true,
    body: {
      name: 'Research bot',
      purpose: 'Finds sources and sums them up.',
      model: 'openai/gpt-x',
      identity: { mode: 'formation' },
    },
  },
  {
    method: 'patch',
    path: 'agents/research_bot',
    write: true,
    body: { talks: false, pairs: { off: ['writer'] }, confirmOneWay: true },
  },
  { method: 'delete', path: 'agents/research_bot', write: true, body: {} },
];

let gateway;
let consoleServer;
/** What the gateway received, in order. */
let seen;
/** The gateway's answer to a request: { status, body }. */
let answer;
let savedEnv;
let savedAgent;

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
      const { status = 200, body = '{"ok":true}' } = answer(req);
      res.writeHead(status, { 'content-type': 'application/json', etag: ETAG });
      res.end(body);
    });
  });
  await new Promise((resolve) => gateway.listen(0, '127.0.0.1', resolve));
  process.env.MINDSTONE_GATEWAY_URL = `http://127.0.0.1:${gateway.address().port}/v1`;
  process.env.MINDSTONE_GATEWAY_TOKEN = 'service-token-synthetic';
  process.env.MINDSTONE_ADMIN_TOKEN = 'admin-token-synthetic';
  process.env.MINDSTONE_IDENTITY_SIGNING_KEY = KEY.privateKey;

  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    const caller = CALLERS[req.headers['x-test-caller']];
    req.user = caller ? { ...caller } : undefined;
    next();
  });
  app.use('/api/mindstone', require('../mindstone'));
  // Each request gets its own connection (see mindstone.spec.js).
  savedAgent = http.globalAgent;
  http.globalAgent = new http.Agent({ keepAlive: false });
  await new Promise((resolve) => {
    consoleServer = app.listen(0, '127.0.0.1', resolve);
  });
});

afterAll(async () => {
  http.globalAgent = savedAgent;
  await new Promise((resolve) => consoleServer.close(resolve));
  await new Promise((resolve) => gateway.close(resolve));
  for (const [name, value] of Object.entries(savedEnv)) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
});

beforeEach(() => {
  seen = [];
  answer = () => ({});
});

/** One request from the browser to the proxy, as `caller`. */
function send(caller, method, path, body) {
  const req = request(consoleServer)[method](`/api/mindstone/admin/${path}`);
  if (caller) req.set('x-test-caller', caller);
  return method === 'get' ? req : req.send(body ?? {});
}

describe('the agents entries in the allowlist', () => {
  it.each(ROUTES.map((route) => [route.method.toUpperCase(), route.path, route]))(
    'each agents route reaches the gateway: %s %s',
    async (_method, _path, route) => {
      const res = await send('manage', route.method, route.path, route.body);
      expect(res.status).toBe(200);
      expect(seen).toHaveLength(1);
      expect(`${seen[0].method} ${seen[0].url}`).toBe(
        `${route.method.toUpperCase()} /admin/${route.path}`,
      );
      if (route.method !== 'get') {
        expect(JSON.parse(seen[0].body.toString('utf8'))).toEqual(route.body);
      }
    },
  );

  it('research_bot allowed: PATCH and DELETE reach the gateway for configured-agent ids', async () => {
    const ids = ['research_bot', 'Research_Bot', 'a', '_x', '-x', 'a.b-c_d', 'x'.repeat(64)];
    for (const id of ids) {
      for (const method of ['patch', 'delete']) {
        seen = [];
        const res = await send('manage', method, `agents/${id}?${ETAG_QUERY}`, {});
        expect([method, id, res.status]).toEqual([method, id, 200]);
        expect([method, id, seen[0]?.url]).toEqual([method, id, `/admin/agents/${id}`]);
      }
    }
  });

  it('.x refused: an id starting with a dot, or not an id, never reaches the gateway', async () => {
    const ids = [
      '.x',
      '%2Ex',
      '..',
      '%2E%2E',
      '.',
      '.research_bot',
      'x'.repeat(65),
      'a%2Fb',
      'a%2F..%2F..%2Fconfig',
      'research%20bot',
      'research_bot%00',
      'research_bot%0A',
      'r%C3%A9search',
      'research~bot',
    ];
    for (const id of ids) {
      for (const method of ['patch', 'delete']) {
        const res = await send('manage', method, `agents/${id}?${ETAG_QUERY}`, {});
        expect([method, id, res.status]).toEqual([method, id, 404]);
      }
    }
    expect(seen).toEqual([]);
  });

  it('no other agents path or method reaches the gateway', async () => {
    const outside = [
      ['get', 'agents/research_bot'],
      ['post', 'agents/research_bot'],
      ['put', 'agents/research_bot'],
      ['patch', 'agents'],
      ['delete', 'agents'],
      ['put', 'agents'],
      ['post', 'agents/options'],
      ['get', 'agents/'],
      ['get', 'agentsx'],
      ['get', 'agents/optionsx'],
      ['get', 'agents/options/x'],
      ['patch', 'agents/'],
      ['patch', 'agents/research_bot/'],
      ['patch', 'agents/research_bot/x'],
      ['delete', 'agents/research_bot/x'],
      ['patch', 'x/agents/research_bot'],
      ['delete', 'x/agents/research_bot'],
      ['get', 'Agents'],
      // The id rule is case-sensitive about the word "agents", as the gateway's routes are.
      ['patch', 'Agents/research_bot'],
      ['delete', 'AGENTS/research_bot'],
    ];
    for (const [method, path] of outside) {
      const res = await send('manage', method, path, {});
      expect([method, path, res.status]).toEqual([method, path, 404]);
    }
    expect(seen).toEqual([]);
  });

  it('the reads need read:configs, the writes manage:configs', async () => {
    for (const route of ROUTES) {
      seen = [];
      const res = await send('readOnly', route.method, route.path, route.body);
      const expected = route.write ? 403 : 200;
      expect([route.method, route.path, res.status]).toEqual([route.method, route.path, expected]);
      expect(seen).toHaveLength(route.write ? 0 : 1);
    }
  });
});

describe('ifMatch on the agents routes', () => {
  it("ifMatch passed: PATCH and DELETE carry the page's etag to the gateway as If-Match", async () => {
    for (const method of ['patch', 'delete']) {
      seen = [];
      const res = await send('manage', method, `agents/research_bot?${ETAG_QUERY}`, {
        name: 'Researcher',
      })
        // The browser's own header is never what the gateway gets.
        .set('if-match', '"ffffffffffffffffffffffffffffffff"');
      expect(res.status).toBe(200);
      expect(seen).toHaveLength(1);
      expect([method, seen[0].headers['if-match']]).toEqual([method, ETAG]);
      // The query carried the etag to the proxy; it goes no further.
      expect(seen[0].url).toBe('/admin/agents/research_bot');
    }
  });

  it('ifMatch passed: without one the gateway gets no If-Match, and its etag refusals reach the page', async () => {
    answer = (req) =>
      req.headers['if-match']
        ? {
            status: 412,
            body: '{"ok":false,"error":"This agent changed since you opened it.","code":"stale"}',
          }
        : {
            status: 428,
            body: '{"ok":false,"error":"Send the etag read with the agent (If-Match).","code":"etag_required"}',
          };
    for (const method of ['patch', 'delete']) {
      seen = [];
      const missing = await send('manage', method, 'agents/research_bot', {});
      expect(seen[0].headers['if-match']).toBeUndefined();
      expect([missing.status, missing.body.code]).toEqual([428, 'etag_required']);
      const stale = await send('manage', method, `agents/research_bot?${ETAG_QUERY}`, {});
      expect([stale.status, stale.body.code]).toEqual([412, 'stale']);
      expect(stale.body.error).toBe('This agent changed since you opened it.');
    }
  });

  it('a weak or malformed ifMatch is refused, never sent on or dropped', async () => {
    for (const ifMatch of [`W/${ETAG}`, '*', '0123abc', '"0123ABC"', `${ETAG},${ETAG}`]) {
      const res = await send(
        'manage',
        'patch',
        `agents/research_bot?ifMatch=${encodeURIComponent(ifMatch)}`,
        {},
      );
      expect([ifMatch, res.status]).toEqual([ifMatch, 400]);
    }
    expect(seen).toEqual([]);
  });
});

describe('the admin role on the agents routes', () => {
  it('admin role forced: the gateway is told role "admin" and the session user, whatever the browser sends', async () => {
    for (const route of ROUTES) {
      seen = [];
      const res = await send('manage', route.method, route.path, route.body)
        .set('x-mindstone-user-role', 'user')
        .set('x-mindstone-user-id', 'someone-else')
        .set('x-mindstone-admin-token', 'forged')
        .set('authorization', 'Bearer forged');
      expect(res.status).toBe(200);
      const { headers } = seen[0];
      expect([route.path, headers['x-mindstone-user-role']]).toEqual([route.path, 'admin']);
      expect(headers['x-mindstone-user-id']).toBe(CALLERS.manage.id);
      expect(headers['x-mindstone-admin-token']).toBe('admin-token-synthetic');
      expect(headers.authorization).toBe('Bearer service-token-synthetic');
    }
  });

  it('admin role forced: anyone not an Admin by role is refused before the gateway, every capability or not', async () => {
    for (const caller of ['user', 'userWithAdminCaps', 'customRoleWithAdminCaps']) {
      for (const route of ROUTES) {
        const res = await send(caller, route.method, route.path, route.body);
        expect([caller, route.method, route.path, res.status]).toEqual([
          caller,
          route.method,
          route.path,
          403,
        ]);
      }
    }
    const signedOut = await send(undefined, 'get', 'agents');
    expect(signedOut.status).toBe(401);
    expect(seen).toEqual([]);
  });

  it('signed as the proxy signs: each agents request verifies for exactly what the gateway received', async () => {
    for (const route of ROUTES) {
      seen = [];
      const path =
        route.method === 'patch' || route.method === 'delete'
          ? `${route.path}?${ETAG_QUERY}`
          : route.path;
      const res = await send('manage', route.method, path, route.body);
      expect(res.status).toBe(200);
      const received = seen[0];
      const header = received.headers[SIGNATURE];
      expect(parseSignature(header)).toMatchObject({ scope: 'request', model: null });
      const values = receivedValues(received.headers);
      expect(values.slice(0, 2)).toEqual([CALLERS.manage.id, 'admin']);
      expect([
        route.path,
        verifiesFor(header, KEY.publicKey, {
          method: received.method,
          target: received.url,
          body: received.body,
          values,
        }),
      ]).toEqual([route.path, true]);
      // Signed for role "admin": the same signature doesn't verify for another role.
      expect(
        verifiesFor(header, KEY.publicKey, {
          method: received.method,
          target: received.url,
          body: received.body,
          values: [values[0], 'user', ...values.slice(2)],
        }),
      ).toBe(false);
      if (route.method !== 'get') {
        // Over the body's bytes: a changed talk or pair write doesn't verify.
        expect(
          verifiesFor(header, KEY.publicKey, {
            method: received.method,
            target: received.url,
            body: Buffer.from(JSON.stringify({ ...route.body, talks: true })),
            values,
          }),
        ).toBe(false);
      }
    }
  });
});
