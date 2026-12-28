/**
 * Sign-in, refresh and token routes with the ban store failing (console #378).
 *
 * Every ban read on these routes treats a store that can't be read as an error: the request is
 * refused, no session, cookie or token is written, and the request is answered. A ban write that
 * fails is logged and the request goes on as before. With the store working, an ordinary account
 * and a banned account are answered as before.
 *
 * Runs the real auth router (`/api/auth`), the real password-change router (`/api/user/password`),
 * the real `checkBan`, the shared account ban read (#345), the sign-in and token doors (#316), the
 * real passport strategies, controllers and models, and the real ban stores on an in-memory MongoDB,
 * with the app's error controller last as production mounts it. The store fails under the real
 * store client (`api/test/banStoreDown.js`). Only the app config and sending e-mail are stubbed.
 */
process.env.LOGIN_MAX = '100000';
process.env.LOGIN_VIOLATION_SCORE = '0';
process.env.RESET_PASSWORD_MAX = '100000';
process.env.RESET_PASSWORD_VIOLATION_SCORE = '0';
process.env.TWO_FACTOR_TEMP_MAX = '100000';
process.env.TWO_FACTOR_TEMP_VIOLATION_SCORE = '0';
process.env.DOMAIN_CLIENT = 'http://client.example';
process.env.DOMAIN_SERVER = 'http://server.example';
process.env.ALLOW_PASSWORD_RESET = 'true';
process.env.EMAIL_SERVICE = 'test';
process.env.EMAIL_USERNAME = 'test';
process.env.EMAIL_PASSWORD = 'test';
process.env.EMAIL_FROM = 'noreply@example.com';

const express = require('express');
const jwt = require('jsonwebtoken');
const bcrypt = require('bcryptjs');
const passport = require('passport');
const request = require('supertest');
const mongoose = require('mongoose');
const { MongoMemoryServer } = require('mongodb-memory-server');
const { ViolationTypes } = require('librechat-data-provider');

jest.mock('~/server/services/Config', () => ({
  ...jest.requireActual('~/server/services/Config'),
  getAppConfig: jest.fn().mockResolvedValue({ fileStrategy: 'local', balance: { enabled: false } }),
}));
jest.mock('~/server/utils/sendEmail', () => jest.fn().mockResolvedValue({}));
jest.mock('~/server/middleware/roles/capabilities', () => ({
  ...jest.requireActual('~/server/middleware/roles/capabilities'),
  hasCapability: jest.fn().mockResolvedValue(true),
  requireCapability: () => (_req, _res, next) => next(),
}));

const { logger } = require('@librechat/data-schemas');
const { ErrorController, preAuthTenantMiddleware } = require('@librechat/api');
const { getLogStores } = require('~/cache');
const banViolation = require('~/cache/banViolation');
const { jwtLogin, passportLogin } = require('~/strategies');
const { generateTOTP, generateBackupCodes } = require('~/server/services/twoFactorService');
const { User, Session } = require('~/db/models');
const {
  breakBanStore,
  mendBanStore,
  banLogRecordOf,
  banCacheRecords,
  ipLogRecordOf,
  ipCacheRecordOf,
  afterFirstRead,
  storeDetailsLogged,
} = require('~/test/banStoreDown');

const BROWSER_UA = 'Mozilla/5.0 (Macintosh) TestBrowser/1.0';
const ROW_IP = '198.51.100.9';
const PASSWORD = 'correct horse battery staple 1';
const TOTP_SECRET = 'JBSWY3DPEHPK3PXP';
const HOUR = 60 * 60 * 1000;

/** The error controller's answer to an error it has no answer for. */
const ERROR_ANSWER = {
  status: 500,
  body: 'An unknown error occurred.',
  setCookies: [],
  location: undefined,
};

let mongoServer;
let app;

const buildApp = () => {
  const server = express();
  server.use(express.json());
  /** `checkBan` assigns `req.ip`, a getter in Express 5; the row names the caller's IP. */
  server.use((req, _res, next) => {
    Object.defineProperty(req, 'ip', { value: ROW_IP, writable: true, configurable: true });
    next();
  });
  server.use(passport.initialize());
  server.use('/api/auth', preAuthTenantMiddleware, require('~/server/routes/auth'));
  server.use('/api/user/password', require('~/server/routes/mindstonePassword'));
  server.use('/api/admin', require('~/server/routes/admin/auth'));
  server.use(ErrorController);
  return server;
};

