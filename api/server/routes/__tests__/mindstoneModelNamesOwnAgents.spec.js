/**
 * The caller's own agents in the model menu's names (routes/mindstoneModelNames.js, console #268). With Users'
 * agents on (MindStone-Agent #391), a caller's `/v1/models` lists their own User agents as `mindstone/ua-<id>`,
 * each with its name, and `GET /user/agents` gives each one's purpose. The names route sends those names, and the
 * purposes as descriptions, to the caller who owns them, a User or an Admin, and to no one else: both are read for
 * the request and never kept, and the shared names (the admin status) never hold a `ua-` id.
 *
 * A stub gateway on a real port answers per caller (by the user id header) and records each request as it arrived,
 * so the signature on the `/user/agents` read is checked against exactly what was received.
 *
 *   N1  a User's own agents by name (the regression: ids only were kept)
 *   N2  an Admin who owns User agents gets the configured names and their own
 *   N3  purposes: read only when the caller owns an agent, held to the description rule, own agents only
 *   N4  the shared names cache never holds a caller's agent, one caller after another and together
 *   N5  a `ua-` id in the admin status is not a shared name or description
 *   N6  `/user/agents` fails: the names are still sent, without purposes, and the log has no name or purpose
 *   N7  `/v1/models` fails: a User gets no names, an Admin the configured ones
 *   N8  an own agent with no usable name gets no name (the menu then leaves it out)
 *   N9  no-store, the limiter, and the purposes read's identity: the session's id and real role, signed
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
const mockLimiterCalls = [];
jest.mock('~/server/middleware/limiters/mindstoneUserLimiter', () => ({
  mindStoneUserLimiter: (req, res, next) => {
    mockLimiterCalls.push(req.user?.id);
    next();
  },
}));
jest.mock('~/server/middleware', () => ({
  requireJwtAuth: (req, res, next) =>
    req.user ? next() : res.status(401).json({ message: 'Unauthorized' }),
}));

const { logger } = require('@librechat/data-schemas');
const router = require('../mindstoneModelNames');

const KEY = testIdentityKey();
const SIGNATURE = 'x-mindstone-identity-signature';

const ONE = { id: '6650f1c2a9b3e4d5f6a7d001', role: 'USER' };
const TWO = { id: '6650f1c2a9b3e4d5f6a7d002', role: 'USER' };
const NONE = { id: '6650f1c2a9b3e4d5f6a7d003', role: 'USER' };
const ADMIN = { id: '6650f1c2a9b3e4d5f6a7d004', role: 'ADMIN' };

const STATUS = {
  system: {
    agents: [
      { agentId: 'default', name: 'Juniper', description: 'Answers questions.' },
      { agentId: 'analyst', name: 'Threat Analyst', description: 'Reads alerts.' },
    ],
  },
};

/** Each caller's own agents, as the gateway keeps them: { id, name, purpose }. */
const OWN = {
  [ONE.id]: [
    { id: 'ua-a1research0001', name: 'Research', purpose: 'Finds and cites sources.' },
    { id: 'ua-a1drafts00002', name: 'Drafts', purpose: 'Writes first drafts.' },
    { id: 'ua-a1review00003', name: 'Review', purpose: '' },
  ],
  [TWO.id]: [{ id: 'ua-c3ledger00001', name: 'Ledger', purpose: 'Keeps the accounts.' }],
  [NONE.id]: [],
  [ADMIN.id]: [{ id: 'ua-b2triage00001', name: 'Triage', purpose: 'Sorts the queue.' }],
};
const ONE_NAMES = {
  'mindstone/ua-a1research0001': 'Research',
  'mindstone/ua-a1drafts00002': 'Drafts',
  'mindstone/ua-a1review00003': 'Review',
};
const ONE_PURPOSES = {
  'mindstone/ua-a1research0001': 'Finds and cites sources.',
  'mindstone/ua-a1drafts00002': 'Writes first drafts.',
};
const SHARED_NAMES = { 'mindstone/default': 'Juniper', 'mindstone/analyst': 'Threat Analyst' };
const SHARED_DESCRIPTIONS = {
  'mindstone/default': 'Answers questions.',
  'mindstone/analyst': 'Reads alerts.',
};
/** Every name and purpose of every caller's own agents, for "never in another's answer" checks. */
const EVERY_OWN_TEXT = Object.values(OWN)
  .flat()
  .flatMap((agent) => [agent.id, agent.name, agent.purpose].filter(Boolean));

