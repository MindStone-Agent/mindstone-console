/**
 * A ban ends the account's Teams link (services/MindStone/teamsLinkRevokes.js, from api/cache/banViolation.js),
 * on the wire against a stub gateway that records every request as it arrives, with the real ban store and
 * the real revoke queue on an in-memory MongoDB:
 * - a ban sends the account's own revoke (DELETE /user/teams/link, signed as the account); a revoke the
 *   gateway confirms within the settle window (SETTLE_MS) is sent again by a later pass, and only one sent
 *   after it leaves nothing queued; a record queued again during a pass stays; no ban, no revoke;
 * - a gateway that can't take it (down, an answer that isn't a confirmation, or a gateway without its admin
 *   API enabled) keeps it queued, and a later pass sends it; so does a new Console process (a restart),
 *   whose first pass runs at startup;
 * - a queued revoke whose ban has ended is dropped unsent;
 * - the ban's own request never waits for the gateway, and isn't failed when the queue can't be written;
 * - a pass that leaves revokes waiting logs how many and how long the oldest has waited, without naming an
 *   account;
 * - a revoke confirmed after the link routes' gateway timeout, but inside the settle window, is kept;
 * - from a gateway that sends codes (0.3.24-beta and later, Console #419) only a 200 confirms a revoke.
 *
 * The stub gateway answers GET /health from `health` (by default an older gateway, 0.3.22-beta, whose
 * rule the other rows test) and keeps it out of `seen`.
 */
const http = require('http');
const mongoose = require('mongoose');
const { MongoMemoryServer } = require('mongodb-memory-server');
const { Collection, MongoNetworkError } = require('mongodb');
const { ViolationTypes } = require('librechat-data-provider');

jest.mock('@librechat/data-schemas', () => ({
  ...jest.requireActual('@librechat/data-schemas'),
  logger: { error: jest.fn(), warn: jest.fn(), info: jest.fn(), debug: jest.fn() },
}));
// The ban's sessions step, as banViolation.spec.js stands it in: this spec is about the Teams link.
jest.mock('~/models', () => ({
  ...jest.requireActual('~/models'),
  deleteAllUserSessions: jest.fn().mockResolvedValue(true),
}));

// A new Console process (TR2, TR5) loads its modules again.
jest.setTimeout(90_000);

const { logger } = require('@librechat/data-schemas');
const { getLogStores } = require('~/cache');
const banViolation = require('~/cache/banViolation');
const { drainTeamsLinkRevokes } = require('../teamsLinkRevokes');
const { LINK_ROUTE_TIMEOUT_MS } = require('../teamsLinks');
const {
  testIdentityKey,
  verifiesFor,
  parseSignature,
  receivedValues,
} = require('../../../../../packages/api/src/utils/__tests__/helpers/identity');

const KEY = testIdentityKey();
const SIGNATURE = 'x-mindstone-identity-signature';
const QUEUE = 'mindstone_teams_link_revokes';
const HOUR = 60 * 60 * 1000;
/** Well past the settle window (SETTLE_MS, 20 s): how far back a row moves a record's `requestedAt`. */
const LATER = 60_000;
/** The gateway's JSON 404 when its admin API isn't enabled (MindStone-Agent admin-api.ts). */
const ADMIN_API_OFF = '{"ok":false,"error":"the admin API is not enabled on this gateway"}';
/** The gateway's GET /health at this version. */
const healthAt = (version) =>
  JSON.stringify({ ok: true, service: 'mindstone-agent-gateway', version, paths: {} });

let mongoServer;
let mongoUri;
let gateway;
let seen;
/**
 * How the stub gateway answers: ok, down (the connection drops), unavailable (503), html404, adminOff (the
 * admin API's own JSON 404), hold, reply (`reply`: { status, body }).
 */
let mode;
let reply;
/** The body of the stub gateway's GET /health (not recorded in `seen`). */
let health;
let held;
let savedEnv;
let savedAgent;
let nextId = 0x10;

const portOf = (offset) => {
  const base = Number(process.env.MINDSTONE_SMOKE_PORT_BASE);
  return Number.isInteger(base) && base > 0 ? base + offset : 0;
};
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
/** A new account id for each row, so no row sees another's ban. */
const account = () => ({
  id: `6650f1c2a9b3e4d5f6a7${(nextId++).toString(16).padStart(4, '0')}`,
  role: 'USER',
});
/** The ban banViolation is handed for this account: its 20th violation, the interval's threshold. */
const violation = (user) => ({
  type: 'concurrent',
  user_id: user.id,
  prev_count: 19,
  violation_count: 20,
});
const requestOf = (user) => ({ ip: '198.51.100.31', user: { ...user } });

