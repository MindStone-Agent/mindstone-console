/**
 * The Console's own routes to the MindStone gateway sign what they send (MindStone-Agent #394):
 * the admin pages' proxy and file downloads, usage, plan and model names. A stub gateway records
 * each request as it arrives on the wire (method, path and query, the body's bytes, headers), and
 * each test checks the `request`-scope signature against exactly that, with the public key of a key
 * made here. Also: the per-user limit on usage, plan and model names (10 a second, the 11th 429)
 * and none on the Admin pages; a gateway refusal of the signature reaches the browser as 502.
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
  requireCapability: () => (req, res, next) => next(),
  hasCapability: jest.fn(async (user) => user.role === 'ADMIN'),
}));

const KEY = testIdentityKey();
const SIGNATURE = 'x-mindstone-identity-signature';
const ADMIN = { id: '6650f1c2a9b3e4d5f6a7b801', role: 'ADMIN' };
/** The User caller; a new id for each test, so the per-user limit counts each test on its own. */
const USER = { id: '', role: 'USER' };

let gateway;
let console_;
/** What the gateway received, in order. */
let seen;
/** The gateway's answer to a request: { status, body, type }. */
let answer;
let savedEnv;

beforeAll(async () => {
  savedEnv = {
    MINDSTONE_GATEWAY_URL: process.env.MINDSTONE_GATEWAY_URL,
    MINDSTONE_GATEWAY_TOKEN: process.env.MINDSTONE_GATEWAY_TOKEN,
    MINDSTONE_ADMIN_TOKEN: process.env.MINDSTONE_ADMIN_TOKEN,
  };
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
      const { status = 200, body = '{"ok":true}', type = 'application/json' } = answer(req);
      res.writeHead(status, { 'content-type': type });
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
    const who = req.headers['x-test-user'];
    const callers = { admin: { ...ADMIN }, user: { ...USER } };
    req.user = callers[who] ?? (who ? { id: who, role: 'USER' } : undefined);
    next();
  });
  app.use('/api/mindstone', require('../mindstone'));
  app.use('/api/mindstone-model-names', require('../mindstoneModelNames'));
  app.use('/api/mindstone-usage', require('../mindstoneUsage'));
  app.use('/api/mindstone-plan', require('../mindstonePlan'));
  await new Promise((resolve) => {
    console_ = app.listen(0, '127.0.0.1', resolve);
  });
});

