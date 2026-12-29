const mockBanCacheGet = jest.fn().mockResolvedValue(undefined);
const mockBanCacheSet = jest.fn().mockResolvedValue(undefined);

jest.mock('keyv', () => ({
  Keyv: jest.fn().mockImplementation(() => ({
    get: mockBanCacheGet,
    set: mockBanCacheSet,
  })),
}));

const mockBanLogsGet = jest.fn().mockResolvedValue(undefined);
const mockBanLogsDelete = jest.fn().mockResolvedValue(true);
const mockBanLogs = {
  get: mockBanLogsGet,
  delete: mockBanLogsDelete,
  opts: { ttl: 7200000 },
};

jest.mock('~/cache', () => ({
  getLogStores: jest.fn(() => mockBanLogs),
}));

jest.mock('@librechat/data-schemas', () => ({
  logger: {
    info: jest.fn(),
    warn: jest.fn(),
    debug: jest.fn(),
    error: jest.fn(),
  },
}));

jest.mock('@librechat/api', () => ({
  isEnabled: (value) => {
    if (typeof value === 'boolean') {
      return value;
    }
    if (typeof value === 'string') {
      return value.toLowerCase().trim() === 'true';
    }
    return false;
  },
  keyvMongo: {},
  createBanStore: jest.fn(() => ({ get: mockBanCacheGet, set: mockBanCacheSet })),
  removePorts: jest.fn((req) => req.ip),
  describeBanStoreError: (error) => ({ error_type: error?.name ?? typeof error }),
  redirectToAuthFailure: (res, { clientDomain, authFailedError }) =>
    res.redirect(`${clientDomain}/login?redirect=false&error=${authFailedError}`),
}));

jest.mock('~/models', () => ({
  findUser: jest.fn(),
}));

jest.mock('~/server/middleware/denyRequest', () => jest.fn().mockResolvedValue(undefined));

jest.mock('ua-parser-js', () => jest.fn(() => ({ browser: { name: 'Chrome' } })));

const checkBan = require('~/server/middleware/checkBan');
const { logger } = require('@librechat/data-schemas');
const { ViolationTypes } = require('librechat-data-provider');
const { findUser } = require('~/models');
const denyRequest = require('~/server/middleware/denyRequest');
const uap = require('ua-parser-js');

const createReq = (overrides = {}) => ({
  ip: '192.168.1.1',
  user: { id: 'user123' },
  method: 'GET',
  headers: { 'user-agent': 'Mozilla/5.0' },
  body: {},
  baseUrl: '/api',
  originalUrl: '/api/test',
  ...overrides,
});

const createRes = () => ({
  removeHeader: jest.fn(),
  status: jest.fn().mockReturnThis(),
  json: jest.fn().mockReturnThis(),
  redirect: jest.fn().mockReturnThis(),
});

