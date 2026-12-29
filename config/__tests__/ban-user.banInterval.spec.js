/**
 * The ban-user CLI at each configured BAN_INTERVAL, against the real ban store and the real sessions, on an
 * in-memory MongoDB, with BAN_VIOLATIONS on: the real `banViolation`, the real ban log, the real session removal
 * and the real ban check. Only the connection and the exit are stood in for, and there is no gateway
 * (`--no-gateway`).
 * - BI1 to BI4: with BAN_INTERVAL unset, 20, 21 and 100, the ban is written under the account's id, the ban check
 *   refuses the account, the account's sessions are removed (another account's stay), the script says the account
 *   is banned and for how long, and exits 0.
 * - BI5: at BAN_INTERVAL 21, a ban the store can't write ends the script non-zero, saying plainly that the ban
 *   wasn't recorded; it never says the account is banned, and the account's ban check doesn't refuse it.
 */
const mongoose = require('mongoose');
const { MongoMemoryServer } = require('mongodb-memory-server');
const { ViolationTypes } = require('librechat-data-provider');

const mockSilentExit = jest.fn();
const mockConnect = jest.fn();
jest.mock(
  '../connect',
  () =>
    (...args) =>
      mockConnect(...args),
);
jest.mock('../helpers', () => ({
  ...jest.requireActual('../helpers'),
  askQuestion: jest.fn(),
  silentExit: (...args) => mockSilentExit(...args),
}));

const { getLogStores } = require('~/cache');
const { isUserBanned } = require('~/server/middleware/checkBan');

const EMAIL = 'banned-interval@example.com';
const GATEWAY_ENV = ['MINDSTONE_GATEWAY_URL', 'MINDSTONE_GATEWAY_TOKEN', 'MINDSTONE_ADMIN_TOKEN'];
const SAVED = [...GATEWAY_ENV, 'BAN_VIOLATIONS', 'BAN_INTERVAL'];

let mongoServer;
let savedEnv;
let userId;
let otherId;
/** The CLI's own mongoose (its module registry's), connected by the stood-in connect. */
let cliMongoose;
/** The interval the CLI's own banViolation read when it loaded. */
let cliInterval;

const portOf = (offset) => {
  const base = Number(process.env.MINDSTONE_SMOKE_PORT_BASE);
  return Number.isInteger(base) && base > 0 ? base + offset : 0;
};

/**
 * Runs the CLI in its own module registry (its own mongoose, MongoDB driver and banViolation, which reads
 * BAN_INTERVAL when it loads) and resolves with its exit code. `before` runs in that registry first.
 */
const runCli = (before) =>
  new Promise((resolve, reject) => {
    let exited = false;
    const exit = (code = 0) => {
      if (!exited) {
        exited = true;
        resolve(code);
      }
    };
    mockSilentExit.mockImplementation(exit);
    jest.spyOn(process, 'exit').mockImplementation(exit);
    mockConnect.mockImplementation(async () => {
      cliMongoose = require('mongoose');
      await cliMongoose.connect(mongoServer.getUri());
    });
    jest.isolateModules(() => {
      try {
        before?.();
        require('../ban-user');
        cliInterval = require('~/cache/banViolation').banInterval;
      } catch (error) {
        reject(error);
      }
    });
  });

/** Sets BAN_INTERVAL for the next run, or removes it (undefined). */
const useBanInterval = (value) => {
  if (value === undefined) delete process.env.BAN_INTERVAL;
  else process.env.BAN_INTERVAL = value;
};

const sessionsOf = (id) =>
  mongoose.connection.db
    .collection('sessions')
    .countDocuments({ user: new mongoose.Types.ObjectId(id) });

beforeAll(async () => {
  savedEnv = Object.fromEntries(SAVED.map((name) => [name, process.env[name]]));
  for (const name of GATEWAY_ENV) delete process.env[name];
  process.env.BAN_VIOLATIONS = 'true';
  // Inside an assigned range when MINDSTONE_SMOKE_PORT_BASE gives one (the base plus 59).
  mongoServer = await MongoMemoryServer.create({
    instance: { port: portOf(59) || undefined, args: ['--nounixsocket'] },
  });
  await mongoose.connect(mongoServer.getUri());
});

afterAll(async () => {
  await mongoose.disconnect();
  await mongoServer?.stop();
  for (const [name, value] of Object.entries(savedEnv)) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
});

const originalArgv = process.argv;
const listeners = process.listeners('uncaughtException');