afterAll(async () => {
  await new Promise((resolve) => console_.close(resolve));
  await new Promise((resolve) => gateway.close(resolve));
  for (const [key, value] of Object.entries(savedEnv)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
});

/** Each test starts with an empty limiter count: its own user ids. */
let userSeq = 0;
const freshUser = () => `6650f1c2a9b3e4d5f6a7${String(++userSeq).padStart(4, '0')}`;

beforeEach(() => {
  USER.id = freshUser();
  seen = [];
  answer = (req) => {
    if (req.url.startsWith('/v1/models')) {
      return { body: JSON.stringify({ data: [{ id: 'mindstone/default' }] }) };
    }
    if (req.url.startsWith('/admin/status')) {
      return {
        body: JSON.stringify({ system: { agents: [{ agentId: 'default', name: 'House' }] } }),
      };
    }
    return {};
  };
  require('../mindstoneModelNames').resetCache();
});

/** The signature on a received request verifies for exactly what was received. */
function expectSignedAsReceived(received) {
  const header = received.headers[SIGNATURE];
  expect(parseSignature(header)).toMatchObject({ scope: 'request', model: null });
  expect(
    verifiesFor(header, KEY.publicKey, {
      method: received.method,
      target: received.url,
      body: received.body,
      values: receivedValues(received.headers),
    }),
  ).toBe(true);
}

const get = (path, who) => request(console_).get(path).set('x-test-user', who);

describe('each route signs what it sends', () => {
  it('the admin proxy: a read with its query, signed as received (C7)', async () => {
    const res = await get('/api/mindstone/admin/logs?lines=40', 'admin');
    expect(res.status).toBe(200);
    expect(seen).toHaveLength(1);
    expect(seen[0].url).toBe('/admin/logs?lines=40');
    expectSignedAsReceived(seen[0]);
    // The query is in what was signed: the same signature doesn't verify without it.
    expect(
      verifiesFor(seen[0].headers[SIGNATURE], KEY.publicKey, {
        method: 'GET',
        target: '/admin/logs',
        body: seen[0].body,
        values: receivedValues(seen[0].headers),
      }),
    ).toBe(false);
  });

  it('the admin proxy: a write, its body digest over the bytes the gateway received (C7)', async () => {
    const body = { value: 'é ü 中', n: [1, 2, 3] };
    const res = await request(console_)
      .patch('/api/mindstone/admin/config/memory?ifMatch=%22abc%22')
      .set('x-test-user', 'admin')
      .send(body);
    expect(res.status).toBe(200);
    expect(seen[0].body.toString('utf8')).toBe(JSON.stringify(body));
    expectSignedAsReceived(seen[0]);
    expect(
      verifiesFor(seen[0].headers[SIGNATURE], KEY.publicKey, {
        method: 'PATCH',
        target: seen[0].url,
        body: Buffer.from(JSON.stringify({ ...body, value: 'e' })),
        values: receivedValues(seen[0].headers),
      }),
    ).toBe(false);
  });

  it('a file download (C8)', async () => {
    answer = () => ({ status: 404, body: '{"ok":false}' });
    await get(`/api/mindstone/files/${'a'.repeat(32)}`, 'admin');
    expect(seen[0].url).toBe(`/admin/files/${'a'.repeat(32)}`);
    expectSignedAsReceived(seen[0]);
  });

  it('usage, with the report’s filters in the query (C9)', async () => {
    const res = await get('/api/mindstone-usage/summary?from=2026-12-01&to=2026-12-12', 'user');
    expect(res.status).toBe(200);
    expect(seen[0].url).toBe('/admin/usage/summary?from=2026-12-01&to=2026-12-12');
    expect(seen[0].headers['x-mindstone-user-role']).toBe('user');
    expectSignedAsReceived(seen[0]);
  });

  it('a plan, read and cleared, with an encoded conversation id (C10)', async () => {
    await get('/api/mindstone-plan/conversations/conv%2Fwith%20slash', 'user');
    await request(console_)
      .delete('/api/mindstone-plan/conversations/c-2')
      .set('x-test-user', 'user');
    expect(seen.map((r) => `${r.method} ${r.url}`)).toEqual([
      'GET /admin/conversations/conv%2Fwith%20slash/plan',
      'DELETE /admin/conversations/c-2/plan',
    ]);
    seen.forEach(expectSignedAsReceived);
    expect(seen[0].headers['x-mindstone-user-role']).toBe('USER');
  });

  it('model names: the status read and the caller’s own model list (C11, C12)', async () => {
    const res = await get('/api/mindstone-model-names', 'user');
    expect(res.status).toBe(200);
    expect(seen.map((r) => `${r.method} ${r.url}`)).toEqual([
      'GET /admin/status',
      'GET /v1/models',
    ]);
    seen.forEach(expectSignedAsReceived);
    expect(seen[0].headers['x-mindstone-user-id']).toBe('mindstone-console');
    expect(seen[1].headers['x-mindstone-user-id']).toBe(USER.id);
    expect(seen[1].headers['x-mindstone-user-role']).toBe('USER');
  });

  it('the nonce differs on every call, even for two identical requests', async () => {
    await get('/api/mindstone/admin/status', 'admin');
    await get('/api/mindstone/admin/status', 'admin');
    const [a, b] = seen.map((r) => parseSignature(r.headers[SIGNATURE]).nonce);
    expect(a).toMatch(/^[A-Za-z0-9_-]{22}$/);
    expect(b).not.toBe(a);
    expect(seen[0].headers[SIGNATURE]).not.toBe(seen[1].headers[SIGNATURE]);
  });

  it.each([
    ['the admin proxy', '/api/mindstone/admin/status', 'admin'],
    ['usage', '/api/mindstone-usage/summary', 'user'],
    ['the plan', '/api/mindstone-plan/conversations/c-1', 'user'],
  ])(
    '%s: a signature header sent by the browser is replaced, never passed on',
    async (_name, path, who) => {
      const forged =
        'v1;kid=0000000000000000;ts=1;scope=request;nonce=AAAAAAAAAAAAAAAAAAAAAA;model=;sig=' +
        'A'.repeat(86);
      await get(path, who)
        .set(SIGNATURE, forged)
        .set('x-mindstone-user-id', 'someone-else')
        .set('x-mindstone-user-role', 'admin');
      expect(seen).toHaveLength(1);
      expect(seen[0].headers[SIGNATURE]).not.toBe(forged);
      expect(seen[0].headers['x-mindstone-user-id']).not.toBe('someone-else');
      expectSignedAsReceived(seen[0]);
    },
  );
});

describe('gatewayRequest (the one way to the gateway)', () => {
  const api = require('@librechat/api');
  const { gatewayRequest } = require('~/server/services/MindStone/gateway');
  const smuggled = {
    'X-Mindstone-Identity-Signature': 'v1;smuggled',
    'x-mindstone-user-id': 'someone-else',
    'X-MindStone-User-Role': 'admin',
    'x-mindstone-conversation-id': 'other-conversation',
    authorization: 'Bearer other-token',
    'x-mindstone-admin-token': 'other-credential',
    'if-match': '"abc"',
  };

  it.each([
    ['with a signing key', true],
    ['without a signing key', false],
  ])(
    '%s: a caller’s extra headers can’t set the credentials, identity or signature headers',
    async (_name, withKey) => {
      if (!withKey) {
        delete process.env.MINDSTONE_IDENTITY_SIGNING_KEY;
        api.resetMindStoneIdentityKey();
        api.loadMindStoneIdentityKey();
      }
      try {
        await gatewayRequest({
          path: '/admin/status',
          identity: { userId: USER.id, role: 'user' },
          admin: true,
          headers: smuggled,
        });
      } finally {
        process.env.MINDSTONE_IDENTITY_SIGNING_KEY = KEY.privateKey;
        api.resetMindStoneIdentityKey();
      }
      const received = seen[0].headers;
      expect(received['x-mindstone-user-id']).toBe(USER.id);
      expect(received['x-mindstone-user-role']).toBe('user');
      expect(received['x-mindstone-conversation-id']).toBeUndefined();
      expect(received.authorization).toBe('Bearer service-token-synthetic');
      expect(received['x-mindstone-admin-token']).toBe('admin-token-synthetic');
      expect(received['if-match']).toBe('"abc"');
      if (withKey) {
        expectSignedAsReceived(seen[0]);
      } else {
        expect(received[SIGNATURE]).toBeUndefined();
      }
    },
  );

  it('sends exactly the bytes it signed, for a byte array that is not a Buffer', async () => {
    const bytes = new Uint8Array(Buffer.from('{"value":"é 中"}', 'utf8'));
    await gatewayRequest({
      path: '/admin/config/memory',
      method: 'PATCH',
      identity: { userId: ADMIN.id, role: 'admin' },
      admin: true,
      contentType: 'application/json',
      body: bytes,
    });
    expect(Buffer.from(bytes).equals(seen[0].body)).toBe(true);
    expectSignedAsReceived(seen[0]);
  });
});

/**
 * MindStone-Agent #786: the gateway takes a Teams Admin list only when signed as the Console's own id,
 * mindstone-console. The Console signs as it only in its own calls (mindstoneModelNames.js readNames and
 * teamsAdmins.js pushTeamsAdmins, each with `system: true`); a person's request never carries it.
 */
describe("the Console's own identity is never a person's (MindStone-Agent #786)", () => {
  const { gatewayRequest, CONSOLE_IDENTITY } = require('~/server/services/MindStone/gateway');

  it.each(['mindstone-console', 'MindStone-Console'])(
    'a person-scoped request as %s is refused and never sent',
    async (userId) => {
      await expect(
        gatewayRequest({
          path: '/admin/teams/admins',
          method: 'POST',
          identity: { userId, role: 'admin' },
          admin: true,
          contentType: 'application/json',
          body: '{"purpose":"mindstone.teams.admins.v1","sequence":1,"issuedAt":"x","admins":[]}',
        }),
      ).rejects.toThrow(/reserved/);
      expect(seen).toEqual([]);
    },
  );

  it('a signed-in session whose id is that literal reaches the gateway with nothing', async () => {
    const res = await get('/api/mindstone-plan/conversations/c-1', 'mindstone-console');
    expect(res.status).toBeGreaterThanOrEqual(500);
    expect(seen).toEqual([]);
  });

  it('the Console itself, with system: true, is signed as it, request scope', async () => {
    await gatewayRequest({
      path: '/admin/status',
      identity: CONSOLE_IDENTITY,
      system: true,
      admin: true,
    });
    expect(seen).toHaveLength(1);
    expect(seen[0].headers['x-mindstone-user-id']).toBe('mindstone-console');
    expectSignedAsReceived(seen[0]);
  });
});

describe('a gateway refusal of the signature', () => {
  it.each([
    ['the admin proxy', '/api/mindstone/admin/status', 'admin'],
    ['usage', '/api/mindstone-usage/summary', 'user'],
    ['the plan', '/api/mindstone-plan/conversations/c-1', 'user'],
  ])(
    '%s: 502 with the gateway’s text and code, never a 401 that ends the session',
    async (_n, path, who) => {
      const error =
        "The request's identity signature is outside its time window. Check the Console's and the gateway's clocks, then send it again.";
      answer = () => ({
        status: 401,
        body: JSON.stringify({ ok: false, error, code: 'identity_signature_expired' }),
      });
      const res = await get(path, who);
      expect(res.status).toBe(502);
      expect(res.body).toEqual({ ok: false, error, code: 'identity_signature_expired' });
    },
  );
});

describe('a refusal on file downloads and model names', () => {
  const { logger } = require('@librechat/data-schemas');
  const error =
    "The request's identity signature is outside its time window. Check the Console's and the gateway's clocks, then send it again.";
  const refused = () => ({
    status: 401,
    body: JSON.stringify({ ok: false, error, code: 'identity_signature_expired' }),
  });

  it('a file download: 502 with the gateway’s text and code', async () => {
    answer = refused;
    const res = await get(`/api/mindstone/files/${'b'.repeat(32)}`, 'admin');
    expect(res.status).toBe(502);
    expect(res.body).toEqual({ ok: false, error, code: 'identity_signature_expired' });
  });

  it.each([
    ['the status read', 'status 401 identity_signature_expired', 'admin'],
    ['the caller’s model list', 'models 401 identity_signature_expired', 'user'],
  ])('model names, %s refused: no names, and the log names the code', async (_n, logged, who) => {
    answer = (req) => {
      if (who === 'user' && req.url.startsWith('/admin/status')) {
        return {
          body: JSON.stringify({ system: { agents: [{ agentId: 'default', name: 'House' }] } }),
        };
      }
      return refused();
    };
    logger.warn.mockClear();
    const res = await get('/api/mindstone-model-names', who);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ names: {}, descriptions: {} });
    const lines = logger.warn.mock.calls.map((call) => call.map(String).join(' '));
    expect(lines.some((line) => line.includes(`gateway ${logged}`))).toBe(true);
  });
});

