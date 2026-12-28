/**
 * Users' agents through the Console's admin proxy (routes/mindstone.js; console #387, MindStone-Agent #555):
 * GET users-agents and PUT users-agents, and the restart and status reads the Settings card's wait makes. Pinned on
 * the wire, against a stub gateway that records every request as it arrives:
 * - the allowlist lets exactly GET and PUT users-agents through, signed (`request` scope) over exactly what the
 *   gateway received, as role "admin" and the session user's id, with the page's ifMatch as If-Match;
 * - before a PUT, the proxy reads the gateway's permissions (signed too), and sends the change only when advanced
 *   settings read as on; a read that fails refuses it;
 * - the gateway's answers and refusals reach the page as sent, except a refusal of the Console's signature, which
 *   reaches it as 502 with the gateway's sentence and code;
 * - only an Admin by role with manage:configs can change it, and nobody else's request reaches the gateway.
 * scripts/mindstone-users-agents-switch-mutation.mjs breaks each rule in the code and checks the row named for it fails.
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
  manage: { id: '6650f1c2a9b3e4d5f6a7b811', role: 'ADMIN', capabilities: ALL },
  readOnly: {
    id: '6650f1c2a9b3e4d5f6a7b812',
    role: 'ADMIN',
    capabilities: [SystemCapabilities.ACCESS_ADMIN, SystemCapabilities.READ_CONFIGS],
  },
  user: { id: '6650f1c2a9b3e4d5f6a7b813', role: 'USER', capabilities: [] },
  userWithAdminCaps: { id: '6650f1c2a9b3e4d5f6a7b814', role: 'USER', capabilities: ALL },
  customRoleWithAdminCaps: { id: '6650f1c2a9b3e4d5f6a7b815', role: 'OPERATORS', capabilities: ALL },
};
/** The config etag as the gateway writes one. */
const ETAG = '"0123456789abcdef0123456789abcdef"';
const ETAG_QUERY = `ifMatch=${encodeURIComponent(ETAG)}`;
const OLD_BOOT = '11111111-1111-4111-8111-111111111111';
const NEW_BOOT = '22222222-2222-4222-8222-222222222222';

/** The gateway's answers, as MindStone-Agent v0.3.20-beta sends them. */
const STATE = {
  ok: true,
  enabled: false,
  maxAgentsPerUser: 5,
  maxAgentsPerUserLimit: 1000,
  consoleKeyIds: ['b2ee710a91474709'],
  migration: { state: 'absent' },
  bootId: OLD_BOOT,
  etag: ETAG,
};
const TURNED_ON = {
  ok: true,
  enabled: true,
  maxAgentsPerUser: 5,
  actions: ['turned_on'],
  restartRequired: true,
  bootId: OLD_BOOT,
  migration: { version: 1, steps: ['defaultStore', 'approvalsOwner'] },
  overCapOwners: 0,
  etag: '"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"',
};
const TURNED_OFF = {
  ...TURNED_ON,
  enabled: false,
  actions: ['turned_off'],
  migration: null,
};
const CAP_CHANGED = {
  ...TURNED_ON,
  maxAgentsPerUser: 1,
  actions: ['cap_changed'],
  restartRequired: false,
  migration: { version: 1, steps: ['defaultStore', 'approvalsOwner'] },
  overCapOwners: 1,
};
const ADVANCED_ON = { ok: true, permissions: { advancedSettings: true } };

let gateway;
let consoleServer;
/** What the gateway received, in order. */
let seen;
/** The gateway's answers: `METHOD /path` -> { status, body }; a body that is a string is sent as it is. */
let answers;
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
      const answer = answers[`${req.method} ${req.url.split('?')[0]}`] ?? {};
      if (answer.reset) {
        // No answer: the connection closes, so the Console's request to the gateway fails.
        req.socket.destroy();
        return;
      }
      const { status = 200, body = { ok: true } } = answer;
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(typeof body === 'string' ? body : JSON.stringify(body));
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
  answers = {
    'GET /admin/permissions': { body: ADVANCED_ON },
    'GET /admin/users-agents': { body: STATE },
    'PUT /admin/users-agents': { body: TURNED_ON },
  };
});

/** One request from the browser to the proxy, as `caller`. */
function send(caller, method, path, body) {
  const req = request(consoleServer)[method](`/api/mindstone/admin/${path}`);
  if (caller) req.set('x-test-caller', caller);
  return method === 'get' ? req : req.send(body ?? {});
}