describe('checkBan middleware', () => {
  let originalEnv;

  beforeEach(() => {
    originalEnv = { ...process.env };
    process.env.BAN_VIOLATIONS = 'true';
    delete process.env.USE_REDIS;
    mockBanLogs.opts.ttl = 7200000;
  });

  afterEach(() => {
    process.env = originalEnv;
    jest.clearAllMocks();
  });

  describe('early exits', () => {
    it('calls next() when BAN_VIOLATIONS is disabled', async () => {
      process.env.BAN_VIOLATIONS = 'false';
      const next = jest.fn();

      await checkBan(createReq(), createRes(), next);

      expect(next).toHaveBeenCalledWith();
      expect(mockBanCacheGet).not.toHaveBeenCalled();
    });

    it('calls next() when BAN_VIOLATIONS is unset', async () => {
      delete process.env.BAN_VIOLATIONS;
      const next = jest.fn();

      await checkBan(createReq(), createRes(), next);

      expect(next).toHaveBeenCalledWith();
    });

    it('calls next() when neither userId nor IP is available', async () => {
      const next = jest.fn();
      const req = createReq({ ip: null, user: null });

      await checkBan(req, createRes(), next);

      expect(next).toHaveBeenCalledWith();
    });

    it('calls next() when ban duration is <= 0', async () => {
      mockBanLogs.opts.ttl = 0;
      const next = jest.fn();

      await checkBan(createReq(), createRes(), next);

      expect(next).toHaveBeenCalledWith();
    });

    it('calls next() when no ban exists in cache or DB', async () => {
      const next = jest.fn();

      await checkBan(createReq(), createRes(), next);

      expect(next).toHaveBeenCalledWith();
      expect(mockBanCacheGet).toHaveBeenCalled();
      expect(mockBanLogsGet).toHaveBeenCalled();
    });
  });

  describe('cache hit path', () => {
    it('returns 403 when IP ban is cached', async () => {
      mockBanCacheGet.mockResolvedValueOnce({ expiresAt: Date.now() + 60000 });
      const next = jest.fn();
      const req = createReq();
      const res = createRes();

      await checkBan(req, res, next);

      expect(next).not.toHaveBeenCalled();
      expect(req.banned).toBe(true);
      expect(res.status).toHaveBeenCalledWith(403);
    });

    it('redirects instead of sending JSON when the ban hits an OAuth navigation', async () => {
      process.env.DOMAIN_CLIENT = 'http://client.test';
      mockBanCacheGet.mockResolvedValueOnce({ expiresAt: Date.now() + 60000 });
      const next = jest.fn();
      const req = createReq({
        isOAuthNavigation: true,
        baseUrl: '/oauth',
        originalUrl: '/oauth/openid/callback',
      });
      const res = createRes();

      await checkBan(req, res, next);

      expect(req.banned).toBe(true);
      expect(res.json).not.toHaveBeenCalled();
      expect(res.redirect).toHaveBeenCalledWith(
        'http://client.test/login?redirect=false&error=auth_banned',
      );
    });

    it('returns 403 when user ban is cached (IP miss)', async () => {
      mockBanCacheGet
        .mockResolvedValueOnce(undefined)
        .mockResolvedValueOnce({ expiresAt: Date.now() + 60000 });
      const next = jest.fn();
      const req = createReq();
      const res = createRes();

      await checkBan(req, res, next);

      expect(next).not.toHaveBeenCalled();
      expect(req.banned).toBe(true);
      expect(res.status).toHaveBeenCalledWith(403);
    });

    it('does not query banLogs when cache hit occurs', async () => {
      mockBanCacheGet.mockResolvedValueOnce({ expiresAt: Date.now() + 60000 });

      await checkBan(createReq(), createRes(), jest.fn());

      expect(mockBanLogsGet).not.toHaveBeenCalled();
    });

    it.each(['/api/agents/chat/stream/stream-123', '/api/agents/chat/status/conversation-1'])(
      'returns JSON for a banned browser GET without a request body: %s',
      async (originalUrl) => {
        mockBanCacheGet.mockResolvedValueOnce({ expiresAt: Date.now() + 60000 });
        const req = createReq({
          body: undefined,
          baseUrl: '/api/agents',
          originalUrl,
        });
        const res = createRes();

        await checkBan(req, res, jest.fn());

        expect(res.status).toHaveBeenCalledWith(403);
        expect(res.json).toHaveBeenCalledWith({
          message: 'Your account has been temporarily banned due to violations of our service.',
        });
        expect(denyRequest).not.toHaveBeenCalled();
      },
    );

    it('preserves SSE denial for a banned browser interactive chat request', async () => {
      mockBanCacheGet.mockResolvedValueOnce({ expiresAt: Date.now() + 60000 });
      const req = createReq({
        method: 'POST',
        baseUrl: '/api/agents',
        originalUrl: '/api/agents/chat/agents',
      });
      const res = createRes();

      await checkBan(req, res, jest.fn());

      expect(denyRequest).toHaveBeenCalledWith(req, res, { type: ViolationTypes.BAN });
      expect(res.status).not.toHaveBeenCalled();
    });

    it.each(['active', 'status', 'stream'])(
      'preserves SSE denial when a custom endpoint uses the POST-only name %s',
      async (endpoint) => {
        mockBanCacheGet.mockResolvedValueOnce({ expiresAt: Date.now() + 60000 });
        const req = createReq({
          method: 'POST',
          baseUrl: '/api/agents',
          originalUrl: `/api/agents/chat/${endpoint}`,
        });
        const res = createRes();

        await checkBan(req, res, jest.fn());

        expect(denyRequest).toHaveBeenCalledWith(req, res, { type: ViolationTypes.BAN });
        expect(res.status).not.toHaveBeenCalled();
      },
    );

    it('returns JSON for a bodyless browser POST to an interactive chat path', async () => {
      mockBanCacheGet.mockResolvedValueOnce({ expiresAt: Date.now() + 60000 });
      const req = createReq({
        body: undefined,
        method: 'POST',
        baseUrl: '/api/agents',
        originalUrl: '/api/agents/chat/agents',
      });
      const res = createRes();

      await checkBan(req, res, jest.fn());

      expect(res.status).toHaveBeenCalledWith(403);
      expect(denyRequest).not.toHaveBeenCalled();
    });

    it.each(['abort', 'Abort', 'STEER', 'sTeEr'])(
      'returns JSON for a banned browser agent control request: %s',
      async (route) => {
        mockBanCacheGet.mockResolvedValueOnce({ expiresAt: Date.now() + 60000 });
        const req = createReq({
          method: 'POST',
          baseUrl: '/api/agents',
          originalUrl: `/api/agents/chat/${route}`,
        });
        const res = createRes();

        await checkBan(req, res, jest.fn());

        expect(res.status).toHaveBeenCalledWith(403);
        expect(denyRequest).not.toHaveBeenCalled();
      },
    );

    it('keeps non-browser agent chat denial as JSON', async () => {
      uap.mockReturnValueOnce({ browser: {} });
      mockBanCacheGet.mockResolvedValueOnce({ expiresAt: Date.now() + 60000 });
      const req = createReq({
        method: 'POST',
        baseUrl: '/api/agents',
        originalUrl: '/api/agents/chat/agents',
      });
      const res = createRes();

      await checkBan(req, res, jest.fn());

      expect(res.status).toHaveBeenCalledWith(403);
      expect(denyRequest).not.toHaveBeenCalled();
    });
  });

  describe('active ban (positive timeLeft)', () => {
    it('caches ban with correct TTL and returns 403', async () => {
      const expiresAt = Date.now() + 3600000;
      const banRecord = { expiresAt, type: 'ban', violation_count: 3 };
      const userRecord = { expiresAt: expiresAt - 60000, type: 'ban', violation_count: 4 };
      mockBanLogsGet.mockResolvedValueOnce(banRecord).mockResolvedValueOnce(userRecord);
      const next = jest.fn();
      const req = createReq();
      const res = createRes();

      await checkBan(req, res, next);

      expect(next).not.toHaveBeenCalled();
      expect(req.banned).toBe(true);
      expect(res.status).toHaveBeenCalledWith(403);
      expect(mockBanCacheSet).toHaveBeenCalledTimes(2);

      const [ipCacheCall, userCacheCall] = mockBanCacheSet.mock.calls;
      expect(ipCacheCall[0]).toBe('ip:192.168.1.1');
      expect(ipCacheCall[1]).toBe(banRecord);
      expect(ipCacheCall[2]).toBeGreaterThan(3540000);
      expect(ipCacheCall[2]).toBeLessThanOrEqual(3600000);

      expect(userCacheCall[0]).toBe('user:user123');
      expect(userCacheCall[1]).toBe(userRecord);
      expect(userCacheCall[2]).toBeLessThanOrEqual(3540000);
    });

    it("caches an IP's ban only under the IP, never under the account", async () => {
      const banRecord = { expiresAt: Date.now() + 3600000, type: 'ban' };
      mockBanLogsGet.mockResolvedValueOnce(banRecord).mockResolvedValueOnce(undefined);

      await checkBan(createReq(), createRes(), jest.fn());

      expect(mockBanCacheSet.mock.calls.map(([key]) => key)).toEqual(['ip:192.168.1.1']);
    });

    it("caches an account's ban only under the account, never under the caller's IP", async () => {
      const banRecord = { expiresAt: Date.now() + 3600000, type: 'ban' };
      mockBanLogsGet.mockResolvedValueOnce(undefined).mockResolvedValueOnce(banRecord);

      await checkBan(createReq(), createRes(), jest.fn());

      expect(mockBanCacheSet.mock.calls.map(([key]) => key)).toEqual(['user:user123']);
    });

    it('keys an IP and an account apart in the cache, whatever their text', async () => {
      const banRecord = { expiresAt: Date.now() + 3600000, type: 'ban' };
      mockBanLogsGet.mockResolvedValueOnce(banRecord).mockResolvedValueOnce(undefined);

      await checkBan(createReq({ ip: 'user123' }), createRes(), jest.fn());

      expect(mockBanCacheGet.mock.calls).toEqual([['ip:user123'], ['user:user123']]);
      expect(mockBanCacheSet.mock.calls.map(([key]) => key)).toEqual(['ip:user123']);
    });

    it('caches only IP when no userId is present', async () => {
      const expiresAt = Date.now() + 3600000;
      mockBanLogsGet.mockResolvedValueOnce({ expiresAt, type: 'ban' });
      const req = createReq({ user: null });

      await checkBan(req, createRes(), jest.fn());

      expect(mockBanCacheSet).toHaveBeenCalledTimes(1);
      expect(mockBanCacheSet).toHaveBeenCalledWith(
        'ip:192.168.1.1',
        expect.any(Object),
        expect.any(Number),
      );
    });
  });

  describe('expired ban cleanup', () => {
    it('cleans up and calls next() for expired user-key ban', async () => {
      const expiresAt = Date.now() - 1000;
      mockBanLogsGet
        .mockResolvedValueOnce(undefined)
        .mockResolvedValueOnce({ expiresAt, type: 'ban' });
      const next = jest.fn();
      const req = createReq();

      await checkBan(req, createRes(), next);

      expect(next).toHaveBeenCalledWith();
      expect(req.banned).toBeUndefined();
      expect(mockBanLogsDelete).toHaveBeenCalledWith('user123');
      expect(mockBanCacheSet).not.toHaveBeenCalled();
    });

    it('cleans up and calls next() for expired IP-only ban (Finding 1 regression)', async () => {
      const expiresAt = Date.now() - 1000;
      mockBanLogsGet.mockResolvedValueOnce({ expiresAt, type: 'ban' });
      const next = jest.fn();
      const req = createReq({ user: null });

      await checkBan(req, createRes(), next);

      expect(next).toHaveBeenCalledWith();
      expect(req.banned).toBeUndefined();
      expect(mockBanLogsDelete).toHaveBeenCalledWith('192.168.1.1');
      expect(mockBanCacheSet).not.toHaveBeenCalled();
    });

    it('cleans up both IP and user bans when both are expired', async () => {
      const expiresAt = Date.now() - 1000;
      mockBanLogsGet
        .mockResolvedValueOnce({ expiresAt, type: 'ban' })
        .mockResolvedValueOnce({ expiresAt, type: 'ban' });
      const next = jest.fn();

      await checkBan(createReq(), createRes(), next);

      expect(next).toHaveBeenCalledWith();
      expect(mockBanLogsDelete).toHaveBeenCalledTimes(2);
      expect(mockBanLogsDelete).toHaveBeenCalledWith('192.168.1.1');
      expect(mockBanLogsDelete).toHaveBeenCalledWith('user123');
    });

    it('does not write to banCache when ban is expired', async () => {
      const expiresAt = Date.now() - 60000;
      mockBanLogsGet.mockResolvedValueOnce({ expiresAt, type: 'ban' });

      await checkBan(createReq({ user: null }), createRes(), jest.fn());

      expect(mockBanCacheSet).not.toHaveBeenCalled();
    });
  });

  describe('Redis key paths (Finding 2 regression)', () => {
    beforeEach(() => {
      process.env.USE_REDIS = 'true';
    });

    it('uses cache-prefixed keys for banCache.get', async () => {
      await checkBan(createReq(), createRes(), jest.fn());

      expect(mockBanCacheGet).toHaveBeenCalledWith('ban_cache:ip:192.168.1.1');
      expect(mockBanCacheGet).toHaveBeenCalledWith('ban_cache:user:user123');
    });

    it('uses raw keys (not cache-prefixed) for banLogs.delete on cleanup', async () => {
      const expiresAt = Date.now() - 1000;
      mockBanLogsGet
        .mockResolvedValueOnce({ expiresAt, type: 'ban' })
        .mockResolvedValueOnce({ expiresAt, type: 'ban' });

      await checkBan(createReq(), createRes(), jest.fn());

      expect(mockBanLogsDelete).toHaveBeenCalledWith('192.168.1.1');
      expect(mockBanLogsDelete).toHaveBeenCalledWith('user123');
      for (const call of mockBanLogsDelete.mock.calls) {
        expect(call[0]).not.toMatch(/^ban_cache:/);
      }
    });

    it('uses cache-prefixed keys for banCache.set on active ban', async () => {
      const expiresAt = Date.now() + 3600000;
      mockBanLogsGet
        .mockResolvedValueOnce({ expiresAt, type: 'ban' })
        .mockResolvedValueOnce({ expiresAt, type: 'ban' });

      await checkBan(createReq(), createRes(), jest.fn());

      expect(mockBanCacheSet).toHaveBeenCalledWith(
        'ban_cache:ip:192.168.1.1',
        expect.any(Object),
        expect.any(Number),
      );
      expect(mockBanCacheSet).toHaveBeenCalledWith(
        'ban_cache:user:user123',
        expect.any(Object),
        expect.any(Number),
      );
    });
  });

  describe('missing expiresAt guard (Finding 5)', () => {
    it('returns 403 without caching when expiresAt is missing', async () => {
      mockBanLogsGet.mockResolvedValueOnce({ type: 'ban' });
      const next = jest.fn();
      const req = createReq();
      const res = createRes();

      await checkBan(req, res, next);

      expect(next).not.toHaveBeenCalled();
      expect(req.banned).toBe(true);
      expect(res.status).toHaveBeenCalledWith(403);
      expect(mockBanCacheSet).not.toHaveBeenCalled();
    });

    it('returns 403 without caching when expiresAt is NaN-producing', async () => {
      mockBanLogsGet.mockResolvedValueOnce({ type: 'ban', expiresAt: 'not-a-number' });
      const next = jest.fn();
      const res = createRes();

      await checkBan(createReq(), res, next);

      expect(next).not.toHaveBeenCalled();
      expect(res.status).toHaveBeenCalledWith(403);
      expect(mockBanCacheSet).not.toHaveBeenCalled();
    });

    it('returns 403 without caching when expiresAt is null', async () => {
      mockBanLogsGet.mockResolvedValueOnce({ type: 'ban', expiresAt: null });
      const next = jest.fn();
      const res = createRes();

      await checkBan(createReq(), res, next);

      expect(next).not.toHaveBeenCalled();
      expect(res.status).toHaveBeenCalledWith(403);
      expect(mockBanCacheSet).not.toHaveBeenCalled();
    });
  });

  describe('cache write error handling (Finding 4)', () => {
    it('still returns 403 when banCache.set rejects', async () => {
      const expiresAt = Date.now() + 3600000;
      mockBanLogsGet.mockResolvedValueOnce({ expiresAt, type: 'ban' });
      mockBanCacheSet.mockRejectedValue(new Error('MongoDB write failure'));
      const next = jest.fn();
      const req = createReq();
      const res = createRes();

      await checkBan(req, res, next);

      expect(next).not.toHaveBeenCalled();
      expect(req.banned).toBe(true);
      expect(res.status).toHaveBeenCalledWith(403);
    });

    it('logs a warning when banCache.set fails', async () => {
      const expiresAt = Date.now() + 3600000;
      mockBanLogsGet.mockResolvedValueOnce({ expiresAt, type: 'ban' });
      mockBanCacheSet.mockRejectedValue(new Error('write failed'));

      await checkBan(createReq(), createRes(), jest.fn());

      expect(logger.warn).toHaveBeenCalledWith('[checkBan] Failed to write ban cache:', {
        error_type: 'Error',
      });
    });
  });

  describe('user lookup by email', () => {
    it('resolves userId from email when not on request', async () => {
      const req = createReq({ user: null, body: { email: 'test@example.com' } });
      findUser.mockResolvedValueOnce({ _id: 'resolved-user-id' });
      const expiresAt = Date.now() + 3600000;
      mockBanLogsGet
        .mockResolvedValueOnce(undefined)
        .mockResolvedValueOnce({ expiresAt, type: 'ban' });

      await checkBan(req, createRes(), jest.fn());

      expect(findUser).toHaveBeenCalledWith({ email: 'test@example.com' }, '_id');
      expect(req.banned).toBe(true);
    });

    it('continues with IP-only check when email lookup finds no user', async () => {
      const req = createReq({ user: null, body: { email: 'unknown@example.com' } });
      findUser.mockResolvedValueOnce(null);
      const next = jest.fn();

      await checkBan(req, createRes(), next);

      expect(next).toHaveBeenCalledWith();
    });

    it('reads the account keys for an address with no account, and a ban there bans nothing', async () => {
      const req = createReq({ user: null, body: { email: 'unknown@example.com' } });
      findUser.mockResolvedValueOnce(null);
      mockBanCacheGet
        .mockResolvedValueOnce(undefined)
        .mockResolvedValueOnce({ expiresAt: Date.now() + 60000 });
      mockBanLogsGet
        .mockResolvedValueOnce(undefined)
        .mockResolvedValueOnce({ expiresAt: Date.now() + 60000 });
      const next = jest.fn();

      await checkBan(req, createRes(), next);

      expect(mockBanCacheGet.mock.calls).toEqual([
        ['ip:192.168.1.1'],
        ['user:000000000000000000000000'],
      ]);
      expect(mockBanLogsGet.mock.calls).toEqual([['192.168.1.1'], ['000000000000000000000000']]);
      expect(mockBanCacheSet).not.toHaveBeenCalled();
      expect(next).toHaveBeenCalledWith();
      expect(req.banned).toBeUndefined();
    });

    it.each([
      ['an array', ['test@example.com']],
      ['an object', { $ne: null }],
      ['a number', 12345],
    ])('looks nothing up for %s, and still checks the IP', async (_label, email) => {
      const req = createReq({ user: null, body: { email } });
      mockBanLogsGet.mockResolvedValueOnce({ expiresAt: Date.now() + 60000 });
      const res = createRes();

      await checkBan(req, res, jest.fn());

      expect(findUser).not.toHaveBeenCalled();
      expect(mockBanCacheGet.mock.calls).toEqual([['ip:192.168.1.1']]);
      expect(mockBanLogsGet.mock.calls).toEqual([['192.168.1.1']]);
      expect(res.status).toHaveBeenCalledWith(403);
    });
  });

  describe('error handling', () => {
    it('calls next(error) when an unexpected error occurs', async () => {
      mockBanCacheGet.mockRejectedValueOnce(new Error('connection lost'));
      const next = jest.fn();

      await checkBan(createReq(), createRes(), next);

      expect(next).toHaveBeenCalledWith(expect.any(Error));
      expect(logger.error).toHaveBeenCalled();
    });
  });
});