describe('the per-user limit', () => {
  /**
   * The limiter's window is read from Date.now(). Held still for each burst, so every request of it falls in one
   * window however slow the host is; the requests themselves still run for real.
   */
  let clock;
  beforeEach(() => {
    const now = Date.now();
    clock = jest.spyOn(Date, 'now').mockReturnValue(now);
  });
  afterEach(() => clock.mockRestore());

  it('the 11th request in a second from one user is 429, across usage, plan and model names', async () => {
    const who = freshUser();
    const paths = [
      '/api/mindstone-usage/summary',
      '/api/mindstone-plan/conversations/c-1',
      '/api/mindstone-model-names',
    ];
    const statuses = [];
    for (let i = 0; i < 11; i += 1) {
      statuses.push((await get(paths[i % 3], who)).status);
    }
    expect(statuses.slice(0, 10)).toEqual(Array(10).fill(200));
    expect(statuses[10]).toBe(429);
    // Another user is not held back by the first.
    expect((await get('/api/mindstone-usage/summary', freshUser())).status).toBe(200);
  });

  it.each([
    ['usage', '/api/mindstone-usage/summary'],
    ['the plan', '/api/mindstone-plan/conversations/c-1'],
    ['model names', '/api/mindstone-model-names'],
  ])('%s alone: 10 pass, the 11th is 429', async (_name, path) => {
    const who = freshUser();
    const statuses = [];
    for (let i = 0; i < 11; i += 1) statuses.push((await get(path, who)).status);
    expect(statuses.filter((s) => s === 200)).toHaveLength(10);
    expect(statuses[10]).toBe(429);
  });

  it('the Admin pages are not limited', async () => {
    const statuses = [];
    for (let i = 0; i < 15; i += 1)
      statuses.push((await get('/api/mindstone/admin/status', 'admin')).status);
    expect(statuses).toEqual(Array(15).fill(200));
  });
});