/** Whether a request the gateway received is signed, as the manage Admin with role admin, over what it received. */
function signedAsTheAdmin(received) {
  const header = received.headers[SIGNATURE];
  const parsed = parseSignature(header);
  const values = receivedValues(received.headers);
  return {
    scope: parsed?.scope,
    who: values.slice(0, 2),
    admin: received.headers['x-mindstone-admin-token'],
    verifies: verifiesFor(header, KEY.publicKey, {
      method: received.method,
      target: received.url,
      body: received.body,
      values,
    }),
  };
}
const SIGNED = {
  scope: 'request',
  who: [CALLERS.manage.id, 'admin'],
  admin: 'admin-token-synthetic',
  verifies: true,
};

describe('users-agents reads and changes', () => {
  it('UA-R1 GET reaches the gateway signed, as the Admin, and its answer passes as sent', async () => {
    const res = await send('manage', 'get', 'users-agents').set('x-mindstone-user-role', 'user');
    expect(res.status).toBe(200);
    expect(res.body).toEqual(STATE);
    expect(seen.map((r) => `${r.method} ${r.url}`)).toEqual(['GET /admin/users-agents']);
    expect(signedAsTheAdmin(seen[0])).toEqual(SIGNED);
    // Reading needs read:configs only.
    seen = [];
    const readOnly = await send('readOnly', 'get', 'users-agents');
    expect([readOnly.status, seen.length]).toEqual([200, 1]);
  });

  it('UA-R2 turning on: the permissions are read first, then the PUT is sent signed over its bytes with If-Match', async () => {
    const res = await send('manage', 'put', `users-agents?${ETAG_QUERY}`, { enabled: true })
      // The browser's own header is not what the gateway gets.
      .set('if-match', '"ffffffffffffffffffffffffffffffff"');
    expect(res.status).toBe(200);
    expect(res.body).toEqual(TURNED_ON);
    expect(seen.map((r) => `${r.method} ${r.url}`)).toEqual([
      'GET /admin/permissions',
      'PUT /admin/users-agents',
    ]);
    expect(signedAsTheAdmin(seen[0])).toEqual(SIGNED);
    const put = seen[1];
    expect(put.body.toString('utf8')).toBe('{"enabled":true}');
    expect(put.headers['if-match']).toBe(ETAG);
    expect(signedAsTheAdmin(put)).toEqual(SIGNED);
    // Over the body's bytes: the same signature doesn't verify for the opposite change.
    expect(
      verifiesFor(put.headers[SIGNATURE], KEY.publicKey, {
        method: put.method,
        target: put.url,
        body: Buffer.from('{"enabled":false}'),
        values: receivedValues(put.headers),
      }),
    ).toBe(false);
  });

  it('UA-R3 turning off: the same, and the answer passes as sent', async () => {
    answers['PUT /admin/users-agents'] = { body: TURNED_OFF };
    const res = await send('manage', 'put', `users-agents?${ETAG_QUERY}`, { enabled: false });
    expect(res.status).toBe(200);
    expect(res.body).toEqual(TURNED_OFF);
    expect(seen.map((r) => `${r.method} ${r.url}`)).toEqual([
      'GET /admin/permissions',
      'PUT /admin/users-agents',
    ]);
    expect(seen[1].body.toString('utf8')).toBe('{"enabled":false}');
    expect(seen[1].headers['if-match']).toBe(ETAG);
    expect(signedAsTheAdmin(seen[1])).toEqual(SIGNED);
  });

  it('UA-R4 the limit: the PUT carries it and overCapOwners reaches the page', async () => {
    answers['PUT /admin/users-agents'] = { body: CAP_CHANGED };
    const res = await send('manage', 'put', `users-agents?${ETAG_QUERY}`, { maxAgentsPerUser: 1 });
    expect(res.status).toBe(200);
    expect(res.body.overCapOwners).toBe(1);
    expect(res.body).toEqual(CAP_CHANGED);
    expect(seen[1].body.toString('utf8')).toBe('{"maxAgentsPerUser":1}');
    expect(signedAsTheAdmin(seen[1])).toEqual(SIGNED);
  });

  it('UA-R5 each gateway refusal passes with its status and body unchanged', async () => {
    const refusals = [
      [
        409,
        'console_key_missing',
        "Users' agents need the Console's signing key, and this gateway has none. On the Docker stack, run the installer again with a Console release that signs; it sets up the key. On a native install, follow step B5.7 in the README. Nothing was changed.",
      ],
      [
        409,
        'console_not_signing',
        "This Console's signing key doesn't match the gateway's. Run the installer again (Docker stack), or check step B5.7 (native). Nothing was changed.",
      ],
      [
        409,
        'reserved_ids',
        'Some agent ids in the config start with "ua-", which is kept for Users\' agents. Rename them on the gateway host first. Nothing was changed.',
      ],
      [
        409,
        'marker_bad',
        "The multi-user migration marker can't be read. Fix or remove it on the gateway host first (mindstone doctor names it). Nothing was changed.",
      ],
      [
        409,
        'test_pause_set',
        "A test setting (MINDSTONE_TEST_TURN_PAUSE_FILE) is set in the gateway's environment. Unset it on the gateway host first. Nothing was changed.",
      ],
      [422, 'cap_invalid', 'multiUser.maxAgentsPerUser must be a whole number from 1 to 1000'],
      [
        400,
        'invalid_body',
        'the body must be { enabled?: true or false, maxAgentsPerUser?: a whole number from 1 to 1000 }, with at least one',
      ],
      [412, 'etag', 'the config changed since you read it; reload and try again'],
      [403, 'advanced', "switching Users' agents needs the advanced-settings permission"],
    ];
    for (const [status, code, error] of refusals) {
      const body = { ok: false, code, error };
      answers['PUT /admin/users-agents'] = { status, body };
      const res = await send('manage', 'put', `users-agents?${ETAG_QUERY}`, { enabled: true });
      expect([code, res.status, res.body]).toEqual([code, status, body]);
    }
  });

  it("UA-R6 a request the gateway can't verify reaches the page as 502 with the gateway's sentence and code", async () => {
    const refusals = [
      [
        'identity_signature_required',
        'A request that names a user must be signed by the Console. A script using the service token sends no user or role headers.',
      ],
      ['identity_signature_invalid', "The request's identity signature isn't valid."],
    ];
    for (const [code, error] of refusals) {
      answers['PUT /admin/users-agents'] = { status: 401, body: { ok: false, code, error } };
      const res = await send('manage', 'put', `users-agents?${ETAG_QUERY}`, { enabled: true });
      expect([code, res.status, res.body]).toEqual([code, 502, { ok: false, error, code }]);
      // The permissions read refused the same way: 502 with its words, and no PUT.
      answers['PUT /admin/users-agents'] = { body: TURNED_ON };
      answers['GET /admin/permissions'] = { status: 401, body: { ok: false, code, error } };
      seen = [];
      const read = await send('manage', 'put', `users-agents?${ETAG_QUERY}`, { enabled: true });
      expect([code, read.status, read.body]).toEqual([code, 502, { ok: false, error, code }]);
      expect(seen.map((r) => r.method)).toEqual(['GET']);
      answers['GET /admin/permissions'] = { body: ADVANCED_ON };
    }
  });

  it('UA-R7 the restart wait: restart, its refusals and a status from before the restart pass to the page', async () => {
    const accepted = {
      ok: true,
      restarting: true,
      supervisor: 'systemd',
      startedAt: '2026-12-28T10:00:00.000Z',
      bootId: OLD_BOOT,
    };
    answers['POST /admin/restart'] = { status: 202, body: accepted };
    const restart = await send('manage', 'post', 'restart', {});
    expect([restart.status, restart.body]).toEqual([202, accepted]);
    for (const [status, code, error] of [
      [
        409,
        'no_supervisor',
        "no supervisor is declared for this gateway, so it can't restart itself; restart it on the gateway host",
      ],
      [429, 'rate_limited', 'too many restarts; wait a few minutes'],
    ]) {
      answers['POST /admin/restart'] = { status, body: { ok: false, code, error } };
      const refused = await send('manage', 'post', 'restart', {});
      expect([code, refused.status, refused.body]).toEqual([
        code,
        status,
        { ok: false, code, error },
      ]);
    }
    const error = 'This request was signed before the gateway started.';
    answers['GET /admin/status'] = {
      status: 401,
      body: { ok: false, code: 'identity_signature_before_restart', error },
    };
    const early = await send('manage', 'get', 'status');
    expect([early.status, early.body]).toEqual([
      502,
      { ok: false, error, code: 'identity_signature_before_restart' },
    ]);
    answers['GET /admin/status'] = { body: { ok: true, bootId: NEW_BOOT } };
    const back = await send('manage', 'get', 'status');
    expect([back.status, back.body.bootId]).toEqual([200, NEW_BOOT]);
  });
});

