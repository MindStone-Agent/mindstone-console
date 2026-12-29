/**
 * Bans on a person's own Teams link routes (routes/mindstoneTeams.js), with BAN_VIOLATIONS on: the real
 * router, the real `checkBan` and the real ban stores on an in-memory MongoDB, the app's error controller
 * last as production mounts it, and a stub gateway that records every request as it arrives.
 *
 * - A banned account gets no link code and can't change its link's agent: checkBan's 403, and the gateway
 *   is never asked. A request from a banned address is refused the same way.
 * - A ban store that can't be read refuses both (the error controller's answer), and its details stay out
 *   of the log. With BAN_VIOLATIONS off the store isn't read.
 * - Reading and removing the link stay open to a banned account.
 * - A link code asked for just before a ban, and issued only after the ban's first revoke was confirmed,
 *   is ended by the revoke a later pass sends (the real `banViolation` and revoke queue).
 * - From a gateway that sends codes (0.3.24-beta and later, Console #419), a ban's revoke is confirmed
 *   only by a 200: a 404 keeps it queued.
 * The store fails under the real store client (api/test/banStoreDown.js). The stub gateway answers GET
 * /health from `health` (by default an older gateway, 0.3.22-beta) and keeps it out of `seen`.
 */
const http = require('http');
const express = require('express');
const request = require('supertest');
const mongoose = require('mongoose');
const { MongoMemoryServer } = require('mongodb-memory-server');
const { ViolationTypes } = require('librechat-data-provider');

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
// The ban's sessions step, as banViolation.spec.js stands it in (TR9 bans through banViolation).
jest.mock('~/models', () => ({
  ...jest.requireActual('~/models'),
  deleteAllUserSessions: jest.fn().mockResolvedValue(true),
}));

const { logger } = require('@librechat/data-schemas');
const { ErrorController } = require('@librechat/api');
const { getLogStores } = require('~/cache');
const { breakBanStore, mendBanStore, storeDetailsLogged } = require('~/test/banStoreDown');
const banViolation = require('~/cache/banViolation');
const { drainTeamsLinkRevokes } = require('~/server/services/MindStone/teamsLinkRevokes');
const {
  testIdentityKey,
} = require('../../../../packages/api/src/utils/__tests__/helpers/identity');

const KEY = testIdentityKey();
const BROWSER_UA = 'Mozilla/5.0 (Macintosh) TestBrowser/1.0';
const BANNED = { id: '6650f1c2a9b3e4d5f6a7b811', role: 'USER' };
const OTHER = { id: '6650f1c2a9b3e4d5f6a7b812', role: 'USER' };
const ROW_IP = '198.51.100.21';
const BANNED_IP = '198.51.100.22';
const HOUR = 60 * 60 * 1000;
const QUEUE = 'mindstone_teams_link_revokes';
/** Well past the revoke queue's settle window (SETTLE_MS, 20 s). */
const LATER = 60_000;
const BAN_ANSWER = {
  status: 403,
  body: JSON.stringify({
    message: 'Your account has been temporarily banned due to violations of our service.',
  }),
};
/** The error controller's answer to an error it has no answer for. */
const ERROR_ANSWER = { status: 500, body: 'An unknown error occurred.' };
/** The gateway's GET /health at this version. */
const healthAt = (version) =>
  JSON.stringify({ ok: true, service: 'mindstone-agent-gateway', version, paths: {} });

let mongoServer;
let gateway;
let consoleServer;
let seen;
let savedEnv;
let savedAgent;
/** TR9: link-code requests the stub gateway holds while set, and the accounts it has issued a live code. */
let holdCodes;
let heldCodes;
let liveCodes;
/** The body of the stub gateway's GET /health (not recorded in `seen`). */
let health;
/** TR14: how the stub gateway answers the account's own unlink ({ status, body }), when set. */
let unlinkReply;

