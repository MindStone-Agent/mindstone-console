/**
 * Display names for MindStone's models (routes/mindstoneModelNames.js, #53):
 * any signed-in user gets { "mindstone/<agentId>": name }, the description
 * of each agent that has one, and nothing else from the gateway status; without a session, 401; a gateway failure gives
 * no names, not an error. An Admin gets every agent's; anyone else only those of the agents in their own model list,
 * the gateway's /v1/models asked with their id and role (#204).
 */
const express = require('express');
const request = require('supertest');

jest.mock('@librechat/data-schemas', () => ({
  logger: { error: jest.fn(), warn: jest.fn(), info: jest.fn(), debug: jest.fn() },
}));
// The per-user limit (MindStone-Agent #394) has its own spec (mindstoneSigning.spec.js); here it would
// count this file's many requests as one user's.
jest.mock('~/server/middleware/limiters/mindstoneUserLimiter', () => ({
  mindStoneUserLimiter: (req, res, next) => next(),
}));
jest.mock('~/server/middleware', () => ({
  requireJwtAuth: (req, res, next) =>
    req.user ? next() : res.status(401).json({ message: 'Unauthorized' }),
}));

const router = require('../mindstoneModelNames');

/** Every agent id a status lists, as model ids: the list a gateway without `routing.nonOwnerAgents` gives anyone. */
const everyAgent = (status) =>
  (status?.system?.agents ?? [])
    .filter((agent) => typeof agent?.agentId === 'string')
    .map((agent) => `mindstone/${agent.agentId}`);

/**
 * A gateway: `status` from /admin/status, and from /v1/models the ids `listFor(headers)` gives for the
 * request's headers (by default every agent in `status`).
 */
function gateway(status, listFor = () => everyAgent(status)) {
  return jest.fn(async (url, init) => {
    if (url.endsWith('/admin/status')) return { ok: true, json: async () => status };
    if (url.endsWith('/v1/models')) {
      const ids = listFor(init.headers);
      return {
        ok: true,
        json: async () => ({ object: 'list', data: ids.map((id) => ({ id, object: 'model' })) }),
      };
    }
    return { ok: false, status: 404, json: async () => ({}) };
  });
}

/** Who answers a User's replies (#250): their own agents as themselves, any other model as default. */
const answeredBy = (...listed) => ({ otherwise: 'mindstone/default', listed });

/** The calls a fetch mock had to one gateway path. */
const callsTo = (fetchMock, path) => fetchMock.mock.calls.filter(([url]) => url.endsWith(path));

function app(user) {
  const a = express();
  a.use((req, res, next) => {
    req.user = user;
    next();
  });
  a.use('/api/mindstone-model-names', router);
  return a;
}

const STATUS = {
  onboarded: true,
  steps: {},
  config: { path: '/secret/path/mindstone.json' },
  system: {
    agents: [
      { agentId: 'default', name: 'Juniper', identityExists: true, error: 'x' },
      { agentId: 'analyst', name: '  Threat Analyst  ' },
      { agentId: 'noname' },
      { agentId: '../evil', name: 'Evil' },
      { agentId: 'long', name: 'x'.repeat(200) },
    ],
  },
};

