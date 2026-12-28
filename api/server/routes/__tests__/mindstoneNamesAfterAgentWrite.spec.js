/**
 * The model names after an agent write (console #250): the names route (routes/mindstoneModelNames.js) keeps
 * the gateway's answer for ten seconds, and the admin proxy (routes/mindstone.js) clears it when a configured
 * agent is created, changed or removed, an agent name change is approved (MindStone-Agent #543) or an agent
 * description is saved in Settings, and the gateway accepted it. Both routes run here against one stub
 * gateway that records each request as it arrives:
 * - after a successful POST, PATCH or DELETE of an agent, the next names read goes to the gateway and lists
 *   the agents as they now are, never the answer kept from before;
 * - after an approved name change, the next names read lists the new name; an approval of another kind
 *   leaves the kept answer as it was;
 * - after a saved description (PATCH config/agents), the next names read shows it; a refused one leaves the
 *   kept answer as it was;
 * - a refused write (4xx) and a read leave the kept answer as it was;
 * - a names read already in flight when the write lands doesn't fill the cache after it.
 * scripts/mindstone-agent-picker-mutation.mjs breaks each rule and checks the test named for it fails.
 */
const http = require('http');
const express = require('express');
const request = require('supertest');
const {
  testIdentityKey,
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
jest.mock('~/server/middleware/roles/capabilities', () => ({
  requireCapability: () => (req, res, next) => next(),
  // As requireCapability above: every capability held (mayDecideApprovals, MindStone-Agent #786).
  hasCapability: async () => true,
}));

const KEY = testIdentityKey();
const ADMIN = { id: '6650f1c2a9b3e4d5f6a7b801', role: 'ADMIN' };
const ETAG = '"0123456789abcdef0123456789abcdef"';
const IF_MATCH = `ifMatch=${encodeURIComponent(ETAG)}`;

let gateway;
let consoleServer;
let savedEnv;
let savedAgent;
/** The configured agents the gateway has now, by id. */
let agents;
/** The agents' descriptions the gateway has now, by id. */
let descriptions;
/** What the next approve is: an agent's name change ({ agentId, name }) or another kind (a string). */
let approval;
/** The gateway's status for the next agent write (2xx writes it). */
let writeStatus;
/** What the gateway received, in order. */
let seen;
/**
 * While set, a status read waits here, with the answer it had on arrival, until the test releases it
 * (with 200, or with a failing status).
 */
let holdStatus;
let heldStatus;

function statusBody() {
  return JSON.stringify({
    system: {
      agents: Object.entries(agents).map(([agentId, name]) =>
        descriptions[agentId] === undefined
          ? { agentId, name }
          : { agentId, name, description: descriptions[agentId] },
      ),
    },
  });
}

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
      seen.push(`${req.method} ${req.url}`);
      const reply = (status, body) => {
        res.writeHead(status, { 'content-type': 'application/json', etag: ETAG });
        res.end(body);
      };
      if (req.method === 'GET' && req.url === '/admin/status') {
        // The answer is the gateway's state when the read arrived.
        const body = statusBody();
        if (holdStatus) {
          heldStatus.push((status = 200) => reply(status, status === 200 ? body : '{}'));
          return;
        }
        return reply(200, body);
      }
      const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {};
      const id = req.url.match(/^\/admin\/agents\/([^/?]+)/)?.[1];
      const accepted = writeStatus >= 200 && writeStatus < 300;
      if (req.method === 'POST' && req.url === '/admin/agents') {
        if (accepted) agents[body.id] = body.name;
        return reply(writeStatus, JSON.stringify({ ok: accepted }));
      }
      if (req.method === 'PATCH' && id) {
        if (accepted) agents[id] = body.name;
        return reply(writeStatus, JSON.stringify({ ok: accepted }));
      }
      if (req.method === 'DELETE' && id) {
        if (accepted) delete agents[id];
        return reply(writeStatus, JSON.stringify({ ok: accepted }));
      }
      if (req.method === 'POST' && /^\/admin\/approvals\/[0-9a-f-]+\/approve$/.test(req.url)) {
        if (!accepted) return reply(writeStatus, JSON.stringify({ ok: false }));
        if (typeof approval === 'string') {
          return reply(
            200,
            JSON.stringify({ ok: true, result: { outcome: 'approved', kind: approval } }),
          );
        }
        agents[approval.agentId] = approval.name;
        return reply(
          200,
          JSON.stringify({
            ok: true,
            result: { outcome: 'approved', kind: 'agent_rename', ...approval },
          }),
        );
      }
      if (req.method === 'PATCH' && /^\/admin\/config\/agents(\?|$)/.test(req.url)) {
        if (accepted) {
          for (const [agentId, change] of Object.entries(body)) {
            descriptions[agentId] = change.description;
          }
        }
        return reply(writeStatus, JSON.stringify({ ok: accepted }));
      }
      if (req.method === 'GET' && /^\/admin\/agents(\/options)?$/.test(req.url)) {
        return reply(200, JSON.stringify({ ok: true, agents: [] }));
      }
      return reply(404, '{"ok":false}');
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
    req.user = { ...ADMIN };
    next();
  });
  app.use('/api/mindstone', require('../mindstone'));
  app.use('/api/mindstone-model-names', require('../mindstoneModelNames'));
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
  require('../mindstoneModelNames').clearNamesCache();
  agents = { default: 'Juniper', analyst: 'Threat Analyst' };
  descriptions = {};
  approval = { agentId: 'analyst', name: 'Wren' };
  writeStatus = 200;
  seen = [];
  holdStatus = false;
  heldStatus = [];
});