const portOf = (offset) => {
  const base = Number(process.env.MINDSTONE_SMOKE_PORT_BASE);
  return Number.isInteger(base) && base > 0 ? base + offset : 0;
};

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
  // Inside an assigned range when MINDSTONE_SMOKE_PORT_BASE gives one (the base plus 53 and 55).
  mongoServer = await MongoMemoryServer.create({
    instance: { port: portOf(53) || undefined, args: ['--nounixsocket'] },
  });
  await mongoose.connect(mongoServer.getUri());

  gateway = http.createServer((req, res) => {
    req.resume();
    req.on('end', () => {
      if (req.method === 'GET' && req.url === '/health') {
        res.writeHead(200, { 'content-type': 'application/json' });
        return res.end(health);
      }
      seen.push([req.method, req.url]);
      const account = req.headers['x-mindstone-user-id'];
      const answer = () => {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end('{"ok":true,"code":"ABCD-EFGH-IJKL-MNOP","linked":true}');
      };
      // As the gateway does: issuing a code keeps it for the account; the account's unlink ends its codes.
      if (req.method === 'POST' && req.url === '/user/teams/link-code') {
        const issue = () => {
          liveCodes.add(account);
          answer();
        };
        return holdCodes ? heldCodes.push(issue) : issue();
      }
      if (req.method === 'DELETE' && req.url === '/user/teams/link' && unlinkReply) {
        res.writeHead(unlinkReply.status, { 'content-type': 'application/json' });
        return res.end(unlinkReply.body);
      }
      if (req.method === 'DELETE' && req.url === '/user/teams/link') liveCodes.delete(account);
      answer();
    });
  });
  await new Promise((resolve) => gateway.listen(portOf(55), '127.0.0.1', resolve));
  process.env.MINDSTONE_GATEWAY_URL = `http://127.0.0.1:${gateway.address().port}/v1`;
  process.env.MINDSTONE_GATEWAY_TOKEN = 'service-token-synthetic';
  process.env.MINDSTONE_ADMIN_TOKEN = 'admin-token-synthetic';
  process.env.MINDSTONE_IDENTITY_SIGNING_KEY = KEY.privateKey;

  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    /** `checkBan` assigns `req.ip`, a getter in Express 5; the row names the caller's IP. */
    Object.defineProperty(req, 'ip', {
      value: req.headers['x-test-ip'] ?? ROW_IP,
      writable: true,
      configurable: true,
    });
    const caller = { banned: BANNED, other: OTHER }[req.headers['x-test-caller']];
    req.user = caller ? { ...caller } : undefined;
    next();
  });
  app.use('/api/mindstone-teams', require('../mindstoneTeams'));
  app.use(ErrorController);
  savedAgent = http.globalAgent;
  http.globalAgent = new http.Agent({ keepAlive: false });
  await new Promise((resolve) => {
    consoleServer = app.listen(0, '127.0.0.1', resolve);
  });
});

afterAll(async () => {
  mendBanStore();
  http.globalAgent = savedAgent;
  await new Promise((resolve) => consoleServer.close(resolve));
  await new Promise((resolve) => gateway.close(resolve));
  await mongoose.disconnect();
  await mongoServer?.stop();
  for (const [name, value] of Object.entries(savedEnv)) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
});

beforeEach(async () => {
  mendBanStore();
  seen = [];
  holdCodes = false;
  heldCodes = [];
  liveCodes = new Set();
  health = healthAt('0.3.22-beta');
  unlinkReply = undefined;
  process.env.BAN_VIOLATIONS = 'true';
  await Promise.all([
    mongoose.connection.db.collection('logs').deleteMany({}),
    mongoose.connection.db.collection(QUEUE).deleteMany({}),
  ]);
});

afterEach(async () => {
  mendBanStore();
  holdCodes = false;
  unlinkReply = undefined;
  for (const issue of heldCodes.splice(0)) issue();
  await drainTeamsLinkRevokes().catch(() => undefined);
});

const ban = (key) =>
  getLogStores(ViolationTypes.BAN).set(String(key), {
    type: 'concurrent',
    violation_count: 20,
    duration: HOUR,
    expiresAt: Date.now() + HOUR,
  });

function send(caller, method, path, { body, ip } = {}) {
  const req = request(consoleServer)
    [method](`/api/mindstone-teams/${path}`)
    .set('User-Agent', BROWSER_UA)
    .set('x-test-caller', caller);
  if (ip) req.set('x-test-ip', ip);
  return body === undefined ? req : req.send(body);
}
const answer = (res) => ({ status: res.status, body: res.text });