describe("who may change Users' agents", () => {
  it('UA-R8 a User, a custom role and a read-only Admin are refused before the gateway', async () => {
    for (const caller of ['user', 'userWithAdminCaps', 'customRoleWithAdminCaps']) {
      for (const [method, body] of [
        ['get', undefined],
        ['put', { enabled: true }],
        ['put', { maxAgentsPerUser: 3 }],
      ]) {
        const res = await send(caller, method, `users-agents?${ETAG_QUERY}`, body);
        expect([caller, method, res.status]).toEqual([caller, method, 403]);
      }
    }
    for (const body of [{ enabled: true }, { enabled: false }, { maxAgentsPerUser: 3 }]) {
      const res = await send('readOnly', 'put', `users-agents?${ETAG_QUERY}`, body);
      expect(['readOnly', body, res.status]).toEqual(['readOnly', body, 403]);
    }
    const signedOut = await send(undefined, 'put', 'users-agents', { enabled: true });
    expect(signedOut.status).toBe(401);
    expect(seen).toEqual([]);
  });

  it('UA-R8 an Admin without advanced settings is refused by the Console, and no PUT is sent', async () => {
    for (const permissions of [
      { ok: true, permissions: { advancedSettings: false } },
      { ok: true, permissions: {} },
      { ok: true },
      { ok: true, permissions: { advancedSettings: 'true' } },
    ]) {
      answers['GET /admin/permissions'] = { body: permissions };
      for (const body of [{ enabled: true }, { enabled: false }, { maxAgentsPerUser: 3 }]) {
        seen = [];
        const res = await send('manage', 'put', `users-agents?${ETAG_QUERY}`, body);
        expect([permissions, body, res.status, res.body]).toEqual([
          permissions,
          body,
          403,
          {
            ok: false,
            code: 'advanced',
            error:
              "Turning Users' agents on or off, or changing their limit, needs the advanced-settings permission.",
          },
        ]);
        expect(seen.map((r) => `${r.method} ${r.url}`)).toEqual(['GET /admin/permissions']);
        expect(signedAsTheAdmin(seen[0])).toEqual(SIGNED);
      }
    }
  });

  it('UA-R8 a permissions read that fails refuses the change, and no PUT is sent', async () => {
    for (const failing of [
      { status: 500, body: { ok: false, error: 'internal' } },
      { status: 503, body: { ok: false, error: "the config can't be read" } },
      { status: 401, body: { ok: false, error: 'unauthorized' } },
      { status: 200, body: '<html>proxy error</html>' },
      { status: 200, body: 'null' },
      { status: 404, body: { ok: false, error: 'not found' } },
    ]) {
      answers['GET /admin/permissions'] = failing;
      seen = [];
      const res = await send('manage', 'put', `users-agents?${ETAG_QUERY}`, { enabled: true });
      expect([failing.status, res.status]).toEqual([failing.status, 502]);
      expect(res.body.ok).toBe(false);
      expect(seen.map((r) => `${r.method} ${r.url}`)).toEqual(['GET /admin/permissions']);
    }
  });

  it('UA-R8 a permissions read that gets no answer refuses the change, and no PUT is sent', async () => {
    answers['GET /admin/permissions'] = { reset: true };
    for (const body of [{ enabled: true }, { enabled: false }, { maxAgentsPerUser: 3 }]) {
      seen = [];
      const res = await send('manage', 'put', `users-agents?${ETAG_QUERY}`, body);
      expect([body, res.status, res.body]).toEqual([
        body,
        502,
        { ok: false, error: "the MindStone gateway didn't answer" },
      ]);
      expect(seen.map((r) => `${r.method} ${r.url}`)).toEqual(['GET /admin/permissions']);
    }
  });

  it('UA-R9 no other users-agents path or method reaches the gateway', async () => {
    const outside = [
      ['post', 'users-agents'],
      ['patch', 'users-agents'],
      ['delete', 'users-agents'],
      ['get', 'users-agents/x'],
      ['put', 'users-agents/x'],
      ['put', 'users-agents/'],
      ['get', 'users-agentsx'],
      ['put', 'users-agentsx'],
      ['get', 'x/users-agents'],
      ['get', 'Users-Agents'],
      ['put', 'USERS-AGENTS'],
      ['get', 'users-agents%2Fx'],
      ['put', 'users-agents%2Fx'],
    ];
    for (const [method, path] of outside) {
      const res = await send('manage', method, path, { enabled: true });
      expect([method, path, res.status]).toEqual([method, path, 404]);
    }
    expect(seen).toEqual([]);
  });
});