const statusReads = () => seen.filter((line) => line === 'GET /admin/status').length;

async function names() {
  return (await namesAnswer()).names;
}

/** The names route's whole answer (names and descriptions). */
async function namesAnswer() {
  const res = await request(consoleServer).get('/api/mindstone-model-names');
  expect(res.status).toBe(200);
  return res.body;
}

/** One agent write through the proxy, as the Agents page sends it. */
function write(method, path, body = {}) {
  return request(consoleServer)[method](`/api/mindstone/admin/${path}`).send(body);
}

const BEFORE = { 'mindstone/default': 'Juniper', 'mindstone/analyst': 'Threat Analyst' };

/** The three agent writes, each with what the names read after it lists. */
const WRITES = [
  {
    label: 'POST agents',
    send: () => write('post', 'agents', { id: 'writer', name: 'Writer' }),
    after: { ...BEFORE, 'mindstone/writer': 'Writer' },
  },
  {
    label: 'PATCH agents/<id>',
    send: () => write('patch', `agents/analyst?${IF_MATCH}`, { name: 'Alert Reader' }),
    after: { ...BEFORE, 'mindstone/analyst': 'Alert Reader' },
  },
  {
    label: 'DELETE agents/<id>',
    send: () => write('delete', `agents/analyst?${IF_MATCH}`),
    after: { 'mindstone/default': 'Juniper' },
  },
];

describe('the model names after an agent write (#250)', () => {
  it.each(WRITES.map((entry) => [entry.label, entry]))(
    'a successful %s clears the kept names: the next names read goes to the gateway and lists the agents as they now are',
    async (_label, entry) => {
      expect(await names()).toEqual(BEFORE);
      // Kept: a second read doesn't ask the gateway.
      expect(await names()).toEqual(BEFORE);
      expect(statusReads()).toBe(1);

      writeStatus = entry.label === 'POST agents' ? 201 : 200;
      const res = await entry.send();
      expect(res.status).toBe(writeStatus);

      expect(await names()).toEqual(entry.after);
      expect(statusReads()).toBe(2);
    },
  );

  it.each(WRITES.map((entry) => [entry.label, entry]))(
    'a refused %s leaves the kept names as they were',
    async (_label, entry) => {
      expect(await names()).toEqual(BEFORE);
      for (const status of [400, 409, 412, 422]) {
        writeStatus = status;
        const res = await entry.send();
        expect([status, res.status]).toEqual([status, status]);
        expect([status, await names()]).toEqual([status, BEFORE]);
      }
      expect(statusReads()).toBe(1);
    },
  );

  it('a read of the agents leaves the kept names as they were', async () => {
    expect(await names()).toEqual(BEFORE);
    for (const path of ['agents', 'agents/options']) {
      const res = await request(consoleServer).get(`/api/mindstone/admin/${path}`);
      expect([path, res.status]).toEqual([path, 200]);
    }
    expect(await names()).toEqual(BEFORE);
    expect(statusReads()).toBe(1);
  });

  it("a names read in flight when a write lands doesn't fill the kept names after it, and a read after the write doesn't wait for it", async () => {
    const early = holdOneNamesRead();
    await held();
    holdStatus = false;
    writeStatus = 201;
    expect((await write('post', 'agents', { id: 'writer', name: 'Writer' })).status).toBe(201);
    // A names read after the write, while the one from before it is still held: its own gateway read.
    const late = names();
    // Until its own gateway read arrives, or long enough for it to have joined the held one.
    await new Promise((resolve) => {
      const until = Date.now() + 300;
      const wait = () =>
        statusReads() >= 2 || Date.now() > until ? resolve() : setTimeout(wait, 5);
      wait();
    });
    // The read that started before the write answers now, with the names from before it.
    heldStatus.splice(0).forEach((release) => release());
    expect((await early).body.names).toEqual(BEFORE);
    expect(await late).toEqual({ ...BEFORE, 'mindstone/writer': 'Writer' });
    expect(statusReads()).toBe(2);

    expect(await names()).toEqual({ ...BEFORE, 'mindstone/writer': 'Writer' });
    expect(statusReads()).toBe(2);
  });

  it('a names read in flight when a write lands and then failing leaves no failure kept: the next names read goes to the gateway', async () => {
    const early = holdOneNamesRead();
    await held();
    holdStatus = false;
    writeStatus = 201;
    expect((await write('post', 'agents', { id: 'writer', name: 'Writer' })).status).toBe(201);
    // The read that started before the write fails now.
    heldStatus.splice(0).forEach((release) => release(502));
    expect((await early).body.names).toEqual({});

    expect(await names()).toEqual({ ...BEFORE, 'mindstone/writer': 'Writer' });
    expect(statusReads()).toBe(2);
  });
});