beforeAll(async () => {
  savedEnv = Object.fromEntries(
    [
      'MINDSTONE_GATEWAY_URL',
      'MINDSTONE_GATEWAY_TOKEN',
      'MINDSTONE_ADMIN_TOKEN',
      'MINDSTONE_IDENTITY_SIGNING_KEY',
    ].map((name) => [name, process.env[name]]),
  );
  // Inside an assigned range when MINDSTONE_SMOKE_PORT_BASE gives one (the base plus 54 and 56).
  mongoServer = await MongoMemoryServer.create({
    instance: { port: portOf(54) || undefined, args: ['--nounixsocket'] },
  });
  mongoUri = mongoServer.getUri();
  await mongoose.connect(mongoUri);

  gateway = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (chunk) => chunks.push(chunk));
    req.on('end', () => {
      const send = (status, body, type = 'application/json') => {
        res.writeHead(status, { 'content-type': type });
        res.end(body);
      };
      if (req.method === 'GET' && req.url === '/health') return send(200, health);
      seen.push({
        method: req.method,
        url: req.url,
        body: Buffer.concat(chunks),
        headers: req.headers,
      });
      if (mode === 'down') return req.socket.destroy();
      if (mode === 'hold') return held.push(() => send(200, '{"ok":true,"removed":true}'));
      if (mode === 'unavailable') {
        return send(503, '{"ok":false,"code":"teams_links_unavailable"}');
      }
      if (mode === 'html404') return send(404, '<html>not here</html>', 'text/html');
      if (mode === 'adminOff') return send(404, ADMIN_API_OFF);
      if (mode === 'reply') return send(reply.status, reply.body);
      return send(200, '{"ok":true,"removed":true}');
    });
  });
  await new Promise((resolve) => gateway.listen(portOf(56), '127.0.0.1', resolve));
  process.env.MINDSTONE_GATEWAY_URL = `http://127.0.0.1:${gateway.address().port}/v1`;
  process.env.MINDSTONE_GATEWAY_TOKEN = 'service-token-synthetic';
  process.env.MINDSTONE_ADMIN_TOKEN = 'admin-token-synthetic';
  process.env.MINDSTONE_IDENTITY_SIGNING_KEY = KEY.privateKey;
  savedAgent = http.globalAgent;
  http.globalAgent = new http.Agent({ keepAlive: false });
});

afterAll(async () => {
  http.globalAgent = savedAgent;
  await new Promise((resolve) => gateway.close(resolve));
  await mongoose.disconnect();
  await mongoServer?.stop();
  for (const [name, value] of Object.entries(savedEnv)) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
});

beforeEach(async () => {
  seen = [];
  held = [];
  mode = 'ok';
  reply = undefined;
  health = healthAt('0.3.22-beta');
  await Promise.all([
    mongoose.connection.db.collection(QUEUE).deleteMany({}),
    mongoose.connection.db.collection('logs').deleteMany({}),
  ]);
});

afterEach(async () => {
  jest.restoreAllMocks();
  mode = 'ok';
  health = healthAt('0.3.22-beta');
  for (const release of held.splice(0)) release();
  await drainTeamsLinkRevokes().catch(() => undefined);
});

/** The ban `banViolation` decides for this account, or what `overrides` makes of it. */
const banOf = (user, overrides = {}) =>
  banViolation(requestOf(user), { clearCookie: jest.fn() }, { ...violation(user), ...overrides });
const queued = () => mongoose.connection.db.collection(QUEUE).find({}).toArray();
/** Every queued record as last queued `ago` ms back (by default LATER: past the settle window). */
const pastSettle = (ago = LATER) =>
  mongoose.connection.db
    .collection(QUEUE)
    .updateMany({}, { $set: { requestedAt: new Date(Date.now() - ago) } });
const requests = () => seen.map((r) => [r.method, r.url]);
const waitingLines = () =>
  logger.warn.mock.calls.filter(
    ([message]) => typeof message === 'string' && message.includes('waiting for the gateway'),
  );