/**
 * MindStone-Agent #786: the Teams Admin list leaves out a banned account by isUserBanned, which must give
 * exactly checkBan's answer for that account's user id, and change nothing.
 */
describe('isUserBanned (MindStone-Agent #786)', () => {
  const { isUserBanned } = require('~/server/middleware/checkBan');
  let originalEnv;
  const USER = 'user123';

  beforeEach(() => {
    originalEnv = { ...process.env };
    process.env.BAN_VIOLATIONS = 'true';
    delete process.env.USE_REDIS;
    mockBanLogs.opts.ttl = 7200000;
  });

  afterEach(() => {
    process.env = originalEnv;
    jest.clearAllMocks();
    mockBanCacheGet.mockReset().mockResolvedValue(undefined);
    mockBanLogsGet.mockReset().mockResolvedValue(undefined);
  });

  /** What checkBan decides for a request from this account with no IP: banned or not. */
  async function checkBanSays() {
    const req = createReq({ ip: undefined, user: { id: USER } });
    const next = jest.fn();
    await checkBan(req, createRes(), next);
    return req.banned === true;
  }

  const cases = [
    [
      'bans off, with a ban recorded',
      { env: 'false', log: { expiresAt: Date.now() + 60_000 } },
      false,
    ],
    ['nothing recorded', {}, false],
    ['the ban cache holds it', { cache: { expiresAt: Date.now() + 60_000 } }, true],
    ['the ban log holds one still running', { log: { expiresAt: Date.now() + 60_000 } }, true],
    ['the ban log holds one that ran out', { log: { expiresAt: Date.now() - 1 } }, false],
    ['the ban log holds one with no end', { log: { type: 'concurrent' } }, true],
    ['bans last no time at all', { ttl: 0, log: { expiresAt: Date.now() + 60_000 } }, false],
  ];

  it.each(cases)('%s: the same answer as checkBan', async (_name, setup, banned) => {
    if (setup.env) process.env.BAN_VIOLATIONS = setup.env;
    if (setup.ttl !== undefined) mockBanLogs.opts.ttl = setup.ttl;
    // The ban cache keys an account's ban as `user:<id>` (console #326); the ban log keeps the raw id.
    const answer = (value, at) => async (key) => (key === at ? value : undefined);
    mockBanCacheGet.mockImplementation(answer(setup.cache, `user:${USER}`));
    mockBanLogsGet.mockImplementation(answer(setup.log, USER));
    expect(await isUserBanned(USER)).toBe(banned);
    mockBanCacheSet.mockClear();
    mockBanLogsDelete.mockClear();
    // isUserBanned wrote nothing; checkBan, run after it, agrees.
    expect(await checkBanSays()).toBe(banned);
  });

  it('reads the ban cache under its Redis key with Redis on, and writes or deletes nothing', async () => {
    process.env.USE_REDIS = 'true';
    mockBanLogsGet.mockResolvedValue({ expiresAt: Date.now() - 1 });
    expect(await isUserBanned(USER)).toBe(false);
    expect(mockBanCacheGet).toHaveBeenCalledWith(`ban_cache:user:${USER}`);
    expect(mockBanCacheSet).not.toHaveBeenCalled();
    expect(mockBanLogsDelete).not.toHaveBeenCalled();
  });

  it('a ban store that cannot be read raises, from the ban cache or the ban log, never "not banned" (console #376, #378)', async () => {
    const storeDown = Object.assign(new Error('The ban store could not be read or written'), {
      name: 'BanStoreError',
    });
    // The caught error compared by value: a call that answers false instead fails on toBe, an assertion.
    mockBanCacheGet.mockRejectedValueOnce(storeDown);
    expect(await isUserBanned(USER).catch((error) => error)).toBe(storeDown);
    expect(mockBanLogsGet).not.toHaveBeenCalled();
    // The cache answers (nothing cached); the ban log can't be read.
    mockBanLogsGet.mockRejectedValueOnce(storeDown);
    expect(await isUserBanned(USER).catch((error) => error)).toBe(storeDown);
    expect(mockBanLogsGet).toHaveBeenCalledWith(USER);
  });
});