describe('MindStone model names (#53)', () => {
  const env = { ...process.env };
  beforeEach(() => {
    router.resetCache();
    process.env.MINDSTONE_GATEWAY_URL = 'http://gateway:18789/v1';
    process.env.MINDSTONE_GATEWAY_TOKEN = 'service-token';
    process.env.MINDSTONE_ADMIN_TOKEN = 'admin-token';
    global.fetch = gateway(STATUS);
  });
  afterEach(() => {
    process.env = { ...env };
  });

  it('gives a signed-in user (not only admins) the agent names, and nothing else', async () => {
    const res = await request(app({ id: 'u1', role: 'USER' })).get('/api/mindstone-model-names');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      names: {
        'mindstone/default': 'Juniper',
        'mindstone/analyst': 'Threat Analyst',
        'mindstone/noname': 'MindStone (noname)',
        'mindstone/long': 'x'.repeat(80),
      },
      descriptions: {},
      // The malformed id the list also carries is not repeated back.
      answeredBy: answeredBy(
        'mindstone/default',
        'mindstone/analyst',
        'mindstone/noname',
        'mindstone/long',
      ),
    });
    const [url, init] = global.fetch.mock.calls[0];
    expect(url).toBe('http://gateway:18789/admin/status');
    expect(init.headers['x-mindstone-admin-token']).toBe('admin-token');
    expect(JSON.stringify(res.body)).not.toContain('secret');
  });

  it('refuses a request without a session', async () => {
    const res = await request(app(undefined)).get('/api/mindstone-model-names');
    expect(res.status).toBe(401);
    expect(global.fetch).not.toHaveBeenCalled();
  });

  it('gives no names, not an error, when the gateway fails or is not configured', async () => {
    global.fetch = jest.fn(async () => ({ ok: false, status: 502, json: async () => ({}) }));
    let res = await request(app({ id: 'u1' })).get('/api/mindstone-model-names');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ names: {}, descriptions: {} });

    router.resetCache();
    delete process.env.MINDSTONE_ADMIN_TOKEN;
    res = await request(app({ id: 'u1' })).get('/api/mindstone-model-names');
    expect(res.body).toEqual({ names: {}, descriptions: {} });
  });

  it('asks the gateway once for requests that arrive together, and remembers a failure', async () => {
    let finish;
    const answer = gateway(STATUS);
    global.fetch = jest.fn((url, init) =>
      url.endsWith('/admin/status')
        ? new Promise((resolve) => {
            finish = () => resolve(answer(url, init));
          })
        : answer(url, init),
    );
    const both = Promise.all([
      request(app({ id: 'u1' })).get('/api/mindstone-model-names'),
      request(app({ id: 'u2' })).get('/api/mindstone-model-names'),
    ]);
    await new Promise((r) => setTimeout(r, 50));
    finish();
    const [a, b] = await both;
    expect(callsTo(global.fetch, '/admin/status')).toHaveLength(1);
    expect(a.body).toEqual(b.body);

    router.resetCache();
    global.fetch = jest.fn(async () => {
      throw new Error('connection refused');
    });
    await request(app({ id: 'u1' })).get('/api/mindstone-model-names');
    await request(app({ id: 'u1' })).get('/api/mindstone-model-names');
    // The failed status read is remembered. The user's own list is read on each request (console #268).
    expect(callsTo(global.fetch, '/admin/status')).toHaveLength(1);
    expect(callsTo(global.fetch, '/v1/models')).toHaveLength(2);
  });

  it("shows MindStone, not setup's placeholder title, for an agent without a name of its own", async () => {
    global.fetch = gateway({
      system: {
        agents: [
          { agentId: 'default', name: 'MindStone Agent Identity Pending' },
          { agentId: 'helper', name: 'mindstone agent identity pending' },
        ],
      },
    });
    const res = await request(app({ id: 'u1' })).get('/api/mindstone-model-names');
    expect(res.body).toEqual({
      names: { 'mindstone/default': 'MindStone', 'mindstone/helper': 'MindStone (helper)' },
      descriptions: {},
      answeredBy: answeredBy('mindstone/default', 'mindstone/helper'),
    });
  });

  it('strips hidden characters from names', async () => {
    global.fetch = gateway({
      system: { agents: [{ agentId: 'default', name: 'Jun\u202Eiper\u200B' }] },
    });
    const res = await request(app({ id: 'u1' })).get('/api/mindstone-model-names');
    expect(res.body).toEqual({
      names: { 'mindstone/default': 'Juniper' },
      descriptions: {},
      answeredBy: answeredBy('mindstone/default'),
    });
  });

  it('takes the fresh-install title as a placeholder too, and keeps a name that only contains it', async () => {
    const agents = [
      { agentId: 'default', name: 'MindStone Agent' },
      { agentId: 'old', name: 'MindStone Agent Identity Pending' },
      { agentId: 'lower', name: '  mindstone agent  ' },
      { agentId: 'smith', name: 'MindStone Agent Smith' },
      { agentId: 'mine', name: 'My MindStone Agent' },
    ];
    expect(router.namesFromStatus({ system: { agents } })).toEqual({
      'mindstone/default': 'MindStone',
      'mindstone/old': 'MindStone (old)',
      'mindstone/lower': 'MindStone (lower)',
      'mindstone/smith': 'MindStone Agent Smith',
      'mindstone/mine': 'My MindStone Agent',
    });
  });

  // The heading MindStone-Agent's installer writes into a fresh agent's IDENTITY.md
  // (scripts/init-runtime.sh: "# Default MindStone Agent"); /admin/status sends it as the name.
  it("takes the installer's heading, Default MindStone Agent, as a placeholder", async () => {
    global.fetch = gateway({
      system: {
        agents: [
          { agentId: 'default', name: 'Default MindStone Agent' },
          { agentId: 'helper', name: 'default mindstone agent' },
          { agentId: 'kept', name: 'Default MindStone Agent Smith' },
          { agentId: 'mine', name: 'My Default MindStone Agent' },
        ],
      },
    });
    const res = await request(app({ id: 'u1' })).get('/api/mindstone-model-names');
    expect(res.body).toEqual({
      names: {
        'mindstone/default': 'MindStone',
        'mindstone/helper': 'MindStone (helper)',
        'mindstone/kept': 'Default MindStone Agent Smith',
        'mindstone/mine': 'My Default MindStone Agent',
      },
      descriptions: {},
      answeredBy: answeredBy(
        'mindstone/default',
        'mindstone/helper',
        'mindstone/kept',
        'mindstone/mine',
      ),
    });
  });

  it('tells two agents with one name apart by their ids, and leaves a unique name alone', async () => {
    global.fetch = gateway({
      system: {
        agents: [
          { agentId: 'default', name: 'Analyst' },
          { agentId: 'second', name: 'Analyst' },
          { agentId: 'third', name: 'Writer' },
        ],
      },
    });
    const res = await request(app({ id: 'u1' })).get('/api/mindstone-model-names');
    expect(res.body).toEqual({
      names: {
        'mindstone/default': 'Analyst (default)',
        'mindstone/second': 'Analyst (second)',
        'mindstone/third': 'Writer',
      },
      descriptions: {},
      answeredBy: answeredBy('mindstone/default', 'mindstone/second', 'mindstone/third'),
    });
  });

  it('still tells agents apart when an added id meets another name, for odd names, and for a long id', async () => {
    const longId = 'x'.repeat(90);
    global.fetch = gateway({
      system: {
        agents: [
          { agentId: 'b', name: 'A' },
          { agentId: 'c', name: 'A' },
          { agentId: 'd', name: 'A (b)' },
          { agentId: 'e', name: 'constructor' },
          { agentId: 'f', name: 'constructor' },
          { agentId: longId, name: 'Long' },
          { agentId: 'g', name: 'Long' },
        ],
      },
    });
    const { names } = (await request(app({ id: 'u1' })).get('/api/mindstone-model-names')).body;
    const shown = Object.values(names);
    expect(new Set(shown).size).toBe(shown.length);
    expect(names['mindstone/e']).toBe('constructor (e)');
    expect(names['mindstone/c']).toBe('A (c)');
    for (const name of shown) {
      expect(name.length).toBeLessThanOrEqual(80);
      expect(name.trim().length).toBeGreaterThan(0);
    }
    expect(names['mindstone/g']).toBe('Long (g)');
  });

  it('asks the gateway at most once in ten seconds, and again after that, so a rename shows soon (#56)', async () => {
    const now = jest.spyOn(Date, 'now');
    try {
      now.mockReturnValue(1_000_000);
      await request(app({ id: 'u1' })).get('/api/mindstone-model-names');
      now.mockReturnValue(1_009_000);
      await request(app({ id: 'u2' })).get('/api/mindstone-model-names');
      expect(callsTo(global.fetch, '/admin/status')).toHaveLength(1);
      now.mockReturnValue(1_011_000);
      await request(app({ id: 'u3' })).get('/api/mindstone-model-names');
      expect(callsTo(global.fetch, '/admin/status')).toHaveLength(2);
    } finally {
      now.mockRestore();
    }
  });

  describe('agent descriptions', () => {
    const withAgents = (agents) => {
      global.fetch = gateway({ config: { path: '/secret/path' }, system: { agents } });
    };
    const read = async () =>
      (await request(app({ id: 'u1', role: 'USER' })).get('/api/mindstone-model-names')).body;

    it('gives the description of each agent that has one, beside the names, and nothing else', async () => {
      withAgents([
        { agentId: 'default', name: 'Juniper', description: 'Answers questions about the plant.' },
        { agentId: 'analyst', name: 'Threat Analyst', identityPath: '/secret/IDENTITY.md' },
      ]);
      const body = await read();
      expect(body).toEqual({
        names: { 'mindstone/default': 'Juniper', 'mindstone/analyst': 'Threat Analyst' },
        descriptions: { 'mindstone/default': 'Answers questions about the plant.' },
        answeredBy: answeredBy('mindstone/default', 'mindstone/analyst'),
      });
      expect(Object.keys(body).sort()).toEqual(['answeredBy', 'descriptions', 'names']);
      expect(JSON.stringify(body)).not.toContain('secret');
    });

    it('leaves out a description that is not text, or is empty', async () => {
      withAgents([
        { agentId: 'a', name: 'A', description: 42 },
        { agentId: 'b', name: 'B', description: { text: 'nested' } },
        { agentId: 'c', name: 'C', description: ['listed'] },
        { agentId: 'd', name: 'D', description: null },
        { agentId: 'e', name: 'E', description: '   ' },
        { agentId: 'f', name: 'F', description: '\u200B\u202E' },
        { agentId: 'g', name: 'G', description: true },
      ]);
      const body = await read();
      expect(body.descriptions).toEqual({});
      expect(Object.keys(body.names)).toHaveLength(7);
    });

    it('drops a description that is not one line of plain text of up to 160 characters, and never shows part of it', async () => {
      const mark = '́';
      withAgents([
        { agentId: 'lines', name: 'A', description: 'Writes reports\ndaily' },
        { agentId: 'ending', name: 'A', description: 'Writes reports daily\n' },
        { agentId: 'tab', name: 'A', description: 'Writes\treports' },
        { agentId: 'bidi', name: 'A', description: 'Writes ‮reports' },
        { agentId: 'tag', name: 'A', description: 'Writes\u{E0041} reports' },
        { agentId: 'hyphen', name: 'A', description: 'Writes re­ports' },
        { agentId: 'joiner', name: 'A', description: '\u{1F468}‍\u{1F469}' },
        { agentId: 'fillers', name: 'A', description: 'ㅤᅟᅠﾠ⠀͏' },
        { agentId: 'filler', name: 'A', description: 'Writesㅤreports' },
        { agentId: 'marks', name: 'A', description: `Writes e${mark.repeat(5)}` },
        { agentId: 'surrogate', name: 'A', description: 'Writes \uD83D reports' },
        { agentId: 'separator', name: 'A', description: 'Writes reports' },
        { agentId: 'long', name: 'A', description: 'y'.repeat(161) },
        { agentId: 'longer', name: 'A', description: 'y'.repeat(500) },
        { agentId: 'long-emoji', name: 'A', description: `${'x'.repeat(160)}\u{1F600}` },
      ]);
      const body = await read();
      expect(body.descriptions).toEqual({});
      // The agents are still listed: only their descriptions are left out.
      expect(Object.keys(body.names)).toHaveLength(15);
    });

    it('gives a description that passes as it is, trimmed, in any script', async () => {
      const mark = '́';
      const shown = {
        full: 'y'.repeat(160),
        emoji: `${'x'.repeat(159)}\u{1F600}`,
        emojis: '\u{1F600}'.repeat(160),
        latin: 'Résumés et déjà vu, composed or not: é',
        marks: `e${mark.repeat(4)}`,
        japanese: '工場の質問に答えます',
        arabic: 'يجيب عن الأسئلة',
        // Text is passed as it is: the menu shows it as text.
        markup: '<b>bold</b> & "quoted"',
      };
      withAgents([
        ...Object.entries(shown).map(([agentId, description]) => ({
          agentId,
          name: agentId,
          description,
        })),
        // The limit is on the trimmed text.
        { agentId: 'padded', name: 'padded', description: `  ${'z'.repeat(160)}  ` },
      ]);
      const { descriptions } = await read();
      expect(descriptions).toEqual({
        ...Object.fromEntries(Object.entries(shown).map(([id, text]) => [`mindstone/${id}`, text])),
        'mindstone/padded': 'z'.repeat(160),
      });
      expect([...descriptions['mindstone/emoji']]).toHaveLength(160);
    });

    it('gives no description for an agent skipped for a malformed id', async () => {
      withAgents([
        { agentId: '../evil', name: 'Evil', description: 'Should not show' },
        { agentId: 7, name: 'Seven', description: 'Nor this' },
        { name: 'No id', description: 'Nor this one' },
        null,
        { agentId: 'ok', name: 'Fine', description: 'Shows' },
      ]);
      const body = await read();
      expect(body).toEqual({
        names: { 'mindstone/ok': 'Fine' },
        descriptions: { 'mindstone/ok': 'Shows' },
        answeredBy: answeredBy('mindstone/ok'),
      });
    });

    it('keeps descriptions in the same cache as the names, and gives none when the gateway fails', async () => {
      withAgents([{ agentId: 'default', name: 'Juniper', description: 'First' }]);
      expect((await read()).descriptions).toEqual({ 'mindstone/default': 'First' });
      const first = global.fetch;
      expect((await read()).descriptions).toEqual({ 'mindstone/default': 'First' });
      expect(callsTo(first, '/admin/status')).toHaveLength(1);

      router.resetCache();
      global.fetch = jest.fn(async () => {
        throw new Error('connection refused');
      });
      const res = await request(app({ id: 'u1' })).get('/api/mindstone-model-names');
      expect(res.status).toBe(200);
      expect(res.body).toEqual({ names: {}, descriptions: {} });
    });
  });

  describe('who gets which names (#204)', () => {
    /** Three agents: `ops` is for Admins only (on the gateway, `routing.nonOwnerAgents: ["analyst"]`). */
    const AGENTS = {
      system: {
        agents: [
          { agentId: 'default', name: 'Juniper', description: 'Answers questions.' },
          { agentId: 'analyst', name: 'Threat Analyst', description: 'Reads alerts.' },
          { agentId: 'ops', name: 'Restricted Ops', description: 'Runs the restricted playbooks.' },
        ],
      },
    };
    const ALL = {
      names: {
        'mindstone/default': 'Juniper',
        'mindstone/analyst': 'Threat Analyst',
        'mindstone/ops': 'Restricted Ops',
      },
      descriptions: {
        'mindstone/default': 'Answers questions.',
        'mindstone/analyst': 'Reads alerts.',
        'mindstone/ops': 'Runs the restricted playbooks.',
      },
    };
    const USER_VIEW = {
      names: { 'mindstone/default': 'Juniper', 'mindstone/analyst': 'Threat Analyst' },
      descriptions: {
        'mindstone/default': 'Answers questions.',
        'mindstone/analyst': 'Reads alerts.',
      },
      answeredBy: answeredBy('mindstone/default', 'mindstone/analyst'),
    };
    /** The gateway's rule, as a stub: role admin (any case) is the owner and sees every agent; any other role does not see ops. */
    const byRole = (headers) =>
      String(headers['x-mindstone-user-role']).toLowerCase() === 'admin'
        ? ['mindstone/default', 'mindstone/analyst', 'mindstone/ops', 'provider/model-x']
        : ['mindstone/default', 'mindstone/analyst', 'provider/model-x'];
    const get = async (user) => request(app(user)).get('/api/mindstone-model-names');

    beforeEach(() => {
      global.fetch = gateway(AGENTS, byRole);
    });

    it("doesn't give a User an Admins-only agent's name or description, and asks the gateway with the User's own id and role", async () => {
      const res = await get({ id: 'u1', role: 'USER' });
      expect(res.status).toBe(200);
      expect(res.body).toEqual(USER_VIEW);
      // The whole answer, names, descriptions and who answered (#250): nothing names the Admins-only agent.
      expect(JSON.stringify(res.body)).not.toMatch(/ops|Restricted/);

      const [[url, init]] = callsTo(global.fetch, '/v1/models');
      expect(url).toBe('http://gateway:18789/v1/models');
      expect(init.headers).toEqual({
        authorization: 'Bearer service-token',
        'x-mindstone-user-id': 'u1',
        'x-mindstone-user-role': 'USER',
      });
    });

    it('takes the role and id from the session, never from the request', async () => {
      const res = await request(app({ id: 'u1', role: 'USER' }))
        .get('/api/mindstone-model-names')
        .set('x-mindstone-user-role', 'admin')
        .set('x-mindstone-user-id', 'a1');
      expect(res.body).toEqual(USER_VIEW);
      const [[, init]] = callsTo(global.fetch, '/v1/models');
      expect(init.headers['x-mindstone-user-role']).toBe('USER');
      expect(init.headers['x-mindstone-user-id']).toBe('u1');
    });

    it("gives an Admin every agent from the admin status, and reads the Admin's own list only for their own agents (#268)", async () => {
      const res = await get({ id: 'a1', role: 'ADMIN' });
      expect(res.status).toBe(200);
      expect(res.body).toEqual(ALL);
      // The Admin's own list, asked with their own id and role: it holds their User agents, if they own any.
      const [[, init]] = callsTo(global.fetch, '/v1/models');
      expect(init.headers['x-mindstone-user-id']).toBe('a1');
      expect(init.headers['x-mindstone-user-role']).toBe('ADMIN');
      // No User agent in it: their purposes aren't asked for.
      expect(callsTo(global.fetch, '/user/agents')).toHaveLength(0);
    });

    it("filters a custom role, and a user with no role, by the gateway's list for them", async () => {
      expect((await get({ id: 'c1', role: 'HELPDESK' })).body).toEqual(USER_VIEW);
      // No role: the header is still sent, empty. A request without it is the gateway owner's own.
      expect((await get({ id: 'n1' })).body).toEqual(USER_VIEW);
      const sent = callsTo(global.fetch, '/v1/models').map(([, init]) => init.headers);
      expect(sent.map((h) => h['x-mindstone-user-role'])).toEqual(['HELPDESK', '']);
      expect(sent.map((h) => h['x-mindstone-user-id'])).toEqual(['c1', 'n1']);
    });

    it("keeps the default agent's fallback name for a User", async () => {
      global.fetch = gateway(
        {
          system: {
            agents: [
              { agentId: 'default', name: 'MindStone Agent' },
              { agentId: 'ops', name: 'Restricted Ops' },
            ],
          },
        },
        byRole,
      );
      expect((await get({ id: 'u1', role: 'USER' })).body).toEqual({
        names: { 'mindstone/default': 'MindStone' },
        descriptions: {},
        answeredBy: answeredBy('mindstone/default', 'mindstone/analyst'),
      });
    });

    it('gives no names, with 200 and never an error, when the user list cannot be read', async () => {
      const failures = {
        refused: async () => {
          throw new Error('connection refused');
        },
        status503: async () => ({ ok: false, status: 503, json: async () => ({}) }),
        notJson: async () => ({
          ok: true,
          json: async () => {
            throw new SyntaxError('Unexpected token');
          },
        }),
        noList: async () => ({ ok: true, json: async () => ({ object: 'list' }) }),
        listNotArray: async () => ({ ok: true, json: async () => ({ data: { id: 'x' } }) }),
      };
      for (const [label, models] of Object.entries(failures)) {
        router.resetCache();
        const status = gateway(AGENTS);
        global.fetch = jest.fn((url, init) =>
          url.endsWith('/v1/models') ? models() : status(url, init),
        );
        const res = await get({ id: 'u1', role: 'USER' });
        expect([label, res.status, res.body]).toEqual([
          label,
          200,
          { names: {}, descriptions: {} },
        ]);
      }
      // The Admin's names don't depend on that list.
      expect((await get({ id: 'a1', role: 'ADMIN' })).body).toEqual(ALL);
    });

    it("gives no names when nothing can be read, and still asks for the user's own list when the status can't be read (#268)", async () => {
      global.fetch = jest.fn(async () => ({ ok: false, status: 502, json: async () => ({}) }));
      const res = await get({ id: 'u1', role: 'USER' });
      expect([res.status, res.body]).toEqual([200, { names: {}, descriptions: {} }]);
      // The user's own agents are in their own list, not in the status: it is asked for all the same.
      expect(callsTo(global.fetch, '/v1/models')).toHaveLength(1);
    });

    it("never gives one user's list to another, in either order, one after another or together", async () => {
      // Each user's own list: u1 may address analyst, u2 ops (a gateway whose rule depends on the user).
      const byUser = (headers) =>
        headers['x-mindstone-user-id'] === 'u1'
          ? ['mindstone/default', 'mindstone/analyst']
          : ['mindstone/default', 'mindstone/ops'];
      global.fetch = gateway(AGENTS, byUser);
      const u1 = { id: 'u1', role: 'USER' };
      const u2 = { id: 'u2', role: 'USER' };
      const admin = { id: 'a1', role: 'ADMIN' };
      const U1_VIEW = USER_VIEW;
      const U2_VIEW = {
        names: { 'mindstone/default': 'Juniper', 'mindstone/ops': 'Restricted Ops' },
        descriptions: {
          'mindstone/default': 'Answers questions.',
          'mindstone/ops': 'Runs the restricted playbooks.',
        },
        answeredBy: answeredBy('mindstone/default', 'mindstone/ops'),
      };
      for (const [user, want] of [
        [u1, U1_VIEW],
        [u2, U2_VIEW],
        [u1, U1_VIEW],
        [admin, ALL],
        [u2, U2_VIEW],
        [admin, ALL],
        [u1, U1_VIEW],
      ]) {
        const { body } = await get(user);
        expect([user.id, body]).toEqual([user.id, want]);
      }
      const together = await Promise.all([get(u2), get(u1), get(admin), get(u1), get(u2)]);
      expect(together.map((r) => r.body)).toEqual([U2_VIEW, U1_VIEW, ALL, U1_VIEW, U2_VIEW]);
      // The admin status is read once for all of them; each caller's own list, an Admin's too (#268), is asked
      // for on each request.
      expect(callsTo(global.fetch, '/admin/status')).toHaveLength(1);
      expect(callsTo(global.fetch, '/v1/models')).toHaveLength(12);
    });

    describe('who answered (#250)', () => {
      it("a User's answer says an agent outside their list is answered by default, and lists only their own agents", async () => {
        const { body } = await get({ id: 'u1', role: 'USER' });
        expect(body.answeredBy).toEqual({
          otherwise: 'mindstone/default',
          listed: ['mindstone/default', 'mindstone/analyst'],
        });
        // Not the provider model the list also carries, and never the agent the User can't use.
        expect(JSON.stringify(body.answeredBy)).not.toMatch(/provider|ops/);
      });

      it("an Admin's answer has no answeredBy", async () => {
        const { body } = await get({ id: 'a1', role: 'ADMIN' });
        expect(body).toEqual(ALL);
        expect(body).not.toHaveProperty('answeredBy');
      });

      it("no answeredBy when the User's list can't be read", async () => {
        const status = gateway(AGENTS);
        global.fetch = jest.fn((url, init) =>
          url.endsWith('/v1/models')
            ? Promise.resolve({ ok: false, status: 503, json: async () => ({}) })
            : status(url, init),
        );
        const { body } = await get({ id: 'u1', role: 'USER' });
        expect(body).not.toHaveProperty('answeredBy');
        expect(body).toEqual({ names: {}, descriptions: {} });
      });

      it("each User's rule is their own, worked out on each request and never kept for the next caller", async () => {
        const byUser = (headers) =>
          headers['x-mindstone-user-id'] === 'u1'
            ? ['mindstone/default', 'mindstone/analyst']
            : ['mindstone/default'];
        global.fetch = gateway(AGENTS, byUser);
        const u1 = { id: 'u1', role: 'USER' };
        const u2 = { id: 'u2', role: 'USER' };
        const admin = { id: 'a1', role: 'ADMIN' };
        const want = {
          u1: answeredBy('mindstone/default', 'mindstone/analyst'),
          u2: answeredBy('mindstone/default'),
        };
        for (const user of [u2, u1, admin, u2, u1]) {
          const { body } = await get(user);
          expect([user.id, body.answeredBy]).toEqual([user.id, want[user.id]]);
        }
        const together = await Promise.all([get(u1), get(admin), get(u2)]);
        expect(together.map((r) => r.body.answeredBy)).toEqual([want.u1, undefined, want.u2]);
      });
    });
  });
});