const createUser = async (email, extra = {}) => {
  const user = await User.create({
    email,
    name: email,
    username: email.split('@')[0],
    provider: 'local',
    emailVerified: true,
    role: 'USER',
    password: await bcrypt.hash(PASSWORD, 4),
    ...extra,
  });
  return user._id.toString();
};

const ban = (key, { expiresAt = Date.now() + HOUR } = {}) =>
  getLogStores(ViolationTypes.BAN).set(String(key), {
    type: 'concurrent',
    violation_count: 20,
    duration: HOUR,
    expiresAt,
  });

const setCookies = (res) => (res.headers['set-cookie'] ?? []).map((c) => c.split('=')[0]);
const cookieValue = (res, name) => {
  const match = (res.headers['set-cookie'] ?? []).find((c) => c.startsWith(`${name}=`));
  return match ? decodeURIComponent(match.split(';')[0].slice(name.length + 1)) : undefined;
};
/** What a client sees: status, body, the cookies it would set, and where it is sent. */
const answer = (res) => ({
  status: res.status,
  body: res.text,
  setCookies: setCookies(res),
  location: res.headers.location,
});
const sessionCount = (userId) => Session.countDocuments({ user: userId });

const login = (email) =>
  request(app)
    .post('/api/auth/login')
    .set('User-Agent', BROWSER_UA)
    .send({ email, password: PASSWORD });
const signIn = async (email) => {
  const res = await login(email);
  expect(res.status).toBe(200);
  return { refreshToken: cookieValue(res, 'refreshToken'), token: res.body.token };
};
const refresh = (refreshToken) =>
  request(app)
    .post('/api/auth/refresh')
    .set('Cookie', `refreshToken=${refreshToken}; token_provider=librechat`)
    .set('User-Agent', BROWSER_UA)
    .send({});
/** The two-factor step's verify, with a TOTP code unless the row gives one (`{ backupCode }`). */
const verifyTemp = async (userId, code) =>
  request(app)
    .post('/api/auth/2fa/verify-temp')
    .set('User-Agent', BROWSER_UA)
    .send({
      tempToken: jwt.sign({ userId, twoFAPending: true }, process.env.JWT_SECRET, {
        expiresIn: '5m',
      }),
      ...(code ?? { token: await generateTOTP(TOTP_SECRET) }),
    });
const withToken = (req, token) =>
  req.set('Authorization', `Bearer ${token}`).set('User-Agent', BROWSER_UA);
const passwordHash = async (userId) => (await User.findById(userId, '+password').lean()).password;

/** The details of the ban check's and ban writes' log lines: a store error's kind only, not its message. */
const storeErrorDetails = () =>
  [...logger.error.mock.calls, ...logger.warn.mock.calls]
    .filter(([message]) => typeof message === 'string' && /checkBan|\[BAN\]/.test(message))
    .map(([, details]) => details);

beforeAll(async () => {
  // Inside an assigned range when MINDSTONE_SMOKE_PORT_BASE gives one (the base plus 51); else any free port.
  const portBase = Number(process.env.MINDSTONE_SMOKE_PORT_BASE);
  const port = Number.isInteger(portBase) && portBase > 0 ? portBase + 51 : undefined;
  mongoServer = await MongoMemoryServer.create({ instance: { port, args: ['--nounixsocket'] } });
  await mongoose.connect(mongoServer.getUri());
  passport.use(jwtLogin());
  passport.use(passportLogin());
  app = buildApp();
});

afterAll(async () => {
  mendBanStore();
  await mongoose.disconnect();
  await mongoServer?.stop();
});

beforeEach(async () => {
  mendBanStore();
  process.env.BAN_VIOLATIONS = 'true';
  await Promise.all([
    User.deleteMany({}),
    Session.deleteMany({}),
    mongoose.connection.db.collection('logs').deleteMany({}),
  ]);
});