let gateway;
let seen;
/** The stub's answers, replaceable per test: each takes the request and returns { status, body } or undefined. */
let routes;

function defaultRoutes() {
  return {
    status: () => ({ body: STATUS }),
    models: (req) => {
      const own = OWN[req.headers['x-mindstone-user-id']] ?? [];
      return {
        body: {
          object: 'list',
          data: [
            { id: 'mindstone/default', object: 'model' },
            { id: 'mindstone/analyst', object: 'model' },
            { id: 'stub/chat', object: 'model' },
            ...own.map((agent) => ({
              id: `mindstone/${agent.id}`,
              object: 'model',
              name: agent.name,
            })),
          ],
        },
      };
    },
    userAgents: (req) => {
      const own = OWN[req.headers['x-mindstone-user-id']] ?? [];
      return {
        body: {
          ok: true,
          agents: own.map((agent) => ({
            id: agent.id,
            kind: 'owned',
            owner: 'you',
            name: agent.name,
            purpose: agent.purpose,
            model: 'stub/chat',
            rankedRecall: true,
            etag: '"0123456789abcdef0123456789abcdef"',
          })),
          removing: [],
        },
      };
    },
  };
}

beforeAll(async () => {
  gateway = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (chunk) => chunks.push(chunk));
    req.on('end', async () => {
      seen.push({
        method: req.method,
        url: req.url,
        body: Buffer.concat(chunks),
        headers: req.headers,
      });
      const path = req.url.split('?')[0];
      const byPath = {
        '/admin/status': routes.status,
        '/v1/models': routes.models,
        '/user/agents': routes.userAgents,
      };
      const route =
        byPath[path] ?? (() => ({ status: 404, body: { ok: false, error: 'not found' } }));
      const answer = await route(req);
      if (!answer) {
        // Never answered: the request times out.
        return;
      }
      res.writeHead(answer.status ?? 200, { 'content-type': answer.type ?? 'application/json' });
      res.end(typeof answer.body === 'string' ? answer.body : JSON.stringify(answer.body));
    });
  });
  await new Promise((resolve) => gateway.listen(0, '127.0.0.1', resolve));
});

afterAll(async () => {
  gateway.closeAllConnections?.();
  await new Promise((resolve) => gateway.close(resolve));
});

const env = { ...process.env };
beforeEach(() => {
  router.resetCache();
  seen = [];
  routes = defaultRoutes();
  mockLimiterCalls.length = 0;
  logger.warn.mockClear();
  process.env.MINDSTONE_GATEWAY_URL = `http://127.0.0.1:${gateway.address().port}/v1`;
  process.env.MINDSTONE_GATEWAY_TOKEN = 'service-token-synthetic';
  process.env.MINDSTONE_ADMIN_TOKEN = 'admin-token-synthetic';
  process.env.MINDSTONE_IDENTITY_SIGNING_KEY = KEY.privateKey;
});
afterEach(() => {
  process.env = { ...env };
});

function app(user) {
  const a = express();
  a.use((req, _res, next) => {
    req.user = user ? { ...user } : undefined;
    next();
  });
  a.use('/api/mindstone-model-names', router);
  return a;
}
const get = (user) => request(app(user)).get('/api/mindstone-model-names');
const callsTo = (path) => seen.filter((r) => r.url.split('?')[0] === path);

