const mongoose = require('mongoose');
const { MongoMemoryServer } = require('mongodb-memory-server');
const banViolation = require('./banViolation');

// Mock deleteAllUserSessions since we're testing ban logic, not session deletion
jest.mock('~/models', () => ({
  ...jest.requireActual('~/models'),
  deleteAllUserSessions: jest.fn().mockResolvedValue(true),
}));
const mockRequestTeamsAdminsPush = jest.fn();
// The signal the Teams Admin list's sender listens to (MindStone-Agent #786), with this test listening.
require('~/server/services/MindStone/adminChangeSignal').onAdminChange((...args) =>
  mockRequestTeamsAdminsPush(...args),
);

describe('banViolation', () => {
  let mongoServer;
  let req, res, errorMessage;

  beforeAll(async () => {
    mongoServer = await MongoMemoryServer.create();
    const mongoUri = mongoServer.getUri();
    await mongoose.connect(mongoUri);
  });

  afterAll(async () => {
    await mongoose.disconnect();
    await mongoServer.stop();
  });

  beforeEach(() => {
    req = {
      ip: '127.0.0.1',
      cookies: {
        refreshToken: 'someToken',
      },
    };
    res = {
      clearCookie: jest.fn(),
    };
    errorMessage = {
      type: 'someViolation',
      user_id: new mongoose.Types.ObjectId().toString(), // Use valid ObjectId
      prev_count: 0,
      violation_count: 0,
    };
    process.env.BAN_VIOLATIONS = 'true';
    process.env.BAN_DURATION = '7200000'; // 2 hours in ms
    process.env.BAN_INTERVAL = '20';
  });

  afterEach(() => {
    jest.clearAllMocks();
  });

  it('a ban sends the Teams Admin list at once, after the ban is recorded (MindStone-Agent #786)', async () => {
    const getLogStores = require('./getLogStores');
    const banLogs = getLogStores('ban');
    // What the push would read: whether the ban is already in the ban log when it is asked for.
    let readAtPush;
    // Once only: a later ban must not leave this read running past afterAll, where the stopped store rejects it.
    mockRequestTeamsAdminsPush.mockImplementationOnce(() => {
      readAtPush = banLogs.get(errorMessage.user_id);
      return readAtPush;
    });
    errorMessage.prev_count = 19;
    errorMessage.violation_count = 20;
    await banViolation(req, res, errorMessage);
    expect(errorMessage.ban).toBe(true);
    expect(mockRequestTeamsAdminsPush).toHaveBeenCalledTimes(1);
    expect(mockRequestTeamsAdminsPush).toHaveBeenCalledWith();
    expect(await readAtPush).toMatchObject({ type: 'someViolation' });
  });

  it('no ban, no Teams Admin list push (MindStone-Agent #786)', async () => {
    errorMessage.prev_count = 1;
    errorMessage.violation_count = 2;
    await banViolation(req, res, errorMessage);
    expect(errorMessage.ban).toBeFalsy();
    expect(mockRequestTeamsAdminsPush).not.toHaveBeenCalled();
  });

  it('should not ban if BAN_VIOLATIONS are not enabled', async () => {
    process.env.BAN_VIOLATIONS = 'false';
    await banViolation(req, res, errorMessage);
    expect(errorMessage.ban).toBeFalsy();
  });

  it('should not ban if errorMessage is not provided', async () => {
    await banViolation(req, res, null);
    expect(errorMessage.ban).toBeFalsy();
  });

  it('[1/3] should ban if violation_count crosses the interval threshold: 19 -> 39', async () => {
    errorMessage.prev_count = 19;
    errorMessage.violation_count = 39;
    await banViolation(req, res, errorMessage);
    expect(errorMessage.ban).toBeTruthy();
  });

  it('[2/3] should ban if violation_count crosses the interval threshold: 19 -> 20', async () => {
    errorMessage.prev_count = 19;
    errorMessage.violation_count = 20;
    await banViolation(req, res, errorMessage);
    expect(errorMessage.ban).toBeTruthy();
  });

  const randomValueAbove = Math.floor(20 + Math.random() * 100);
  it(`[3/3] should ban if violation_count crosses the interval threshold: 19 -> ${randomValueAbove}`, async () => {
    errorMessage.prev_count = 19;
    errorMessage.violation_count = randomValueAbove;
    await banViolation(req, res, errorMessage);
    expect(errorMessage.ban).toBeTruthy();
  });

  it('should handle invalid BAN_INTERVAL and default to 20', async () => {
    process.env.BAN_INTERVAL = 'invalid';
    errorMessage.prev_count = 19;
    errorMessage.violation_count = 39;
    await banViolation(req, res, errorMessage);
    expect(errorMessage.ban).toBeTruthy();
  });

  it('should ban if BAN_DURATION is invalid as default is 2 hours', async () => {
    process.env.BAN_DURATION = 'invalid';
    errorMessage.prev_count = 19;
    errorMessage.violation_count = 39;
    await banViolation(req, res, errorMessage);
    expect(errorMessage.ban).toBeTruthy();
  });

  it('should not ban if BAN_DURATION is 0 but should clear cookies', async () => {
    process.env.BAN_DURATION = '0';
    errorMessage.prev_count = 19;
    errorMessage.violation_count = 39;
    await banViolation(req, res, errorMessage);
    expect(res.clearCookie).toHaveBeenCalledWith('refreshToken');
  });

  it('should not ban if violation_count does not change', async () => {
    errorMessage.prev_count = 0;
    errorMessage.violation_count = 0;
    await banViolation(req, res, errorMessage);
    expect(errorMessage.ban).toBeFalsy();
  });

  it('[1/2] should not ban if violation_count does not cross the interval threshold: 0 -> 19', async () => {
    errorMessage.prev_count = 0;
    errorMessage.violation_count = 19;
    await banViolation(req, res, errorMessage);
    expect(errorMessage.ban).toBeFalsy();
  });

  const randomValueUnder = Math.floor(1 + Math.random() * 19);
  it(`[2/2] should not ban if violation_count does not cross the interval threshold: 0 -> ${randomValueUnder}`, async () => {
    errorMessage.prev_count = 0;
    errorMessage.violation_count = randomValueUnder;
    await banViolation(req, res, errorMessage);
    expect(errorMessage.ban).toBeFalsy();
  });

  it('[EDGE CASE] should not ban if violation_count is lower', async () => {
    errorMessage.prev_count = 0;
    errorMessage.violation_count = -10;
    await banViolation(req, res, errorMessage);
    expect(errorMessage.ban).toBeFalsy();
  });

  it("DR1: answers 'written' once the account's ban is written, 'failed' when that write fails, and nothing when it bans no one", async () => {
    const { breakBanStore, mendBanStore, banLogRecordOf } = require('~/test/banStoreDown');
    const crossing = () => ({ ...errorMessage, prev_count: 19, violation_count: 20 });
    await expect(banViolation(req, res, crossing())).resolves.toBe('written');
    // The account's record can't be written, the address's still can: the answer is the account's.
    breakBanStore({ keys: banLogRecordOf(errorMessage.user_id), writes: true, reads: false });
    try {
      await expect(banViolation(req, res, crossing())).resolves.toBe('failed');
    } finally {
      mendBanStore();
    }
    const noThreshold = { ...errorMessage, prev_count: 1, violation_count: 2 };
    await expect(banViolation(req, res, noThreshold)).resolves.toBeUndefined();
    await expect(banViolation(req, res, { ...crossing(), duration: -1 })).resolves.toBeUndefined();
    await expect(banViolation(req, res, null)).resolves.toBeUndefined();
    // With bans off: the module reads BAN_VIOLATIONS when it loads.
    const saved = process.env.BAN_VIOLATIONS;
    process.env.BAN_VIOLATIONS = 'false';
    let bansOff;
    try {
      jest.isolateModules(() => {
        bansOff = require('./banViolation');
      });
    } finally {
      process.env.BAN_VIOLATIONS = saved;
    }
    await expect(bansOff(req, res, crossing())).resolves.toBeUndefined();
  });
});
