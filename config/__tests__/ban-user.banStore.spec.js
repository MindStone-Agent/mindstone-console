/**
 * The ban-user CLI against the real ban store, on an in-memory MongoDB, with BAN_VIOLATIONS on: the real
 * `banViolation`, the real ban log and the real ban check. Only the connection, the sessions step and
 * the exit are stood in for, and there is no gateway (`--no-gateway`).
 * - TU1: an account (its `_id` an ObjectId, as MongoDB returns it) gets a ban record keyed by its id as
 *   a string, and the ban check on that account then refuses.
 * - TU2: a ban the store can't write ends the script non-zero, saying the ban wasn't recorded; it never
 *   says the account is banned.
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
// The ban's sessions step, as banViolation.spec.js stands it in: this spec is about the ban record.
jest.mock('~/models', () => ({
  ...jest.requireActual('~/models'),
  deleteAllUserSessions: jest.fn().mockResolvedValue(true),
}));

const { getLogStores } = require('~/cache');
const { isUserBanned } = require('~/server/middleware/checkBan');

const EMAIL = 'banned-store@example.com';
const GATEWAY_ENV = ['MINDSTONE_GATEWAY_URL', 'MINDSTONE_GATEWAY_TOKEN', 'MINDSTONE_ADMIN_TOKEN'];

let mongoServer;
let savedEnv;
let userId;
/** The CLI's own mongoose (its module registry's), connected by the stood-in connect. */
let cliMongoose;

const portOf = (offset) => {
  const base = Number(process.env.MINDSTONE_SMOKE_PORT_BASE);
  return Number.isInteger(base) && base > 0 ? base + offset : 0;
};

/**
 * Runs the CLI in its own module registry (its own mongoose and MongoDB driver) and resolves with its
 * exit code. `before` runs in that registry first, so what it changes is what the CLI loads.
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
      } catch (error) {
        reject(error);
      }
    });
  });

beforeAll(async () => {
  savedEnv = Object.fromEntries(
    [...GATEWAY_ENV, 'BAN_VIOLATIONS'].map((name) => [name, process.env[name]]),
  );
  for (const name of GATEWAY_ENV) delete process.env[name];
  process.env.BAN_VIOLATIONS = 'true';
  // Inside an assigned range when MINDSTONE_SMOKE_PORT_BASE gives one (the base plus 58).
  mongoServer = await MongoMemoryServer.create({
    instance: { port: portOf(58) || undefined, args: ['--nounixsocket'] },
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
    ['users', 'logs'].map((name) => mongoose.connection.db.collection(name).deleteMany({})),
  );
  const _id = new mongoose.Types.ObjectId();
  await mongoose.connection.db.collection('users').insertOne({
    _id,
    email: EMAIL,
    name: 'banned',
    username: 'banned-store',
    role: 'USER',
    provider: 'local',
    emailVerified: true,
  });
  userId = _id.toString();
});

afterEach(async () => {
  process.argv = originalArgv;
  for (const listener of process.listeners('uncaughtException')) {
    if (!listeners.includes(listener)) process.off('uncaughtException', listener);
  }
  jest.restoreAllMocks();
  // The CLI's own connection, opened in its module registry.
  await cliMongoose?.disconnect();
  cliMongoose = undefined;
});

describe('the ban-user CLI and the ban store (BAN_VIOLATIONS on)', () => {
  it('TU1: an account whose id is an ObjectId gets a ban record keyed by its id as a string, and a ban check on it then refuses', async () => {
    expect(await runCli()).toBe(0);
    const record = await getLogStores(ViolationTypes.BAN).get(userId);
    expect(record?.duration).toBe(600000);
    expect(await isUserBanned(userId)).toBe(true);
  });

  it("TU2: a ban the store can't write ends the script non-zero, saying the ban wasn't recorded", async () => {
    // The store's writes fail under the CLI's own driver; its reads, and this spec's store, still answer.
    const code = await runCli(() =>
      require('~/test/banStoreDown').breakBanStore({ writes: true, reads: false }),
    );
    expect(code).toBe(1);
    const said = JSON.stringify(console.log.mock.calls);
    expect(said).toContain("The ban couldn't be recorded");
    expect(said.includes('The account is banned')).toBe(false);
    expect(await isUserBanned(userId)).toBe(false);
  });
});