beforeEach(async () => {
  process.argv = ['node', 'ban-user.js', EMAIL, '600000', '--no-gateway'];
  jest.spyOn(console, 'log').mockImplementation(() => undefined);
  jest.spyOn(console, 'error').mockImplementation(() => undefined);
  await Promise.all(
    ['users', 'logs', 'sessions'].map((name) =>
      mongoose.connection.db.collection(name).deleteMany({}),
    ),
  );
  const _id = new mongoose.Types.ObjectId();
  const other = new mongoose.Types.ObjectId();
  await mongoose.connection.db.collection('users').insertMany([
    {
      _id,
      email: EMAIL,
      name: 'banned',
      username: 'banned-interval',
      role: 'USER',
      provider: 'local',
      emailVerified: true,
    },
    {
      _id: other,
      email: 'other-interval@example.com',
      name: 'other',
      username: 'other-interval',
      role: 'USER',
      provider: 'local',
      emailVerified: true,
    },
  ]);
  const expiration = new Date(Date.now() + 3_600_000);
  await mongoose.connection.db.collection('sessions').insertMany([
    { user: _id, refreshTokenHash: 'banned-session-1', expiration },
    { user: _id, refreshTokenHash: 'banned-session-2', expiration },
    { user: other, refreshTokenHash: 'other-session', expiration },
  ]);
  userId = _id.toString();
  otherId = other.toString();
});

afterEach(async () => {
  process.argv = originalArgv;
  for (const listener of process.listeners('uncaughtException')) {
    if (!listeners.includes(listener)) process.off('uncaughtException', listener);
  }
  jest.restoreAllMocks();
  await cliMongoose?.disconnect();
  cliMongoose = undefined;
  // Last, after the cleanup: nothing (a .env file read by the CLI's dotenv, say) gave the CLI gateway settings,
  // so no gateway was reached.
  expect(GATEWAY_ENV.filter((name) => process.env[name] !== undefined)).toEqual([]);
});

describe('the ban-user CLI at each BAN_INTERVAL (BAN_VIOLATIONS on)', () => {
  /** The run at `interval` (what the CLI's banViolation must have read): the ban written, and so on. */
  const banned = async (interval) => {
    expect(await sessionsOf(userId)).toBe(2);
    expect(await runCli()).toBe(0);
    expect(cliInterval).toBe(interval);
    const record = await getLogStores(ViolationTypes.BAN).get(userId);
    expect(record?.duration).toBe(600000);
    expect(await isUserBanned(userId)).toBe(true);
    expect(await sessionsOf(userId)).toBe(0);
    expect(await sessionsOf(otherId)).toBe(1);
    const said = JSON.stringify(console.log.mock.calls);
    expect(said).toContain(
      'The account is banned for 10 minutes, and no Teams link was removed (--no-gateway).',
    );
  };

  it('BI1: BAN_INTERVAL unset: the ban is written, the account refused, its sessions removed, and the script says so and exits 0', async () => {
    useBanInterval(undefined);
    await banned(20);
    // Still unset after the run (a .env file can't have set it for the CLI).
    expect(process.env.BAN_INTERVAL).toBeUndefined();
  });

  it('BI2: BAN_INTERVAL 20: the ban is written, the account refused, its sessions removed, and the script says so and exits 0', async () => {
    useBanInterval('20');
    await banned(20);
  });

  it('BI3: BAN_INTERVAL 21: the ban is written, the account refused, its sessions removed, and the script says so and exits 0', async () => {
    useBanInterval('21');
    await banned(21);
  });

  it('BI4: BAN_INTERVAL 100: the ban is written, the account refused, its sessions removed, and the script says so and exits 0', async () => {
    useBanInterval('100');
    await banned(100);
  });

  it("BI5: BAN_INTERVAL 21 and a ban store that can't be written: the script says plainly the ban wasn't recorded and exits non-zero", async () => {
    useBanInterval('21');
    // The store's writes fail under the CLI's own driver; its reads, and this spec's store, still answer.
    const code = await runCli(() =>
      require('~/test/banStoreDown').breakBanStore({ writes: true, reads: false }),
    );
    expect(code).toBe(1);
    const said = JSON.stringify(console.log.mock.calls);
    expect(said).toContain("The ban couldn't be recorded");
    expect(said).toContain(
      'No ban was recorded, so the account keeps its Console access; no Teams link was removed (--no-gateway).',
    );
    expect(said.includes('The account is banned')).toBe(false);
    expect(await isUserBanned(userId)).toBe(false);
  });
});