afterEach(() => {
  mendBanStore();
});

describe('the ban store working: answered as before (console #378)', () => {
  it('UP-1: an ordinary account signs in, refreshes and changes its password', async () => {
    const userId = await createUser('up@example.com');
    const { refreshToken, token } = await signIn('up@example.com');
    expect((await refresh(refreshToken)).status).toBe(200);
    const changed = await withToken(request(app).post('/api/user/password'), token).send({
      currentPassword: PASSWORD,
      newPassword: 'another long password 2',
    });
    expect(changed.status).toBe(200);
    expect(await sessionCount(userId)).toBe(1);
  });

  it("UP-2: a banned account's sign-in is answered as an unknown address's, with no session", async () => {
    const userId = await createUser('up-banned@example.com');
    await ban(userId);
    const res = await login('up-banned@example.com');
    const unknown = await login('nobody@example.com');
    expect(unknown.status).toBe(404);
    expect(answer(res)).toEqual(answer(unknown));
    expect(await sessionCount(userId)).toBe(0);
  });

  it("UP-3: an IP ban refuses sign-in with checkBan's 403", async () => {
    await createUser('up-ip@example.com');
    await ban(ROW_IP);
    const res = await login('up-ip@example.com');
    expect(answer(res)).toEqual({
      status: 403,
      body: JSON.stringify({
        message: 'Your account has been temporarily banned due to violations of our service.',
      }),
      setCookies: [],
      location: undefined,
    });
  });
});