const APPROVAL_ID = '0b6f4c1e-2d3a-4f5b-8c7d-9e0f1a2b3c4d';

describe('the model names after an approved name change and a saved description (MindStone-Agent #543)', () => {
  it('an approved agent_rename clears the kept names: the next names read goes to the gateway and shows the new name', async () => {
    expect(await names()).toEqual(BEFORE);
    expect(await names()).toEqual(BEFORE);
    expect(statusReads()).toBe(1);

    approval = { agentId: 'analyst', name: 'Wren' };
    const res = await write('post', `approvals/${APPROVAL_ID}/approve`);
    expect(res.status).toBe(200);
    expect(res.body.result.kind).toBe('agent_rename');

    expect(await names()).toEqual({ ...BEFORE, 'mindstone/analyst': 'Wren' });
    expect(statusReads()).toBe(2);
  });

  it('an approval of another kind leaves the kept names as they were', async () => {
    expect(await names()).toEqual(BEFORE);
    for (const kind of ['workflow_create', 'skill_install']) {
      approval = kind;
      const res = await write('post', `approvals/${APPROVAL_ID}/approve`);
      expect([kind, res.status, res.body.result.kind]).toEqual([kind, 200, kind]);
      expect([kind, await names()]).toEqual([kind, BEFORE]);
    }
    expect(statusReads()).toBe(1);
  });

  it('an accepted PATCH config/agents clears the kept names: the next names read goes to the gateway and shows the new description', async () => {
    expect((await namesAnswer()).descriptions).toEqual({});
    expect(statusReads()).toBe(1);

    const res = await write('patch', `config/agents?${IF_MATCH}`, {
      analyst: { description: 'Reads the alert queue.' },
    });
    expect(res.status).toBe(200);

    const after = await namesAnswer();
    expect(after.names).toEqual(BEFORE);
    expect(after.descriptions).toEqual({ 'mindstone/analyst': 'Reads the alert queue.' });
    expect(statusReads()).toBe(2);
  });

  it('a refused PATCH config/agents leaves the kept names as they were', async () => {
    expect((await namesAnswer()).descriptions).toEqual({});
    for (const status of [400, 409, 412, 422]) {
      writeStatus = status;
      const res = await write('patch', `config/agents?${IF_MATCH}`, {
        analyst: { description: 'Reads the alert queue.' },
      });
      expect([status, res.status]).toEqual([status, status]);
      expect([status, (await namesAnswer()).descriptions]).toEqual([status, {}]);
    }
    expect(statusReads()).toBe(1);
  });
});

/** Starts a names read whose gateway status read is held; resolves with the route's answer. */
function holdOneNamesRead() {
  holdStatus = true;
  return request(consoleServer)
    .get('/api/mindstone-model-names')
    .then((res) => res);
}

/** Resolves once a status read is held at the gateway. */
function held() {
  return new Promise((resolve) => {
    const wait = () => (heldStatus.length > 0 ? resolve() : setTimeout(wait, 5));
    wait();
  });
}
