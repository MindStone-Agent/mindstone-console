/**
 * Display names for MindStone's models (routes/mindstoneModelNames.js, #53):
 * any signed-in user gets { "mindstone/<agentId>": name }, the description
 * of each agent that has one, and nothing else from the gateway status; without a session, 401; a gateway failure gives
 * no names, not an error.
 */
const express = require('express');
const request = require('supertest');

jest.mock('@librechat/data-schemas', () => ({
  logger: { error: jest.fn(), warn: jest.fn(), info: jest.fn(), debug: jest.fn() },
}));
jest.mock('~/server/middleware', () => ({
  requireJwtAuth: (req, res, next) =>
    req.user ? next() : res.status(401).json({ message: 'Unauthorized' }),
}));

const router = require('../mindstoneModelNames');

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
    global.fetch = jest.fn(async () => ({ ok: true, json: async () => STATUS }));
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
    global.fetch = jest.fn(
      () =>
        new Promise((resolve) => {
          finish = () => resolve({ ok: true, json: async () => STATUS });
        }),
    );
    const both = Promise.all([
      request(app({ id: 'u1' })).get('/api/mindstone-model-names'),
      request(app({ id: 'u2' })).get('/api/mindstone-model-names'),
    ]);
    await new Promise((r) => setTimeout(r, 50));
    finish();
    const [a, b] = await both;
    expect(global.fetch).toHaveBeenCalledTimes(1);
    expect(a.body).toEqual(b.body);

    router.resetCache();
    global.fetch = jest.fn(async () => {
      throw new Error('connection refused');
    });
    await request(app({ id: 'u1' })).get('/api/mindstone-model-names');
    await request(app({ id: 'u1' })).get('/api/mindstone-model-names');
    expect(global.fetch).toHaveBeenCalledTimes(1);
  });

  it("shows MindStone, not setup's placeholder title, for an agent without a name of its own", async () => {
    global.fetch = jest.fn(async () => ({
      ok: true,
      json: async () => ({
        system: {
          agents: [
            { agentId: 'default', name: 'MindStone Agent Identity Pending' },
            { agentId: 'helper', name: 'mindstone agent identity pending' },
          ],
        },
      }),
    }));
    const res = await request(app({ id: 'u1' })).get('/api/mindstone-model-names');
    expect(res.body).toEqual({
      names: { 'mindstone/default': 'MindStone', 'mindstone/helper': 'MindStone (helper)' },
      descriptions: {},
    });
  });

  it('strips hidden characters from names', async () => {
    global.fetch = jest.fn(async () => ({
      ok: true,
      json: async () => ({
        system: { agents: [{ agentId: 'default', name: 'Jun\u202Eiper\u200B' }] },
      }),
    }));
    const res = await request(app({ id: 'u1' })).get('/api/mindstone-model-names');
    expect(res.body).toEqual({ names: { 'mindstone/default': 'Juniper' }, descriptions: {} });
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

  it('tells two agents with one name apart by their ids, and leaves a unique name alone', async () => {
    global.fetch = jest.fn(async () => ({
      ok: true,
      json: async () => ({
        system: {
          agents: [
            { agentId: 'default', name: 'Analyst' },
            { agentId: 'second', name: 'Analyst' },
            { agentId: 'third', name: 'Writer' },
          ],
        },
      }),
    }));
    const res = await request(app({ id: 'u1' })).get('/api/mindstone-model-names');
    expect(res.body).toEqual({
      names: {
        'mindstone/default': 'Analyst (default)',
        'mindstone/second': 'Analyst (second)',
        'mindstone/third': 'Writer',
      },
      descriptions: {},
    });
  });

  it('still tells agents apart when an added id meets another name, for odd names, and for a long id', async () => {
    const longId = 'x'.repeat(90);
    global.fetch = jest.fn(async () => ({
      ok: true,
      json: async () => ({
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
      }),
    }));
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
      expect(global.fetch).toHaveBeenCalledTimes(1);
      now.mockReturnValue(1_011_000);
      await request(app({ id: 'u3' })).get('/api/mindstone-model-names');
      expect(global.fetch).toHaveBeenCalledTimes(2);
    } finally {
      now.mockRestore();
    }
  });

  describe('agent descriptions', () => {
    const withAgents = (agents) => {
      global.fetch = jest.fn(async () => ({
        ok: true,
        json: async () => ({ config: { path: '/secret/path' }, system: { agents } }),
      }));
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
      });
      expect(Object.keys(body).sort()).toEqual(['descriptions', 'names']);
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
      });
    });

    it('keeps descriptions in the same cache as the names, and gives none when the gateway fails', async () => {
      withAgents([{ agentId: 'default', name: 'Juniper', description: 'First' }]);
      expect((await read()).descriptions).toEqual({ 'mindstone/default': 'First' });
      const first = global.fetch;
      expect((await read()).descriptions).toEqual({ 'mindstone/default': 'First' });
      expect(first).toHaveBeenCalledTimes(1);

      router.resetCache();
      global.fetch = jest.fn(async () => {
        throw new Error('connection refused');
      });
      const res = await request(app({ id: 'u1' })).get('/api/mindstone-model-names');
      expect(res.status).toBe(200);
      expect(res.body).toEqual({ names: {}, descriptions: {} });
    });
  });
});