describe('the ban store failing: each ban read refuses (console #378)', () => {
  it("SD-CB-1: sign-in's ban check can't read the store: refused by the error controller, no session", async () => {
    const userId = await createUser('down-login@example.com');
    breakBanStore();
    const res = await login('down-login@example.com');
    mendBanStore();
    expect(answer(res)).toEqual(ERROR_ANSWER);
    expect(await sessionCount(userId)).toBe(0);
    expect(storeErrorDetails()).toContainEqual({ error_type: 'MongoNetworkError' });
    for (const details of storeErrorDetails()) {
      expect(details).toEqual({ error_type: 'MongoNetworkError' });
    }
    /** The error controller logs the error it was handed: the store's kind only. */
    expect(logger.error).toHaveBeenCalledWith('ErrorController => error', expect.any(Error));
    expect(storeDetailsLogged(logger)).toEqual([]);
  });

  it("SD-CB-2: only checkBan's cache failing refuses a request behind checkBan", async () => {
    await createUser('down-cache@example.com');
    breakBanStore({ keys: banCacheRecords });
    const res = await request(app)
      .post('/api/auth/requestPasswordReset')
      .set('User-Agent', BROWSER_UA)
      .send({ email: 'down-cache@example.com' });
    mendBanStore();
    expect(answer(res)).toEqual(ERROR_ANSWER);
    expect(storeDetailsLogged(logger)).toEqual([]);
  });

  it("SD-CB-3: only the IP's ban log record failing refuses sign-in's ban check", async () => {
    const userId = await createUser('down-ip-log@example.com');
    breakBanStore({ keys: ipLogRecordOf(ROW_IP) });
    const res = await login('down-ip-log@example.com');
    mendBanStore();
    expect(answer(res)).toEqual(ERROR_ANSWER);
    expect(await sessionCount(userId)).toBe(0);
    expect(storeDetailsLogged(logger)).toEqual([]);
  });

  it("SD-CB-4: only the IP's ban cache record failing refuses sign-in's ban check", async () => {
    const userId = await createUser('down-ip-cache@example.com');
    breakBanStore({ keys: ipCacheRecordOf(ROW_IP) });
    const res = await login('down-ip-cache@example.com');
    mendBanStore();
    expect(answer(res)).toEqual(ERROR_ANSWER);
    expect(await sessionCount(userId)).toBe(0);
    expect(storeDetailsLogged(logger)).toEqual([]);
  });

  it("SD-CB-5: the Admin panel's local sign-in ban check can't read the store: refused, no session", async () => {
    const userId = await createUser('down-admin-login@example.com', { role: 'ADMIN' });
    breakBanStore();
    const res = await request(app)
      .post('/api/admin/login/local')
      .set('User-Agent', BROWSER_UA)
      .send({ email: 'down-admin-login@example.com', password: PASSWORD });
    mendBanStore();
    expect(answer(res)).toEqual(ERROR_ANSWER);
    expect(await sessionCount(userId)).toBe(0);
    expect(storeDetailsLogged(logger)).toEqual([]);
  });

  it("SD-SH-local-sign-in: the account's ban read after the password can't read the store: no session", async () => {
    const userId = await createUser('down-door@example.com');
    breakBanStore({ keys: banLogRecordOf(userId) });
    const res = await login('down-door@example.com');
    mendBanStore();
    expect(answer(res)).toEqual(ERROR_ANSWER);
    expect(await sessionCount(userId)).toBe(0);
    expect(storeDetailsLogged(logger)).toEqual([]);
  });

  it('SD-SH-2fa-pending: the two-factor step gets no temporary token when its ban read fails', async () => {
    const userId = await createUser('down-tfa-pending@example.com', {
      twoFactorEnabled: true,
      totpSecret: TOTP_SECRET,
      backupCodes: [],
    });
    breakBanStore({ keys: afterFirstRead(banLogRecordOf(userId)) });
    const res = await login('down-tfa-pending@example.com');
    mendBanStore();
    expect(res.body.tempToken).toBeUndefined();
    expect(answer(res)).toEqual({
      status: 500,
      body: JSON.stringify({ message: 'Something went wrong' }),
      setCookies: [],
      location: undefined,
    });
    /** `loginController` logs the error it caught: the store's kind only. */
    expect(logger.error).toHaveBeenCalledWith('[loginController]', expect.any(Error));
    expect(storeDetailsLogged(logger)).toEqual([]);
  });

  it("SD-SH-2fa-verify: the two-factor verify's own ban read fails: no session, and a backup code is not spent", async () => {
    const { plainCodes, codeObjects } = await generateBackupCodes(1);
    const userId = await createUser('down-tfa@example.com', {
      twoFactorEnabled: true,
      totpSecret: TOTP_SECRET,
      backupCodes: codeObjects,
    });
    breakBanStore({ keys: afterFirstRead(banLogRecordOf(userId)) });
    const res = await verifyTemp(userId, { backupCode: plainCodes[0] });
    mendBanStore();
    expect(answer(res)).toEqual({
      status: 500,
      body: JSON.stringify({ message: 'Something went wrong' }),
      setCookies: [],
      location: undefined,
    });
    expect(await sessionCount(userId)).toBe(0);
    const stored = await User.findById(userId, '+backupCodes').lean();
    expect(stored.backupCodes.map((code) => Boolean(code.used))).toEqual([false]);
    expect(storeDetailsLogged(logger)).toEqual([]);
  });

  it('RF-SD: a refresh whose account ban read fails gets no token and no new cookie', async () => {
    const userId = await createUser('down-refresh@example.com');
    const { refreshToken } = await signIn('down-refresh@example.com');
    breakBanStore();
    const res = await refresh(refreshToken);
    mendBanStore();
    expect(answer(res)).toEqual({
      status: 403,
      body: 'Invalid refresh token',
      setCookies: [],
      location: undefined,
    });
    expect(await sessionCount(userId)).toBe(1);
    /** `refreshController` logs the refused refresh with the error's message: the store's kind only. */
    expect(storeDetailsLogged(logger)).toEqual([]);
  });

  it("SD-SH-graph-token: the shared refusal (#345) can't read the store: no Graph token", async () => {
    await createUser('down-graph@example.com');
    const { token } = await signIn('down-graph@example.com');
    breakBanStore();
    const res = await withToken(request(app).get('/api/auth/graph-token'), token);
    mendBanStore();
    expect(answer(res)).toEqual(ERROR_ANSWER);
    expect(storeDetailsLogged(logger)).toEqual([]);
  });

  it("SD-SH-cloudfront-refresh: the CloudFront refresh route's ban read fails: refused, no cookie", async () => {
    await createUser('down-cf@example.com');
    const { token } = await signIn('down-cf@example.com');
    breakBanStore();
    const res = await withToken(request(app).post('/api/auth/cloudfront/refresh'), token);
    mendBanStore();
    expect(answer(res)).toEqual(ERROR_ANSWER);
    expect(storeDetailsLogged(logger)).toEqual([]);
  });

  it("SD-SH-password: the password change's ban read fails: nothing is written and no session is made", async () => {
    const userId = await createUser('down-pw@example.com');
    const { token } = await signIn('down-pw@example.com');
    const hash = await passwordHash(userId);
    const sessions = await sessionCount(userId);
    breakBanStore();
    const res = await withToken(request(app).post('/api/user/password'), token).send({
      currentPassword: PASSWORD,
      newPassword: 'another long password 2',
    });
    mendBanStore();
    expect(answer(res)).toEqual({
      status: 500,
      body: JSON.stringify({ message: "The password wasn't changed. Try again." }),
      setCookies: [],
      location: undefined,
    });
    expect(await passwordHash(userId)).toBe(hash);
    expect(await sessionCount(userId)).toBe(sessions);
    expect(storeDetailsLogged(logger)).toEqual([]);
  });

  it('X1: with BAN_VIOLATIONS off, a failing ban store is not read and sign-in works', async () => {
    process.env.BAN_VIOLATIONS = 'false';
    const userId = await createUser('down-off@example.com');
    breakBanStore();
    const res = await login('down-off@example.com');
    mendBanStore();
    expect(res.status).toBe(200);
    expect(await sessionCount(userId)).toBe(1);
  });
});