const until = async (check, ms = 5000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await check()) return true;
    await sleep(25);
  }
  return false;
};
/** The received request verifies as the Console signs it, for exactly what the gateway got. */
const signedFor = (received) => ({
  scope: parseSignature(received.headers[SIGNATURE])?.scope,
  who: receivedValues(received.headers).slice(0, 2),
  admin: received.headers['x-mindstone-admin-token'],
  verifies: verifiesFor(received.headers[SIGNATURE], KEY.publicKey, {
    method: received.method,
    target: received.url,
    body: received.body,
    values: receivedValues(received.headers),
  }),
});
/** The queue's own log lines (a ban's own line names its account; the queue's never do). */
const queueLines = () =>
  ['error', 'warn', 'info', 'debug']
    .flatMap((level) => logger[level].mock.calls)
    .filter(
      ([message]) => typeof message === 'string' && message.startsWith('[mindstone] Teams link'),
    );

describe('a ban ends the Teams link (Teams link: honor account bans)', () => {
  it("TR1: a banned account loses its Teams link at the ban: the account's own revoke, signed, and nothing left queued", async () => {
    const user = account();
    const errorMessage = violation(user);
    logger.warn.mockClear();
    await banViolation(requestOf(user), { clearCookie: jest.fn() }, errorMessage);
    await drainTeamsLinkRevokes();
    expect(errorMessage.ban).toBe(true);
    expect(await getLogStores(ViolationTypes.BAN).get(user.id)).toBeTruthy();
    // The ban's own pass, and the one this drain queued behind it, each send the revoke.
    const sent = requests().length;
    expect(sent).toBeGreaterThanOrEqual(1);
    expect(requests()).toEqual(Array(sent).fill(['DELETE', '/user/teams/link']));
    expect(signedFor(seen[0])).toEqual({
      scope: 'request',
      who: [user.id, 'USER'],
      admin: 'admin-token-synthetic',
      verifies: true,
    });
    // Confirmed within the settle window: kept for one more revoke, and not counted as waiting.
    expect((await queued()).map((r) => [r.userId, r.reason])).toEqual([[user.id, 'ban']]);
    expect(waitingLines()).toEqual([]);
    await pastSettle();
    seen = [];
    await drainTeamsLinkRevokes();
    expect(requests()).toEqual([['DELETE', '/user/teams/link']]);
    expect(signedFor(seen[0]).who).toEqual([user.id, 'USER']);
    expect(await queued()).toEqual([]);
  });

  it('TR2: no ban stored, no revoke: below the threshold, a soft ban, and BAN_VIOLATIONS off', async () => {
    await banOf(account(), { prev_count: 0, violation_count: 19 });
    await banOf(account(), { duration: -1 });
    await jest.isolateModulesAsync(async () => {
      process.env.BAN_VIOLATIONS = 'false';
      try {
        const user = account();
        await require('~/cache/banViolation')(
          requestOf(user),
          { clearCookie: jest.fn() },
          violation(user),
        );
      } finally {
        process.env.BAN_VIOLATIONS = 'true';
      }
    });
    await drainTeamsLinkRevokes();
    expect([requests(), await queued()]).toEqual([[], []]);
  });

  it('TR3: a banned account loses its Teams link through gateway downtime: the revoke waits, and a later pass sends it', async () => {
    const user = account();
    mode = 'down';
    await banOf(user);
    await drainTeamsLinkRevokes();
    // The gateway stays down past the settle window, and a pass then still keeps the revoke.
    await pastSettle();
    await drainTeamsLinkRevokes();
    const [record] = await queued();
    expect([record?.userId, record?.reason]).toEqual([user.id, 'ban']);
    // The record carries the ban's own end.
    const stored = await getLogStores(ViolationTypes.BAN).get(user.id);
    expect(record?.endsAt?.getTime()).toBe(stored.expiresAt);
    mode = 'ok';
    seen = [];
    await drainTeamsLinkRevokes();
    expect(requests()).toEqual([['DELETE', '/user/teams/link']]);
    expect(signedFor(seen[0]).who).toEqual([user.id, 'USER']);
    expect(await queued()).toEqual([]);
  });

  it("TR4: an answer that isn't a confirmation keeps the revoke queued: a 503 and a 404 without JSON", async () => {
    const user = account();
    mode = 'unavailable';
    await banOf(user);
    await drainTeamsLinkRevokes();
    // Past the settle window, so a confirmation would remove it at once.
    await pastSettle();
    await drainTeamsLinkRevokes();
    expect((await queued()).length).toBe(1);
    mode = 'html404';
    await drainTeamsLinkRevokes();
    expect((await queued()).length).toBe(1);
    mode = 'ok';
    await drainTeamsLinkRevokes();
    expect(await queued()).toEqual([]);
  });

  it('TR5: a banned account loses its Teams link through a Console restart: the new process sends the queued revoke at startup', async () => {
    const user = account();
    mode = 'down';
    await banOf(user);
    await drainTeamsLinkRevokes();
    expect((await queued()).length).toBe(1);
    // The restart comes after the settle window.
    await pastSettle();
    mode = 'ok';
    seen = [];
    // A new Console process: its own modules and its own connection to the same database.
    await jest.isolateModulesAsync(async () => {
      const fresh = require('mongoose');
      await fresh.connect(mongoUri);
      const restarted = require('../teamsLinkRevokes');
      try {
        expect(restarted.startTeamsLinkRevokeDrain()).toBe(true);
        const sent = await until(async () => seen.length === 1 && (await queued()).length === 0);
        expect(sent).toBe(true);
      } finally {
        restarted.stopTeamsLinkRevokeDrain();
        await sleep(100);
        await fresh.disconnect();
      }
    });
    expect(requests()).toEqual([['DELETE', '/user/teams/link']]);
    expect(signedFor(seen[0]).who).toEqual([user.id, 'USER']);
  });

  it('TR6: a queued revoke whose ban has ended is dropped unsent', async () => {
    const past = new Date(Date.now() - 1000);
    await mongoose.connection.db.collection(QUEUE).insertOne({
      userId: account().id,
      reason: 'ban',
      role: 'USER',
      endsAt: past,
      queuedAt: new Date(Date.now() - HOUR),
    });
    await drainTeamsLinkRevokes();
    expect([requests(), await queued()]).toEqual([[], []]);
  });

  it("TR7: the ban's own request doesn't wait for the gateway", async () => {
    const user = account();
    mode = 'hold';
    let timer;
    const outcome = await Promise.race([
      banOf(user).then(() => 'resolved'),
      new Promise((resolve) => {
        timer = setTimeout(() => resolve('still waiting'), 3000);
      }),
    ]);
    // Cleared, so the 3 s timer isn't left open after the run.
    clearTimeout(timer);
    expect(outcome).toBe('resolved');
    expect(await until(() => held.length === 1)).toBe(true);
    // Answered at once from here on, so the pass this drain queues isn't held too.
    mode = 'ok';
    for (const release of held.splice(0)) release();
    await drainTeamsLinkRevokes();
    // Confirmed within the settle window, so a later pass sends it once more.
    await pastSettle();
    await drainTeamsLinkRevokes();
    expect(await queued()).toEqual([]);
  });

  it("TR8: a queue that can't be written doesn't fail the ban: the revoke is tried once at once, and the failure is logged by kind", async () => {
    const user = account();
    const original = Collection.prototype.updateOne;
    jest.spyOn(Collection.prototype, 'updateOne').mockImplementation(function (...args) {
      if (this.collectionName === QUEUE) {
        return Promise.reject(new MongoNetworkError('connect ECONNREFUSED 127.0.0.1:27999'));
      }
      return original.apply(this, args);
    });
    const errorMessage = violation(user);
    // The ban itself is recorded: banViolation answers 'written', and doesn't reject.
    await expect(
      banViolation(requestOf(user), { clearCookie: jest.fn() }, errorMessage),
    ).resolves.toBe('written');
    expect(errorMessage.ban).toBe(true);
    expect(await until(() => seen.length === 1)).toBe(true);
    expect(requests()).toEqual([['DELETE', '/user/teams/link']]);
    expect(signedFor(seen[0]).who).toEqual([user.id, 'USER']);
    expect(logger.error).toHaveBeenCalledWith(
      '[mindstone] Teams link: a revoke could not be queued; it is tried once now',
      { error_type: 'MongoNetworkError' },
    );
  });

  it('TRV: a pass that leaves revokes waiting logs how many and how long the oldest has waited, never an account', async () => {
    const first = account();
    const second = account();
    mode = 'down';
    await banOf(first);
    await banOf(second);
    // The passes the two bans started, settled; then one pass, alone.
    await drainTeamsLinkRevokes();
    logger.warn.mockClear();
    await drainTeamsLinkRevokes();
    const waiting = queueLines().filter(([message]) => message.includes('waiting for the gateway'));
    expect(waiting.length).toBe(1);
    expect(waiting[0][0]).toMatch(
      /^\[mindstone\] Teams link revokes waiting for the gateway: 2; the oldest for \d+ s$/,
    );
    const logged = JSON.stringify(queueLines());
    expect([logged.includes(first.id), logged.includes(second.id)]).toEqual([false, false]);
  });

  it('TR10: a record queued again while its revoke is on its way stays for the new ban: removed only as it was read', async () => {
    const user = account();
    const before = new Date(Date.now() - LATER);
    await mongoose.connection.db.collection(QUEUE).insertOne({
      userId: user.id,
      reason: 'ban',
      role: 'USER',
      endsAt: new Date(Date.now() + HOUR),
      queuedAt: before,
      requestedAt: before,
    });
    mode = 'hold';
    const first = drainTeamsLinkRevokes();
    expect(await until(() => held.length === 1)).toBe(true);
    // A new ban on the account while the first revoke waits at the gateway.
    mode = 'ok';
    await banOf(user);
    for (const release of held.splice(0)) release();
    await first;
    await drainTeamsLinkRevokes();
    // The new ban's own revoke was sent too, and its record waits to settle.
    expect(requests().length).toBeGreaterThanOrEqual(2);
    const left = await queued();
    expect(left.length).toBe(1);
    expect(left[0].requestedAt.getTime()).toBeGreaterThan(before.getTime());
  });

  it('TR11: a gateway without its admin API enabled confirms no revoke: it stays queued, and is counted as waiting', async () => {
    const user = account();
    mode = 'adminOff';
    await banOf(user);
    await drainTeamsLinkRevokes();
    await pastSettle();
    logger.warn.mockClear();
    seen = [];
    await drainTeamsLinkRevokes();
    expect(requests()).toEqual([['DELETE', '/user/teams/link']]);
    expect((await queued()).map((r) => r.userId)).toEqual([user.id]);
    expect(waitingLines().map(([message]) => message.split(';')[0])).toEqual([
      '[mindstone] Teams link revokes waiting for the gateway: 1',
    ]);
    mode = 'ok';
    await drainTeamsLinkRevokes();
    expect(await queued()).toEqual([]);
  });

  it("TR12: a revoke confirmed after the link routes' gateway timeout, but inside the 20 s settle window, is kept and sent again", async () => {
    const user = account();
    await banOf(user);
    await drainTeamsLinkRevokes();
    // As if the ban were 1 s past the routes' timeout (16 s), then 4 s past it (19 s): a code request the
    // route was still waiting on could have been issued after this revoke, so each is kept.
    for (const past of [1_000, 4_000]) {
      await pastSettle(LINK_ROUTE_TIMEOUT_MS + past);
      seen = [];
      await drainTeamsLinkRevokes();
      expect([past, requests()]).toEqual([past, [['DELETE', '/user/teams/link']]]);
      expect([past, (await queued()).map((r) => r.userId)]).toEqual([past, [user.id]]);
    }
    await pastSettle();
    await drainTeamsLinkRevokes();
    expect(await queued()).toEqual([]);
  });

  it("TR13: a gateway that sends codes (0.3.24-beta) confirms a ban's revoke only with a 200: a 404 with no code, endpoint_not_found, user_api_disabled or admin_api_disabled keeps it queued, and a 200 with removed: 0 removes it", async () => {
    const user = account();
    health = healthAt('0.3.24-beta');
    mode = 'reply';
    const unconfirmed = [
      '{"ok":false,"error":"not found"}',
      '{"ok":false,"error":"not found","code":"endpoint_not_found"}',
      '{"ok":false,"error":"Users\' agents are not enabled on this gateway","code":"user_api_disabled"}',
      '{"ok":false,"error":"the admin API is not enabled on this gateway","code":"admin_api_disabled"}',
    ];
    reply = { status: 404, body: unconfirmed[0] };
    await banOf(user);
    await drainTeamsLinkRevokes();
    // Past the settle window, so a confirmation would remove it at once.
    await pastSettle();
    for (const body of unconfirmed) {
      reply = { status: 404, body };
      seen = [];
      await drainTeamsLinkRevokes();
      expect([body, requests()]).toEqual([body, [['DELETE', '/user/teams/link']]]);
      expect([body, (await queued()).map((r) => r.userId)]).toEqual([body, [user.id]]);
    }
    reply = { status: 200, body: '{"ok":true,"removed":0}' };
    await drainTeamsLinkRevokes();
    expect(await queued()).toEqual([]);
  });
});
