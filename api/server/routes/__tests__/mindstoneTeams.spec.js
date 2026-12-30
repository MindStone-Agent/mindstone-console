/**
 * A person's own Teams link (routes/mindstoneTeams.js, MindStone-Agent #491) and the revoke the Users page
 * and account deletion send (services/MindStone/teamsLinks.js), on the wire against a stub gateway that
 * records every request as it arrives:
 * - each route reaches exactly one gateway route, as the signed-in person (their id and role), signed
 *   (`request` scope) over exactly what the gateway received, with the admin credential;
 * - a choice that isn't a User agent's id never reaches the gateway;
 * - a read the gateway answers with its JSON 404 (Users' agents off) is "not available", and a code is
 *   never cached on the way;
 * - the revoke is the Admin's own when an Admin made the change, the person's when they delete their own
 *   account, and is confirmed by a 200; any other answer is judged by which gateway gave it, from its
 *   GET /health (Console #419): from a gateway at or above 0.3.24-beta (MIN_GATEWAY_WITH_CODES) nothing
 *   but a 200 confirms, from an older one a JSON 404 does (not the admin API's own), and when /health
 *   doesn't answer as the gateway nothing does.
 *
 * The stub gateway answers GET /health from `health` (by default an older gateway, 0.3.22-beta) and keeps
 * those requests out of `seen`, in `healthSeen`. So the rows before the TC rows test the older gateway's
 * rule as they did before /health was read; the TC rows test which gateway answered.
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
jest.mock('~/server/middleware/limiters/mindstoneUserLimiter', () => ({
  mindStoneUserLimiter: (req, res, next) => next(),
}));

const KEY = testIdentityKey();
const SIGNATURE = 'x-mindstone-identity-signature';
const CALLERS = {
  user: { id: '6650f1c2a9b3e4d5f6a7b803', role: 'USER' },
  admin: { id: '6650f1c2a9b3e4d5f6a7b801', role: 'ADMIN' },
};

/** The gateway's GET /health, as MindStone-Agent answers it, at this version. */
const gatewayHealth = (version) => ({
  body: JSON.stringify({
    ok: true,
    service: 'mindstone-agent-gateway',
    version,
    paths: { admin: '/admin', user: '/user' },
  }),
});
/** An older gateway (below MIN_GATEWAY_WITH_CODES): every row before the TC rows runs against it. */
const OLDER_HEALTH = gatewayHealth('0.3.22-beta');
/** A gateway that sends codes (MindStone-Agent #845). */
const CODED_HEALTH = gatewayHealth('0.3.24-beta');

let gateway;
let consoleServer;
let seen;
let answer;
/** How GET /health answers: { status, body, type, location, hang, drop }. */
let health;
/** The GET /health requests (kept out of `seen`). */
let healthSeen;
/** /health answers held open (`hang`), ended after each test. */
const hanging = [];
let savedEnv;
let savedAgent;