describe('ban writes that fail are logged and the request goes on (console #378)', () => {
  it('W-1: removing an expired ban fails: the sign-in goes on', async () => {
    const userId = await createUser('down-cleanup@example.com');
    await ban(ROW_IP, { expiresAt: Date.now() - 1000 });
    /** Reads answer; only the delete of the expired record fails. */
    breakBanStore({ reads: false, writes: true });
    const res = await login('down-cleanup@example.com');
    mendBanStore();
    expect(res.status).toBe(200);
    expect(await sessionCount(userId)).toBe(1);
    expect(logger.warn).toHaveBeenCalledWith('[BAN] Failed to remove an expired ban:', {
      error_type: 'MongoNetworkError',
    });
    expect(storeDetailsLogged(logger)).toEqual([]);
  });

  it("W-3: the store's own removal of an expired record fails during a read: the sign-in goes on", async () => {
    const userId = await createUser('down-expiry@example.com');
    /** A record whose store expiry has passed: the read removes it before it answers. */
    await getLogStores(ViolationTypes.BAN).set(
      ROW_IP,
      { type: 'concurrent', violation_count: 20, duration: HOUR, expiresAt: Date.now() + HOUR },
      1,
    );
    await new Promise((resolve) => setTimeout(resolve, 20));
    breakBanStore({ reads: false, writes: true });
    const res = await login('down-expiry@example.com');
    mendBanStore();
    expect(res.status).toBe(200);
    expect(await sessionCount(userId)).toBe(1);
    expect(logger.warn).toHaveBeenCalledWith('[BAN] Failed to remove an expired ban:', {
      error_type: 'MongoNetworkError',
    });
    expect(storeDetailsLogged(logger)).toEqual([]);
  });

  it('W-2: writing a new ban fails: the violation is answered as before, and the failure is logged by kind', async () => {
    const userId = await createUser('down-write@example.com');
    breakBanStore({ writes: true });
    const res = { clearCookie: jest.fn() };
    const errorMessage = {
      type: 'concurrent',
      user_id: userId,
      prev_count: 19,
      violation_count: 20,
    };
    const outcome = await banViolation({ ip: ROW_IP, headers: {} }, res, errorMessage).then(
      () => 'answered',
      (error) => error,
    );
    mendBanStore();
    expect(outcome).toBe('answered');
    expect(errorMessage.ban).toBe(true);
    expect(logger.warn).toHaveBeenCalledWith('[BAN] Failed to write a ban:', {
      error_type: 'MongoNetworkError',
    });
    expect(storeDetailsLogged(logger)).toEqual([]);
  });
});