describe('Teams link routes and bans (Teams link: honor account bans)', () => {
  it('TB1: a banned account gets no link code: checkBan refuses, and the gateway is not asked', async () => {
    await ban(BANNED.id);
    const res = await send('banned', 'post', 'link-code', { body: {} });
    expect(answer(res)).toEqual(BAN_ANSWER);
    expect(seen).toEqual([]);
  });

  it("TB7: a banned account can't change its link's agent: checkBan refuses, and the gateway is not asked", async () => {
    await ban(BANNED.id);
    for (const body of [{ agentId: 'ua-abc123' }, { agentId: null }]) {
      const res = await send('banned', 'put', 'link', { body });
      expect([JSON.stringify(body), answer(res)]).toEqual([JSON.stringify(body), BAN_ANSWER]);
    }
    expect(seen).toEqual([]);
  });

  it('TB2: a request from a banned address gets no link code and changes no agent, for an account with no ban', async () => {
    await ban(BANNED_IP);
    const code = await send('other', 'post', 'link-code', { body: {}, ip: BANNED_IP });
    const put = await send('other', 'put', 'link', { body: { agentId: null }, ip: BANNED_IP });
    expect([answer(code), answer(put)]).toEqual([BAN_ANSWER, BAN_ANSWER]);
    expect(seen).toEqual([]);
  });

  it("TB3: a ban store that can't be read refuses the code and the agent change: the error controller's answer, nothing logged from the store", async () => {
    breakBanStore();
    const code = await send('other', 'post', 'link-code', { body: {} });
    const put = await send('other', 'put', 'link', { body: { agentId: null } });
    mendBanStore();
    expect([answer(code), answer(put)]).toEqual([ERROR_ANSWER, ERROR_ANSWER]);
    expect(seen).toEqual([]);
    expect(storeDetailsLogged(logger)).toEqual([]);
  });

  it('TB4: an account and address with no ban get a code and change the agent, each one gateway request', async () => {
    await ban(BANNED.id);
    const code = await send('other', 'post', 'link-code', { body: {} });
    const put = await send('other', 'put', 'link', { body: { agentId: null } });
    expect([code.status, code.body.code, put.status]).toEqual([200, 'ABCD-EFGH-IJKL-MNOP', 200]);
    expect(seen).toEqual([
      ['POST', '/user/teams/link-code'],
      ['PUT', '/user/teams/link'],
    ]);
  });

  it('TB5: with BAN_VIOLATIONS off, a ban store that would fail is not read, and a code is issued', async () => {
    process.env.BAN_VIOLATIONS = 'false';
    breakBanStore();
    const code = await send('banned', 'post', 'link-code', { body: {} });
    mendBanStore();
    expect(code.status).toBe(200);
    expect(seen).toEqual([['POST', '/user/teams/link-code']]);
  });

  it('TB6: a banned account still reads and removes its link: each reaches its gateway route', async () => {
    await ban(BANNED.id);
    const read = await send('banned', 'get', 'link');
    const removed = await send('banned', 'delete', 'link');
    expect([read.status, removed.status]).toEqual([200, 200]);
    expect(seen).toEqual([
      ['GET', '/user/teams/link'],
      ['DELETE', '/user/teams/link'],
    ]);
  });

  it('TR9: a link code asked for just before the ban, and issued after its first revoke is confirmed, is ended by a later revoke', async () => {
    const ip = '198.51.100.29';
    const until = async (check) => {
      const end = Date.now() + 5000;
      while (Date.now() < end && !check()) await new Promise((r) => setTimeout(r, 10));
      return check();
    };
    // The code request passes checkBan (no ban yet) and waits at the gateway.
    holdCodes = true;
    const asked = send('banned', 'post', 'link-code', { body: {}, ip }).then((res) => res);
    expect(await until(() => heldCodes.length === 1)).toBe(true);
    // The ban lands; its revoke is sent and confirmed while the code request still waits.
    await banViolation(
      { ip, user: { ...BANNED } },
      { clearCookie: jest.fn() },
      { type: 'concurrent', user_id: BANNED.id, prev_count: 19, violation_count: 20 },
    );
    await drainTeamsLinkRevokes();
    expect(seen).toContainEqual(['DELETE', '/user/teams/link']);
    expect(liveCodes.has(BANNED.id)).toBe(false);
    // Only now does the gateway issue the code.
    for (const issue of heldCodes.splice(0)) issue();
    expect((await asked).status).toBe(200);
    expect(liveCodes.has(BANNED.id)).toBe(true);
    // A pass after the settle window sends the revoke again, which ends the code.
    await mongoose.connection.db
      .collection(QUEUE)
      .updateMany({}, { $set: { requestedAt: new Date(Date.now() - LATER) } });
    await drainTeamsLinkRevokes();
    expect(liveCodes.has(BANNED.id)).toBe(false);
    expect(await mongoose.connection.db.collection(QUEUE).find({}).toArray()).toEqual([]);
  });

  it("TR14: a ban's revoke that a gateway that sends codes (0.3.24-beta) answers with a 404 stays queued, past the settle window; its 200 with removed: 0 ends it", async () => {
    const ip = '198.51.100.30';
    health = healthAt('0.3.24-beta');
    // A 404 with no code: an older gateway's rule would confirm it.
    unlinkReply = { status: 404, body: '{"ok":false,"error":"not found"}' };
    await banViolation(
      { ip, user: { ...BANNED } },
      { clearCookie: jest.fn() },
      { type: 'concurrent', user_id: BANNED.id, prev_count: 19, violation_count: 20 },
    );
    await drainTeamsLinkRevokes();
    await mongoose.connection.db
      .collection(QUEUE)
      .updateMany({}, { $set: { requestedAt: new Date(Date.now() - LATER) } });
    seen = [];
    await drainTeamsLinkRevokes();
    expect(seen).toEqual([['DELETE', '/user/teams/link']]);
    const left = await mongoose.connection.db.collection(QUEUE).find({}).toArray();
    expect(left.map((r) => r.userId)).toEqual([BANNED.id]);
    unlinkReply = { status: 200, body: '{"ok":true,"removed":0}' };
    await drainTeamsLinkRevokes();
    expect(await mongoose.connection.db.collection(QUEUE).find({}).toArray()).toEqual([]);
  });
});
