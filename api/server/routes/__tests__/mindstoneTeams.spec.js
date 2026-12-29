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
 *   account, and is confirmed only by a 200 or the gateway's JSON 404.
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

let gateway;
let consoleServer;
let seen;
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
      'BAN_VIOLATIONS',
    ].map((name) => [name, process.env[name]]),
  );
  // The wire, with bans off (no ban store here); bans on these routes: mindstoneTeams.accountBan.spec.js.
  process.env.BAN_VIOLATIONS = 'false';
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

  it('TF5: a gateway without its admin API enabled confirms nothing; every other answer means what it did (the revoke, both ways, and the role refresh)', async () => {
    const { refreshTeamsLinkRole } = require('~/server/services/MindStone/teamsLinks');
    const ADMIN_OFF = 'the admin API is not enabled on this gateway';
    const json404 = (body) => ({ status: 404, body: JSON.stringify(body) });
    // [the gateway's answer, confirmed now]; only the admin API's own 404 changed (it was confirmed before).
    const cases = [
      [{ status: 200, body: '{"ok":true,"removed":true}' }, true],
      [{ status: 201, body: '{"ok":true}' }, false],
      [{ status: 202, body: '{"ok":true}' }, false],
      [json404({ ok: false, error: ADMIN_OFF }), false],
      [json404({ ok: false, error: ADMIN_OFF, code: 'admin_off' }), false],
      [json404({ ok: false, error: 'not found' }), true],
      [json404({ ok: false, error: 'unknown admin endpoint' }), true],
      [json404({ ok: false, error: 'not linked', code: 'not_linked' }), true],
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