describe("a caller's own agents in the model menu's names (#268)", () => {
  it("N1 a User's own agents are named, beside the configured agents in their list", async () => {
    const res = await get(ONE);
    expect(res.status).toBe(200);
    expect(res.body.names).toEqual({ ...SHARED_NAMES, ...ONE_NAMES });
    expect(res.body.descriptions).toEqual({ ...SHARED_DESCRIPTIONS, ...ONE_PURPOSES });
    // Each own agent's name, never its id, is what the menu shows.
    for (const [model, name] of Object.entries(ONE_NAMES)) {
      expect(res.body.names[model]).toBe(name);
      expect(name).not.toMatch(/ua-/);
    }
  });

  it('N2 an Admin who owns User agents gets every configured agent and their own, by name and purpose', async () => {
    const res = await get(ADMIN);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      names: { ...SHARED_NAMES, 'mindstone/ua-b2triage00001': 'Triage' },
      descriptions: { ...SHARED_DESCRIPTIONS, 'mindstone/ua-b2triage00001': 'Sorts the queue.' },
    });
    const [models] = callsTo('/v1/models');
    expect(models.headers['x-mindstone-user-id']).toBe(ADMIN.id);
    expect(models.headers['x-mindstone-user-role']).toBe('ADMIN');
    const [own] = callsTo('/user/agents');
    expect(own.headers['x-mindstone-user-id']).toBe(ADMIN.id);
    expect(own.headers['x-mindstone-user-role']).toBe('ADMIN');
  });

  describe('N3 purposes', () => {
    it('are read only when the caller owns an agent', async () => {
      const res = await get(NONE);
      expect(res.body.names).toEqual(SHARED_NAMES);
      expect(callsTo('/v1/models')).toHaveLength(1);
      expect(callsTo('/user/agents')).toHaveLength(0);
    });

    it('are held to the description rule, and one that fails is left out whole', async () => {
      const bad = {
        bidi: 'Reads ‮slrevo',
        zeroWidth: 'Hid​den',
        lineBreak: 'Two\nlines',
        long: 'x'.repeat(161),
        notText: 42,
        marks: `a${'́'.repeat(5)}`,
      };
      const good = { trimmed: '  Plans the week.  ', emoji: `${'🙂'.repeat(160)}` };
      const agents = [...Object.entries(bad), ...Object.entries(good)].map(
        ([label, purpose], i) => ({
          id: `ua-p${String(i).padStart(4, '0')}${label.toLowerCase().slice(0, 6)}`,
          name: label,
          purpose,
        }),
      );
      routes.models = () => ({
        body: { data: agents.map((a) => ({ id: `mindstone/${a.id}`, name: a.name })) },
      });
      routes.userAgents = () => ({ body: { ok: true, agents, removing: [] } });
      const res = await get(ONE);
      const byName = Object.fromEntries(
        agents.map((a) => [a.name, res.body.descriptions[`mindstone/${a.id}`]]),
      );
      expect(byName).toEqual({
        bidi: undefined,
        zeroWidth: undefined,
        lineBreak: undefined,
        long: undefined,
        notText: undefined,
        marks: undefined,
        trimmed: 'Plans the week.',
        emoji: '🙂'.repeat(160),
      });
      // The names are sent all the same.
      expect(Object.keys(res.body.names)).toHaveLength(agents.length);
    });

    it("are taken only for the agents the caller's own list names", async () => {
      routes.userAgents = (req) => {
        const answer = defaultRoutes().userAgents(req);
        answer.body.agents.push(
          // Not in the list: a removal still finishing is listed under `removing`, never in /v1/models.
          { id: 'ua-zzremoving001', name: 'Going', purpose: 'Being removed.' },
          // Not a User agent id at all.
          { id: 'default', name: 'Juniper', purpose: 'Planted over the configured one.' },
          { id: 42, purpose: 'No id.' },
        );
        return answer;
      };
      const res = await get(ONE);
      expect(res.body.descriptions).toEqual({ ...SHARED_DESCRIPTIONS, ...ONE_PURPOSES });
    });
  });

  it("N4 the shared names cache never holds a caller's own agent, one caller after another and together", async () => {
    const want = {
      [ONE.id]: {
        names: { ...SHARED_NAMES, ...ONE_NAMES },
        descriptions: { ...SHARED_DESCRIPTIONS, ...ONE_PURPOSES },
      },
      [TWO.id]: {
        names: { ...SHARED_NAMES, 'mindstone/ua-c3ledger00001': 'Ledger' },
        descriptions: {
          ...SHARED_DESCRIPTIONS,
          'mindstone/ua-c3ledger00001': 'Keeps the accounts.',
        },
      },
      [NONE.id]: { names: SHARED_NAMES, descriptions: SHARED_DESCRIPTIONS },
      [ADMIN.id]: {
        names: { ...SHARED_NAMES, 'mindstone/ua-b2triage00001': 'Triage' },
        descriptions: { ...SHARED_DESCRIPTIONS, 'mindstone/ua-b2triage00001': 'Sorts the queue.' },
      },
    };
    const pick = (body) => ({ names: body.names, descriptions: body.descriptions });
    for (const user of [ONE, TWO, ADMIN, NONE, ONE, ADMIN, TWO, NONE]) {
      const { body } = await get(user);
      expect([user.id, pick(body)]).toEqual([user.id, want[user.id]]);
    }
    const order = [NONE, TWO, ADMIN, ONE, NONE, ADMIN, TWO, ONE];
    const together = await Promise.all(order.map((user) => get(user)));
    expect(together.map((r) => pick(r.body))).toEqual(order.map((user) => want[user.id]));
    // One status read served all of them: the shared names were in the cache the whole time.
    expect(callsTo('/admin/status')).toHaveLength(1);
    const kept = router.cachedNamesForTest();
    expect(kept).toEqual({ names: SHARED_NAMES, descriptions: SHARED_DESCRIPTIONS });
    const keptText = JSON.stringify(kept);
    for (const text of EVERY_OWN_TEXT) {
      expect([text, keptText.includes(text)]).toEqual([text, false]);
    }
  });

  it('N5 a ua- id in the admin status is never a shared name or description', async () => {
    const planted = {
      system: {
        agents: [
          ...STATUS.system.agents,
          { agentId: 'ua-x1planted0001', name: 'Planted', description: 'From the status.' },
          // The gateway reserves the prefix in any case: an upper-case one is skipped the same way.
          {
            agentId: 'UA-x1planted0002',
            name: 'Planted upper',
            description: 'From the status. Upper.',
          },
        ],
      },
    };
    expect(router.namesFromStatus(planted)).toEqual(SHARED_NAMES);
    expect(router.descriptionsFromStatus(planted)).toEqual(SHARED_DESCRIPTIONS);
    routes.status = () => ({ body: planted });
    // The User's list names the same id with no name: still no name for it.
    routes.models = (req) => {
      const answer = defaultRoutes().models(req);
      answer.body.data.push({ id: 'mindstone/ua-x1planted0001', object: 'model' });
      return answer;
    };
    for (const user of [ADMIN, ONE, NONE]) {
      const { body } = await get(user);
      expect([user.id, JSON.stringify(body).includes('Planted')]).toEqual([user.id, false]);
      expect([user.id, JSON.stringify(body).includes('From the status.')]).toEqual([
        user.id,
        false,
      ]);
    }
    expect(JSON.stringify(router.cachedNamesForTest())).not.toMatch(/ua-|Planted/);
  });

  describe('N6 the purposes read fails', () => {
    const failures = {
      status502: () => ({ status: 502, body: { ok: false, error: 'bad gateway' } }),
      signingRefused: () => ({
        status: 401,
        body: {
          ok: false,
          error: "The request's identity signature isn't valid.",
          code: 'identity_signature_invalid',
        },
      }),
      notJson: () => ({ status: 200, body: '<html>', type: 'text/html' }),
      noList: () => ({ status: 200, body: { ok: true } }),
    };
    for (const [label, answer] of Object.entries(failures)) {
      it(`${label}: the names are still sent, with no purposes, and the log has no name or purpose`, async () => {
        routes.userAgents = answer;
        const res = await get(ONE);
        expect(res.status).toBe(200);
        expect(res.body.names).toEqual({ ...SHARED_NAMES, ...ONE_NAMES });
        expect(res.body.descriptions).toEqual(SHARED_DESCRIPTIONS);
        const logged = JSON.stringify(logger.warn.mock.calls);
        for (const text of EVERY_OWN_TEXT) {
          expect([text, logged.includes(text)]).toEqual([text, false]);
        }
      });
    }

    it('timeout: the names are sent after the 5 s wait, with no purposes', async () => {
      routes.userAgents = () => undefined;
      const started = Date.now();
      const res = await get(ONE);
      expect(Date.now() - started).toBeLessThan(9_000);
      expect(res.body.names).toEqual({ ...SHARED_NAMES, ...ONE_NAMES });
      expect(res.body.descriptions).toEqual(SHARED_DESCRIPTIONS);
      expect(JSON.stringify(logger.warn.mock.calls)).toContain('timeout');
    }, 15_000);
  });

  it("N7 the caller's list fails: a User gets no names, an Admin the configured agents' only", async () => {
    routes.models = () => ({ status: 503, body: {} });
    expect((await get(ONE)).body).toEqual({ names: {}, descriptions: {} });
    expect((await get(ADMIN)).body).toEqual({
      names: SHARED_NAMES,
      descriptions: SHARED_DESCRIPTIONS,
    });
    expect(callsTo('/user/agents')).toHaveLength(0);
  });

  it('N8 an own agent with no usable name gets no name, and its purpose is not asked for', async () => {
    routes.models = () => ({
      body: {
        data: [
          { id: 'mindstone/default' },
          { id: 'mindstone/ua-noname00000001' },
          { id: 'mindstone/ua-notext00000002', name: 7 },
          { id: 'mindstone/ua-hidden00000003', name: '​‮\u0007' },
          { id: 'mindstone/ua-spaces00000004', name: '   ' },
          { id: 'mindstone/ua-long000000005', name: `  ${'L'.repeat(100)}` },
          { id: 'mindstone/ua-clean000000006', name: 'Clean​ Name‮' },
          // Not a User agent model: a name on it is never taken.
          { id: 'mindstone/analyst', name: 'Renamed by the list' },
          { id: 'mindstone/UA-upper0000007', name: 'Upper' },
        ],
      },
    });
    const res = await get(ONE);
    expect(res.body.names).toEqual({
      'mindstone/default': 'Juniper',
      'mindstone/analyst': 'Threat Analyst',
      'mindstone/ua-long000000005': 'L'.repeat(80),
      'mindstone/ua-clean000000006': 'Clean Name',
    });
    // Two agents named: the purposes are read once, and only those two may get one.
    expect(callsTo('/user/agents')).toHaveLength(1);
  });

  it("N9 no-store, the per-user limiter, and the purposes read is the caller's own, signed", async () => {
    const res = await request(app(ONE))
      .get('/api/mindstone-model-names')
      // A browser can't choose who the read is for.
      .set('x-mindstone-user-id', ADMIN.id)
      .set('x-mindstone-user-role', 'admin');
    expect(res.headers['cache-control']).toBe('private, no-store');
    expect(mockLimiterCalls).toEqual([ONE.id]);
    expect(res.body.names).toEqual({ ...SHARED_NAMES, ...ONE_NAMES });
    const [own] = callsTo('/user/agents');
    expect(own.method).toBe('GET');
    expect(own.headers['x-mindstone-user-id']).toBe(ONE.id);
    expect(own.headers['x-mindstone-user-role']).toBe('USER');
    expect(own.headers.authorization).toBe('Bearer service-token-synthetic');
    expect(own.headers['x-mindstone-admin-token']).toBe('admin-token-synthetic');
    const header = own.headers[SIGNATURE];
    expect(parseSignature(header)).toMatchObject({ scope: 'request', model: null });
    expect(
      verifiesFor(header, KEY.publicKey, {
        method: own.method,
        target: own.url,
        body: own.body,
        values: receivedValues(own.headers),
      }),
    ).toBe(true);
    // The caller's own list is signed too, as before.
    const [models] = callsTo('/v1/models');
    expect(models.headers['x-mindstone-user-id']).toBe(ONE.id);
    expect(parseSignature(models.headers[SIGNATURE])).toMatchObject({ scope: 'request' });
  });
});