beforeAll(async () => {
  savedEnv = Object.fromEntries(
    [
      'MINDSTONE_GATEWAY_URL',
      'MINDSTONE_GATEWAY_TOKEN',
      'MINDSTONE_ADMIN_TOKEN',
      'MINDSTONE_IDENTITY_SIGNING_KEY',
      'BAN_VIOLATIONS',
    ].map((name) => [name, process.env[name]]),
  );
  // The wire, with bans off (no ban store here); bans on these routes: mindstoneTeams.accountBan.spec.js.
  process.env.BAN_VIOLATIONS = 'false';
  gateway = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (chunk) => chunks.push(chunk));
    req.on('end', () => {
      // GET /health (and /health-moved, where a redirecting /health points): answered from `health`, and
      // recorded in `healthSeen`, not `seen`, so each row's `seen` is the link requests alone.
      if (req.method === 'GET' && (req.url === '/health' || req.url === '/health-moved')) {
        healthSeen.push({ method: req.method, url: req.url, headers: req.headers });
        if (req.url === '/health-moved') {
          res.writeHead(200, { 'content-type': 'application/json' });
          return res.end(OLDER_HEALTH.body);
        }
        const {
          status = 200,
          body = '',
          type = 'application/json',
          location,
          hang = false,
          drop = false,
        } = health;
        if (drop) return req.socket.destroy();
        if (hang) return hanging.push(res);
        res.writeHead(status, { 'content-type': type, ...(location ? { location } : {}) });
        return res.end(body);
      }
      seen.push({
        method: req.method,
        url: req.url,
        body: Buffer.concat(chunks),
        headers: req.headers,
      });
      const {
        status = 200,
        body = '{"ok":true}',
        type = 'application/json',
        cut = false,
      } = answer(req);
      res.writeHead(status, { 'content-type': type });
      if (cut) {
        // The headers and part of the body go out, then the connection drops: the body never arrives whole.
        return res.write(body, () => setTimeout(() => res.socket?.destroy(), 50));
      }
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
  app.use('/api/mindstone-teams', require('../mindstoneTeams'));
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
  health = OLDER_HEALTH;
  healthSeen = [];
});

afterEach(() => {
  for (const res of hanging.splice(0)) res.destroy();
});

function send(caller, method, path, body) {
  const req = request(consoleServer)[method](`/api/mindstone-teams/${path}`);
  if (caller) req.set('x-test-caller', caller);
  return body === undefined ? req : req.send(body);
}

/** The received request verifies as the Console signs it, for exactly what the gateway got. */
function signedFor(received, caller) {
  const header = received.headers[SIGNATURE];
  return {
    scope: parseSignature(header)?.scope,
    who: receivedValues(received.headers).slice(0, 2),
    admin: received.headers['x-mindstone-admin-token'],
    verifies: verifiesFor(header, KEY.publicKey, {
      method: received.method,
      target: received.url,
      body: received.body,
      values: receivedValues(received.headers),
    }),
    caller,
  };
}

describe('the Teams link routes (MindStone-Agent #491)', () => {
  const ROUTES = [
    { method: 'get', path: 'link', gateway: ['GET', '/user/teams/link'] },
    {
      method: 'put',
      path: 'link',
      body: { agentId: 'ua-abc123' },
      gateway: ['PUT', '/user/teams/link'],
    },
    { method: 'put', path: 'link', body: { agentId: null }, gateway: ['PUT', '/user/teams/link'] },
    { method: 'delete', path: 'link', gateway: ['DELETE', '/user/teams/link'] },
    { method: 'post', path: 'link-code', body: {}, gateway: ['POST', '/user/teams/link-code'] },
    // The gateway's reset is an agent data route (#531): it answers only a request-scope signed identity.
    {
      method: 'post',
      path: 'agents/ua-abc123/classification/reset',
      body: {},
      gateway: ['POST', '/user/agents/ua-abc123/classification/reset'],
    },
  ];

  it('each reaches one gateway route as the signed-in person, signed over what the gateway received', async () => {
    for (const caller of ['user', 'admin']) {
      for (const route of ROUTES) {
        seen = [];
        const res = await send(caller, route.method, route.path, route.body);
        expect([route.method, route.path, res.status]).toEqual([route.method, route.path, 200]);
        expect(seen.map((r) => [r.method, r.url])).toEqual([route.gateway]);
        expect(signedFor(seen[0], caller)).toEqual({
          scope: 'request',
          who: [CALLERS[caller].id, CALLERS[caller].role],
          admin: 'admin-token-synthetic',
          verifies: true,
          caller,
        });
        if (route.method === 'put') expect(JSON.parse(seen[0].body.toString())).toEqual(route.body);
        expect(res.headers['cache-control']).toBe('private, no-store');
      }
    }
  });

  it("the reset reaches the gateway's owner route for that agent; an id that isn't a User agent's never does", async () => {
    const res = await send('user', 'post', 'agents/ua-abc123/classification/reset', {});
    expect(res.status).toBe(200);
    expect(seen.map((r) => [r.method, r.url])).toEqual([
      ['POST', '/user/agents/ua-abc123/classification/reset'],
    ]);
    expect(signedFor(seen[0], 'user')).toMatchObject({
      scope: 'request',
      who: [CALLERS.user.id, 'USER'],
      verifies: true,
    });
    seen = [];
    for (const id of ['default', '..', 'UA-ABC', 'ua-x%2F..']) {
      const bad = await send('user', 'post', `agents/${id}/classification/reset`, {});
      expect([id, bad.status]).toEqual([id, 404]);
    }
    expect(seen).toEqual([]);
  });

  it("TL1: every link route waits on the gateway for LINK_ROUTE_TIMEOUT_MS, the wait the ban's revoke queue is sized from", async () => {
    const { LINK_ROUTE_TIMEOUT_MS } = require('~/server/services/MindStone/teamsLinks');
    const timeout = jest.spyOn(AbortSignal, 'timeout');
    try {
      for (const route of ROUTES) {
        timeout.mockClear();
        await send('user', route.method, route.path, route.body);
        expect([route.method, route.path, timeout.mock.calls]).toEqual([
          route.method,
          route.path,
          [[LINK_ROUTE_TIMEOUT_MS]],
        ]);
      }
    } finally {
      timeout.mockRestore();
    }
  });

  it('a choice that is not a User agent id never reaches the gateway', async () => {
    for (const body of [
      {},
      { agentId: '../admin' },
      { agentId: 'default' },
      { agentId: 5 },
      { agentId: 'UA-ABC' },
    ]) {
      const res = await send('user', 'put', 'link', body);
      expect([JSON.stringify(body), res.status, res.body.code]).toEqual([
        JSON.stringify(body),
        422,
        'agent_invalid',
      ]);
    }
    expect(seen).toEqual([]);
  });

  it("a read answered with the gateway's JSON 404 is not available; one without JSON is an error", async () => {
    answer = () => ({ status: 404, body: '{"ok":false,"error":"not found"}' });
    const off = await send('user', 'get', 'link');
    expect([off.status, off.body]).toEqual([200, { ok: true, available: false }]);
    answer = () => ({ status: 404, body: '<html>nope</html>', type: 'text/html' });
    expect((await send('user', 'get', 'link')).status).toBe(502);
    // A write's 404 passes through.
    answer = () => ({ status: 404, body: '{"ok":false,"error":"not linked","code":"not_linked"}' });
    const put = await send('user', 'put', 'link', { agentId: null });
    expect([put.status, put.body.code]).toEqual([404, 'not_linked']);
  });

  it("the gateway's answer passes through, a code included, and nobody signed in gets 401", async () => {
    answer = () => ({
      status: 200,
      body: '{"ok":true,"code":"ABCD-EFGH-IJKL-MNOP","expiresAt":"2026-12-25T10:00:00.000Z"}',
    });
    const res = await send('user', 'post', 'link-code', {});
    expect([res.status, res.body.code, res.headers['cache-control']]).toEqual([
      200,
      'ABCD-EFGH-IJKL-MNOP',
      'private, no-store',
    ]);
    answer = () => ({ status: 429, body: '{"ok":false,"error":"too many","code":"rate_limited"}' });
    expect((await send('user', 'post', 'link-code', {})).status).toBe(429);
    seen = [];
    expect((await send(undefined, 'get', 'link')).status).toBe(401);
    expect(seen).toEqual([]);
  });
});

describe('the revoke (MindStone-Agent #491)', () => {
  // Every row here runs against an older gateway's /health (the default `health`, 0.3.22-beta), so each
  // answer that isn't a 200 is judged by the older gateway's rule (confirmedByOlderGateway).
  const { revokeTeamsLink } = require('~/server/services/MindStone/teamsLinks');
  const TARGET = '6650f1c2a9b3e4d5f6a7b8ff';

  it("an Admin's change is the Admin's own revoke, as that Admin, signed", async () => {
    expect(
      await revokeTeamsLink({ targetId: TARGET, targetRole: 'USER', admin: CALLERS.admin }),
    ).toBe(true);
    expect(seen.map((r) => [r.method, r.url])).toEqual([
      ['DELETE', `/admin/teams/links/${TARGET}`],
    ]);
    expect(signedFor(seen[0], 'admin')).toMatchObject({
      who: [CALLERS.admin.id, 'ADMIN'],
      verifies: true,
      admin: 'admin-token-synthetic',
    });
  });

  it("a role change refreshes the link's role, as the account with its new role, signed", async () => {
    const { refreshTeamsLinkRole } = require('~/server/services/MindStone/teamsLinks');
    expect(await refreshTeamsLinkRole({ targetId: TARGET, role: 'ADMIN' })).toBe(true);
    expect(seen.map((r) => [r.method, r.url])).toEqual([['GET', '/user/teams/link']]);
    expect(signedFor(seen[0], 'refresh')).toMatchObject({ who: [TARGET, 'ADMIN'], verifies: true });
  });

  it("a role refresh is confirmed only by a 200 or the gateway's JSON 404 (MindStone-Agent #786)", async () => {
    const { refreshTeamsLinkRole } = require('~/server/services/MindStone/teamsLinks');
    const cases = [
      [{ status: 200, body: '{"ok":true}' }, true],
      [{ status: 404, body: '{"ok":false,"error":"no link"}' }, true],
      [{ status: 404, body: '<html>Not Found</html>', type: 'text/html' }, false],
      [{ status: 404, body: 'Not Found', type: 'text/plain' }, false],
      [{ status: 500, body: '{"ok":false}' }, false],
      [{ status: 401, body: '{"ok":false,"code":"identity_signature_required"}' }, false],
    ];
    for (const [reply, confirmed] of cases) {
      answer = () => reply;
      expect([
        reply.status,
        reply.type ?? 'json',
        await refreshTeamsLinkRole({ targetId: TARGET, role: 'USER' }),
      ]).toEqual([reply.status, reply.type ?? 'json', confirmed]);
    }
    const saved = process.env.MINDSTONE_GATEWAY_URL;
    process.env.MINDSTONE_GATEWAY_URL = 'http://127.0.0.1:1/v1';
    expect(await refreshTeamsLinkRole({ targetId: TARGET, role: 'USER' })).toBe(false);
    process.env.MINDSTONE_GATEWAY_URL = saved;
  });

  it('a person deleting their own account unlinks as themselves', async () => {
    expect(await revokeTeamsLink({ targetId: TARGET, targetRole: 'USER' })).toBe(true);
    expect(seen.map((r) => [r.method, r.url])).toEqual([['DELETE', '/user/teams/link']]);
    expect(signedFor(seen[0], 'self')).toMatchObject({ who: [TARGET, 'USER'], verifies: true });
  });

  it("is confirmed only by a 200 or the gateway's JSON 404", async () => {
    const cases = [
      [{ status: 404, body: '{"ok":false,"error":"not found"}' }, true],
      [{ status: 404, body: '<html></html>', type: 'text/html' }, false],
      [{ status: 500, body: '{"ok":false}' }, false],
      [{ status: 503, body: '{"ok":false,"code":"teams_links_unavailable"}' }, false],
      [{ status: 401, body: '{"ok":false,"code":"identity_signature_required"}' }, false],
    ];
    for (const [reply, confirmed] of cases) {
      answer = () => reply;
      expect([
        reply.status,
        reply.type ?? 'json',
        await revokeTeamsLink({ targetId: TARGET, admin: CALLERS.admin }),
      ]).toEqual([reply.status, reply.type ?? 'json', confirmed]);
    }
  });

  it('TF5: from an older gateway, a 404 from the admin API itself or one that carries a code confirms nothing; a JSON 404 without one confirms (the revoke, both ways, and the role refresh)', async () => {
    const { refreshTeamsLinkRole } = require('~/server/services/MindStone/teamsLinks');
    const ADMIN_OFF = 'the admin API is not enabled on this gateway';
    const json404 = (body) => ({ status: 404, body: JSON.stringify(body) });
    // [the gateway's answer, confirmed], from a gateway older than the codes (0.3.22-beta's /health).
    const cases = [
      [{ status: 200, body: '{"ok":true,"removed":true}' }, true],
      [{ status: 201, body: '{"ok":true}' }, false],
      [{ status: 202, body: '{"ok":true}' }, false],
      [json404({ ok: false, error: ADMIN_OFF }), false],
      [json404({ ok: false, error: ADMIN_OFF, code: 'admin_off' }), false],
      [json404({ ok: false, error: 'not found' }), true],
      [json404({ ok: false, error: 'unknown admin endpoint' }), true],
      // A 404 with a code comes from a gateway that sends codes; the older rule doesn't take it as confirmed.
      [json404({ ok: false, error: 'not linked', code: 'not_linked' }), false],
      [json404({ ok: false, error: ADMIN_OFF.toUpperCase() }), true],
      [json404({ ok: false, error: `${ADMIN_OFF}.` }), true],
      [json404({ ok: false }), true],
      [json404([]), true],
      [json404(null), true],
      [{ status: 404, body: '{' }, true],
      [{ status: 404, body: '' }, true],
      [{ status: 404, body: '<html></html>', type: 'text/html' }, false],
      [{ status: 404, body: ADMIN_OFF, type: 'text/plain' }, false],
      [
        { status: 401, body: '{"ok":false,"error":"the admin API needs the admin credential"}' },
        false,
      ],
      [{ status: 403, body: '{"ok":false,"error":"the admin API needs the admin role"}' }, false],
      [{ status: 429, body: '{"ok":false,"code":"rate_limited"}' }, false],
      [{ status: 500, body: JSON.stringify({ ok: false, error: ADMIN_OFF }) }, false],
      [{ status: 503, body: '{"ok":false,"code":"teams_links_unavailable"}' }, false],
    ];
    const calls = {
      admin: () => revokeTeamsLink({ targetId: TARGET, admin: CALLERS.admin }),
      self: () => revokeTeamsLink({ targetId: TARGET, targetRole: 'USER' }),
      refresh: () => refreshTeamsLinkRole({ targetId: TARGET, role: 'USER' }),
    };
    const got = [];
    const want = [];
    for (const [reply, confirmed] of cases) {
      answer = () => reply;
      for (const [name, call] of Object.entries(calls)) {
        got.push([name, reply.status, reply.body, await call()]);
        want.push([name, reply.status, reply.body, confirmed]);
      }
    }
    expect(got).toEqual(want);
  });

  it('TF5b: a JSON 404 whose body never arrives whole confirms nothing (the revoke, both ways, and the role refresh)', async () => {
    const { refreshTeamsLinkRole } = require('~/server/services/MindStone/teamsLinks');
    answer = () => ({ status: 404, body: '{"ok":false,"error":"the admin', cut: true });
    seen = [];
    expect([
      await revokeTeamsLink({ targetId: TARGET, admin: CALLERS.admin }),
      await revokeTeamsLink({ targetId: TARGET, targetRole: 'USER' }),
      await refreshTeamsLinkRole({ targetId: TARGET, role: 'USER' }),
    ]).toEqual([false, false, false]);
    // Each call reached the gateway. That the headers came back and only the body failed is what the
    // mutation check's MF5b shows: with an unreadable body counted as confirmed, this row fails.
    expect(seen.map((r) => r.method)).toEqual(['DELETE', 'DELETE', 'GET']);
  });

  it('a gateway that cannot be reached is not confirmed; no gateway configured has nothing to revoke', async () => {
    const saved = process.env.MINDSTONE_GATEWAY_URL;
    process.env.MINDSTONE_GATEWAY_URL = 'http://127.0.0.1:1/v1';
    expect(await revokeTeamsLink({ targetId: TARGET, admin: CALLERS.admin })).toBe(false);
    delete process.env.MINDSTONE_GATEWAY_URL;
    seen = [];
    expect(await revokeTeamsLink({ targetId: TARGET, admin: CALLERS.admin })).toBe(true);
    expect(seen).toEqual([]);
    process.env.MINDSTONE_GATEWAY_URL = saved;
  });
});

describe('which gateway answered (Console #419)', () => {
  const {
    revokeTeamsLink,
    refreshTeamsLinkRole,
    MIN_GATEWAY_WITH_CODES,
  } = require('~/server/services/MindStone/teamsLinks');
  const TARGET = '6650f1c2a9b3e4d5f6a7b8fe';
  const ADMIN_OFF = 'the admin API is not enabled on this gateway';
  const json404 = (body) => ({ status: 404, body: JSON.stringify(body) });
  /** A JSON 404 with no code: an older gateway's "no link", which its rule confirms. */
  const NOT_FOUND = json404({ ok: false, error: 'not found' });
  const calls = {
    admin: () => revokeTeamsLink({ targetId: TARGET, admin: CALLERS.admin }),
    self: () => revokeTeamsLink({ targetId: TARGET, targetRole: 'USER' }),
    refresh: () => refreshTeamsLinkRole({ targetId: TARGET, role: 'USER' }),
  };
  /** Every call (the revoke, both ways, and the role refresh) against this answer: [name, confirmed]. */
  const each = async (reply) => {
    answer = typeof reply === 'function' ? reply : () => reply;
    const got = [];
    for (const [name, call] of Object.entries(calls)) {
      got.push([name, await call()]);
    }
    return got;
  };
  const all = (confirmed) => Object.keys(calls).map((name) => [name, confirmed]);
  /** The gateway's 200 when there is no link (MindStone-Agent #845): removed 0, or linked false. */
  const NO_LINK_200 = (req) =>
    req.method === 'GET'
      ? { status: 200, body: '{"ok":true,"linked":false,"agentId":null}' }
      : { status: 200, body: '{"ok":true,"removed":0}' };

  it('TC1: a 200 confirms without reading /health; from a gateway that sends codes, a 200 with removed: 0 (the revoke, both ways) or linked: false (the role refresh) is done', async () => {
    expect(MIN_GATEWAY_WITH_CODES).toBe('0.3.24-beta');
    for (const served of [CODED_HEALTH, OLDER_HEALTH, { body: 'OK', type: 'text/plain' }]) {
      health = served;
      healthSeen = [];
      expect([served.body, await each(NO_LINK_200), healthSeen.length]).toEqual([
        served.body,
        all(true),
        0,
      ]);
    }
    const once = [
      ['DELETE', `/admin/teams/links/${TARGET}`],
      ['DELETE', '/user/teams/link'],
      ['GET', '/user/teams/link'],
    ];
    expect(seen.map((r) => [r.method, r.url])).toEqual([...once, ...once, ...once]);
  });

  it('TC2: from a gateway that sends codes (0.3.24-beta), nothing but a 200 confirms: a 404 with no code, endpoint_not_found, user_api_disabled, admin_api_disabled, not_found or not_linked is not done (the revoke, both ways, and the role refresh)', async () => {
    health = CODED_HEALTH;
    const cases = [
      NOT_FOUND,
      json404({ ok: false, error: 'not found', code: 'endpoint_not_found' }),
      json404({ ok: false, error: 'not found', code: 'user_api_disabled' }),
      json404({ ok: false, error: ADMIN_OFF, code: 'admin_api_disabled' }),
      json404({ ok: false, error: 'not found', code: 'not_found' }),
      json404({ ok: false, error: 'not linked', code: 'not_linked' }),
      json404({ ok: false }),
      { status: 404, body: '' },
      { status: 404, body: '{' },
      { status: 201, body: '{"ok":true}' },
      { status: 500, body: '{"ok":false}' },
      { status: 503, body: '{"ok":false,"code":"teams_links_unavailable"}' },
    ];
    const got = [];
    const want = [];
    for (const reply of cases) {
      got.push([reply.status, reply.body, await each(reply)]);
      want.push([reply.status, reply.body, all(false)]);
    }
    expect(got).toEqual(want);
    // Each answer was judged by its own /health read.
    expect(healthSeen.length).toBe(cases.length * 3);
  });

  it('TC3: /health is read for each answer that is not a 200, as a plain GET with no credentials and no identity', async () => {
    health = CODED_HEALTH;
    await each(NOT_FOUND);
    expect(healthSeen.map((r) => [r.method, r.url])).toEqual(Array(3).fill(['GET', '/health']));
    expect(
      healthSeen.map((r) =>
        Object.keys(r.headers).filter((name) => /^(authorization|cookie|x-mindstone-)/i.test(name)),
      ),
    ).toEqual([[], [], []]);
    // The link requests carried both credentials and the identity, so the check above can fail.
    expect(
      seen.map((r) =>
        Boolean(
          r.headers.authorization &&
            r.headers['x-mindstone-admin-token'] &&
            r.headers['x-mindstone-user-id'] &&
            r.headers[SIGNATURE],
        ),
      ),
    ).toEqual([true, true, true]);
  });

  it("TC4: a /health that doesn't answer as the gateway (a proxy or another server) confirms nothing, not even the JSON 404 an older gateway's /health would confirm", async () => {
    // From an older gateway this 404 is confirmed, so each answer below that isn't is told apart.
    health = OLDER_HEALTH;
    expect(await each(NOT_FOUND)).toEqual(all(true));
    const proxies = [
      { body: 'OK', type: 'text/plain' },
      { body: '<html><body>ok</body></html>', type: 'text/html' },
      { body: '{"status":"ok"}' },
      { body: JSON.stringify({ ok: true, service: 'nginx', version: '0.3.22-beta' }) },
      {
        body: JSON.stringify({
          ok: true,
          service: 'MindStone-Agent-Gateway',
          version: '0.3.22-beta',
        }),
      },
      { body: JSON.stringify({ ok: true, version: '0.3.22-beta' }) },
      { body: 'null' },
      { body: '[]' },
      { body: '' },
      { status: 404, body: OLDER_HEALTH.body },
      { status: 500, body: OLDER_HEALTH.body },
      { status: 503, body: OLDER_HEALTH.body },
    ];
    const got = [];
    const want = [];
    for (const served of proxies) {
      health = served;
      got.push([served.status ?? 200, served.body, await each(NOT_FOUND)]);
      want.push([served.status ?? 200, served.body, all(false)]);
    }
    expect(got).toEqual(want);
  });

  it("TC5: a /health that doesn't answer within 5 s, or whose connection drops, confirms nothing", async () => {
    const real = AbortSignal.timeout.bind(AbortSignal);
    // The 5 s wait is shortened to 200 ms here; every wait asked for is recorded.
    const timeout = jest
      .spyOn(AbortSignal, 'timeout')
      .mockImplementation((ms) => real(ms === 5_000 ? 200 : ms));
    try {
      health = OLDER_HEALTH;
      expect(await each(NOT_FOUND)).toEqual(all(true));
      // Each call: the link request's own wait, then the /health read's 5 s.
      expect(timeout.mock.calls).toEqual(
        Array(3)
          .fill([[15_000], [5_000]])
          .flat(),
      );
      for (const served of [{ hang: true }, { drop: true }]) {
        health = served;
        expect([JSON.stringify(served), await each(NOT_FOUND)]).toEqual([
          JSON.stringify(served),
          all(false),
        ]);
      }
    } finally {
      timeout.mockRestore();
    }
  });

  it('TC6: a /health that redirects is not followed, so the gateway is not identified and nothing confirms', async () => {
    // Where it points (/health-moved) answers as an older gateway, whose rule would confirm this 404.
    for (const status of [301, 302, 307, 308]) {
      health = { status, location: '/health-moved', body: '' };
      healthSeen = [];
      expect([status, await each(NOT_FOUND)]).toEqual([status, all(false)]);
      expect([status, healthSeen.map((r) => r.url)]).toEqual([
        status,
        ['/health', '/health', '/health'],
      ]);
    }
  });

  it("TC7: an older gateway (0.3.22-beta, 0.3.23-beta, 0.3.24-alpha) keeps the older rule: its JSON 404 confirms, the admin API's own 404 and a 404 that isn't JSON don't", async () => {
    for (const version of ['0.3.22-beta', '0.3.23-beta', '0.3.24-alpha']) {
      health = gatewayHealth(version);
      expect([version, await each(NOT_FOUND)]).toEqual([version, all(true)]);
      expect([version, await each(json404({ ok: false, error: ADMIN_OFF }))]).toEqual([
        version,
        all(false),
      ]);
      const html = { status: 404, body: '<html></html>', type: 'text/html' };
      expect([version, await each(html)]).toEqual([version, all(false)]);
    }
  });

  it('TC8: a version at or above 0.3.24-beta by SemVer precedence sends codes; one below it, or one that is not a plain version, is older', async () => {
    const CODES = [
      '0.3.24-beta',
      '0.3.24',
      '0.3.24-beta.0',
      '0.3.24-beta.1',
      '0.3.24-rc.1',
      '0.3.25-alpha',
      '0.4.0-alpha',
      '0.10.0',
      '1.0.0',
      '10.0.0',
      // Build metadata doesn't change a version's rank.
      '0.3.24-beta+abc123',
      '0.3.25+build.7',
    ];
    const OLDER = [
      '0.3.23',
      '0.3.23-beta',
      '0.3.23-beta+abc123',
      '0.3.24-alpha',
      '0.3.24-alpha.9',
      '0.3.24-Beta',
      '0.3.24-1',
      '0.3.9',
      '0.2.99',
      'garbage',
      'v0.3.24-beta',
      ' 0.3.24-beta',
      '0.3.24-beta ',
      '0.3.24-beta\n',
      '0.3',
      '',
      null,
      324,
      undefined,
    ];
    /** 'codes' when the JSON 404 isn't confirmed, 'older' when it is (the older rule). */
    const judged = async (version) => {
      health = { body: JSON.stringify({ ok: true, service: 'mindstone-agent-gateway', version }) };
      answer = () => NOT_FOUND;
      return (await calls.admin()) ? 'older' : 'codes';
    };
    const got = [];
    const want = [];
    for (const version of CODES) {
      got.push([version, await judged(version)]);
      want.push([version, 'codes']);
    }
    for (const version of OLDER) {
      got.push([version, await judged(version)]);
      want.push([version, 'older']);
    }
    expect(got).toEqual(want);
  });

  it('TC9: a gateway upgraded between two answers is judged by what it is at each: the same JSON 404 is confirmed from 0.3.23-beta, then not from 0.3.24-beta', async () => {
    health = gatewayHealth('0.3.23-beta');
    const before = await each(NOT_FOUND);
    health = CODED_HEALTH;
    const after = await each(NOT_FOUND);
    expect([before, after]).toEqual([all(true), all(false)]);
  });

  it('TC10: a gateway downgraded between two answers is judged by what it is at each: the same JSON 404 is not confirmed from 0.3.24-beta, then confirmed from 0.3.23-beta', async () => {
    health = CODED_HEALTH;
    const before = await each(NOT_FOUND);
    health = gatewayHealth('0.3.23-beta');
    const after = await each(NOT_FOUND);
    expect([before, after]).toEqual([all(false), all(true)]);
  });

  it('TC11: from a gateway judged older (an older version, or one it cannot read), a JSON 404 that carries a code is not confirmed; the same 404 without one is', async () => {
    const coded = [
      json404({ ok: false, error: 'not found', code: 'user_api_disabled' }),
      json404({ ok: false, error: 'unknown admin endpoint', code: 'endpoint_not_found' }),
      json404({ ok: false, error: 'not found', code: 'not_found' }),
    ];
    const got = [];
    const want = [];
    for (const version of ['0.3.23-beta', 'unknown', 'v0.3.24-beta']) {
      health = gatewayHealth(version);
      for (const reply of coded) {
        got.push([version, reply.body, await each(reply)]);
        want.push([version, reply.body, all(false)]);
      }
      got.push([version, 'no code', await each(NOT_FOUND)]);
      want.push([version, 'no code', all(true)]);
    }
    expect(got).toEqual(want);
  });

  it('TC12: a version not in SemVer form (a number with a leading zero, an empty or leading-zero pre-release part) is read as older', async () => {
    const got = [];
    for (const version of [
      '00.3.24-beta',
      '0.03.24-beta',
      '0.3.024-beta',
      '0.3.24-beta..1',
      '0.3.24-beta.01',
      '0.3.24-',
      '0.3.24+',
    ]) {
      health = gatewayHealth(version);
      got.push([version, await each(NOT_FOUND)]);
    }
    expect(got).toEqual(got.map(([version]) => [version, all(true)]));
  });
});
