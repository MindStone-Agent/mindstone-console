/**
 * A banned account gets no session and no token (console #316): every local refresh path and every
 * local sign-in that mints a session refuses it, and the refusal reads as missing. A disabled
 * account keeps its own answer (#160). An ordinary account still refreshes and signs in.
 *
 * Runs the real auth router (`/api/auth`), the real password-change router (`/api/user/password`),
 * the real OAuth callback handler and the real admin router, with the real controllers,
 * AuthService, `checkBan`, passport strategies and models on an in-memory MongoDB, and the real ban
 * store (the one `banViolation` writes). Only the app config and the admin capability check are
 * stubbed, and the identity provider is a fake.
 *
 * A ban "lands after checkBan" in some rows: `checkBan` runs for real and lets the request through,
 * and the ban is written right after it, before the session is minted. That is the case only the
 * minting door (`setAuthTokens`) can refuse, so those rows are the door's. Local sign-in reads the
 * ban once the password matches (console #357), so its door rows write the ban right after that.
 */
/** Generous limits, so the rows exercise the ban and not the limiters; read when they load. */
process.env.LOGIN_MAX = '10000';
process.env.LOGIN_VIOLATION_SCORE = '0';
process.env.DOMAIN_CLIENT = 'http://client.example';
process.env.DOMAIN_SERVER = 'http://server.example';

const express = require('express');
const jwt = require('jsonwebtoken');
const bcrypt = require('bcryptjs');
const passport = require('passport');
const request = require('supertest');
const mongoose = require('mongoose');
const { MongoMemoryServer } = require('mongodb-memory-server');
const { ViolationTypes } = require('librechat-data-provider');

/**
 * Set by a row: write the ban right after the real checkBan lets the request through, or (local
 * sign-in) right after the real password check and its ban read pass (console #357).
 */
const hooks = {
  banAfterCheckBan: null,
  banAfterPassword: null,
  banAfterRevoke: null,
  banAfterVerify: null,
};

jest.mock('~/server/services/Config', () => ({
  getAppConfig: jest.fn().mockResolvedValue({ fileStrategy: 'local', balance: { enabled: false } }),
}));

jest.mock('~/server/middleware/checkBan', () => {
  const realCheckBan = jest.requireActual('~/server/middleware/checkBan');
  return async (req, res, next = () => {}, options) => {
    let passed = false;
    await realCheckBan(
      req,
      res,
      (error) => {
        if (error) {
          throw error;
        }
        passed = true;
      },
      options,
    );
    if (!passed) {
      return undefined;
    }
    if (hooks.banAfterCheckBan) {
      await hooks.banAfterCheckBan();
    }
    return next();
  };
});

jest.mock('~/server/middleware/requireLocalAuth', () => {
  const realRequireLocalAuth = jest.requireActual('~/server/middleware/requireLocalAuth');
  return (req, res, next) =>
    realRequireLocalAuth(req, res, async (error) => {
      if (!error && hooks.banAfterPassword) {
        await hooks.banAfterPassword();
      }
      return next(error);
    });
});

jest.mock('~/server/services/MindStone/users', () => {
  const actual = jest.requireActual('~/server/services/MindStone/users');
  return {
    ...actual,
    revokeSessions: async (userId) => {
      await actual.revokeSessions(userId);
      if (hooks.banAfterRevoke) {
        await hooks.banAfterRevoke();
      }
    },
  };
});

/** The real code check; a row can write the ban right after it passes, before the session. */
jest.mock('~/server/services/twoFactorService', () => {
  const actual = jest.requireActual('~/server/services/twoFactorService');
  return {
    ...actual,
    verifyTOTP: async (...args) => {
      const verified = await actual.verifyTOTP(...args);
      if (verified && hooks.banAfterVerify) {
        await hooks.banAfterVerify();
      }
      return verified;
    },
    // Sign-in accepts a code (and records its step) through `acceptTOTP`, so the hook wraps it too.
    acceptTOTP: async (...args) => {
      const accepted = await actual.acceptTOTP(...args);
      if (accepted && hooks.banAfterVerify) {
        await hooks.banAfterVerify();
      }
      return accepted;
    },
  };
});

jest.mock('~/server/middleware/roles/capabilities', () => ({
  ...jest.requireActual('~/server/middleware/roles/capabilities'),
  hasCapability: jest.fn().mockResolvedValue(true),
}));

jest.mock('~/strategies/openidStrategy', () => ({
  ...jest.requireActual('~/strategies/openidStrategy'),
  getOpenIdConfig: jest.fn(),
}));

const openIdClient = require('openid-client');
const { getOpenIdConfig } = require('~/strategies/openidStrategy');
const { getLogStores } = require('~/cache');
const { jwtLogin, passportLogin } = require('~/strategies');
const { createOAuthHandler } = require('~/server/controllers/auth/oauth');
const { generateTOTP, generateBackupCodes } = require('~/server/services/twoFactorService');
const { User, Session } = require('~/db/models');

const BROWSER_UA = 'Mozilla/5.0 (Macintosh) TestBrowser/1.0';
const PASSWORD = 'correct horse battery staple 1';
const TOTP_SECRET = 'JBSWY3DPEHPK3PXP';

let mongoServer;
let app;

const buildApp = () => {
  const { preAuthTenantMiddleware } = require('@librechat/api');
  const server = express();
  server.use(express.json());
  /**
   * `checkBan` assigns `req.ip`, a getter in Express 5. In production (CommonJS, not strict) the
   * assignment is ignored and `req.ip` keeps its value; under this suite's transform the file is
   * strict and the assignment throws. A writable copy of the same value keeps production's answer.
   */
  server.use((req, _res, next) => {
    Object.defineProperty(req, 'ip', { value: req.ip, writable: true, configurable: true });
    next();
  });
  server.use(passport.initialize());
  server.use('/api/auth', preAuthTenantMiddleware, require('~/server/routes/auth'));
  server.use('/api/user/password', require('~/server/routes/mindstonePassword'));
  server.use('/api/admin', require('~/server/routes/admin/auth'));
  /** The provider's callback: the fake provider has signed in `userId`; the real handler runs. */
  const oauthHandler = createOAuthHandler('http://client.example/c/new');
  server.get(
    '/oauth/fake/callback/:userId',
    async (req, _res, next) => {
      req.user = await User.findById(req.params.userId).lean();
      req.user.id = req.user._id.toString();
      next();
    },
    oauthHandler,
  );
  return server;
};

const ban = async (userId, { expiresAt = Date.now() + 60 * 60 * 1000 } = {}) => {
  await getLogStores(ViolationTypes.BAN).set(String(userId), {
    type: 'concurrent',
    violation_count: 20,
    duration: 60 * 60 * 1000,
    expiresAt,
  });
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

const setCookies = (res) => res.headers['set-cookie'] ?? [];
const cookieValue = (res, name) => {
  const match = setCookies(res).find((cookie) => cookie.startsWith(`${name}=`));
  return match ? decodeURIComponent(match.split(';')[0].slice(name.length + 1)) : undefined;
};
/** What a client sees: status, body, the cookies it would set, and where it is sent. */
const answer = (res) => ({
  status: res.status,
  body: res.text,
  setCookies: setCookies(res).map((cookie) => cookie.split('=')[0]),
  location: res.headers.location,
});

const signIn = async (userId) => {
  const res = await request(app)
    .post('/api/auth/login')
    .set('User-Agent', BROWSER_UA)
    .send({ email: (await User.findById(userId)).email, password: PASSWORD });
  expect(res.status).toBe(200);
  return { refreshToken: cookieValue(res, 'refreshToken'), token: res.body.token };
};

const refresh = (refreshToken, query = '') =>
  request(app)
    .post(`/api/auth/refresh${query}`)
    .set('Cookie', `refreshToken=${refreshToken}; token_provider=librechat`)
    .set('User-Agent', BROWSER_UA)
    .send({});

/** A well-signed refresh token whose session is gone: the unknown session. */
const unknownSessionAnswer = async (query = '') => {
  const other = await createUser(`unknown-${Date.now()}@example.com`);
  const { refreshToken } = await signIn(other);
  await Session.deleteMany({ user: other });
  return answer(await refresh(refreshToken, query));
};

const sessionCount = (userId) => Session.countDocuments({ user: userId });

beforeAll(async () => {
  mongoServer = await MongoMemoryServer.create({ instance: { args: ['--nounixsocket'] } });
  await mongoose.connect(mongoServer.getUri());
  passport.use(jwtLogin());
  passport.use(passportLogin());
  app = buildApp();
});

afterAll(async () => {
  await mongoose.disconnect();
  await mongoServer?.stop();
});

beforeEach(async () => {
  process.env.NODE_ENV = 'test';
  process.env.BAN_VIOLATIONS = 'true';
  hooks.banAfterCheckBan = null;
  hooks.banAfterPassword = null;
  hooks.banAfterRevoke = null;
  hooks.banAfterVerify = null;
  await Promise.all([
    User.deleteMany({}),
    Session.deleteMany({}),
    mongoose.connection.db.collection('logs').deleteMany({}),
  ]);
});

describe('POST /api/auth/refresh, local session (console #316)', () => {
  it('O1: an ordinary account refreshes: 200, a token, and a new refresh cookie that refreshes again', async () => {
    const userId = await createUser('ordinary@example.com');
    const { refreshToken } = await signIn(userId);
    const res = await refresh(refreshToken);
    expect(res.status).toBe(200);
    expect(res.body.token).toEqual(expect.any(String));
    expect(cookieValue(res, 'refreshToken')).toEqual(expect.any(String));
    /** A token signed in the same second as the one it replaces can equal it; the new cookie works. */
    const again = await refresh(cookieValue(res, 'refreshToken'));
    expect(again.status).toBe(200);
  });

  it('B1: a banned account is refused with exactly the unknown-session answer, and gets no token', async () => {
    const userId = await createUser('banned@example.com');
    const { refreshToken } = await signIn(userId);
    await ban(userId);
    const res = await refresh(refreshToken);
    expect(res.body.token).toBeUndefined();
    const unknown = await unknownSessionAnswer();
    expect(unknown).toEqual({
      status: 401,
      body: 'Refresh token expired or not found for this user',
      setCookies: [],
      location: undefined,
    });
    expect(answer(res)).toEqual(unknown);
  });

  it("B1r: a banned account's retried refresh answers as an unknown session's retry (403)", async () => {
    const userId = await createUser('banned-retry@example.com');
    const { refreshToken } = await signIn(userId);
    await ban(userId);
    const res = await refresh(refreshToken, '?retry=true');
    const unknown = await unknownSessionAnswer('?retry=true');
    expect(unknown).toEqual({
      status: 403,
      body: 'No session found',
      setCookies: [],
      location: undefined,
    });
    expect(answer(res)).toEqual(unknown);
  });

  it('M1: an account that no longer exists answers the unknown-session answer (401, not a redirect)', async () => {
    const userId = await createUser('gone@example.com');
    const { refreshToken } = await signIn(userId);
    await User.deleteOne({ _id: userId });
    const res = await refresh(refreshToken);
    expect(answer(res)).toEqual(await unknownSessionAnswer());
  });

  it("D1: a disabled account keeps #160's answer: 403 with the account_disabled code", async () => {
    const userId = await createUser('disabled@example.com');
    const { refreshToken } = await signIn(userId);
    await User.updateOne({ _id: userId }, { disabledAt: new Date() });
    const res = await refresh(refreshToken);
    expect(res.status).toBe(403);
    expect(res.body).toEqual({
      message: 'This account is disabled. Ask your Admin to enable it.',
      code: 'account_disabled',
    });
  });

  it('B5: an account whose ban has expired refreshes again', async () => {
    const userId = await createUser('expired-ban@example.com');
    const { refreshToken } = await signIn(userId);
    await ban(userId, { expiresAt: Date.now() - 1000 });
    const res = await refresh(refreshToken);
    expect(res.status).toBe(200);
    expect(res.body.token).toEqual(expect.any(String));
  });

  it('B6: with BAN_VIOLATIONS off, a stored ban is not read', async () => {
    const userId = await createUser('bans-off@example.com');
    const { refreshToken } = await signIn(userId);
    await ban(userId);
    process.env.BAN_VIOLATIONS = 'false';
    const res = await refresh(refreshToken);
    expect(res.status).toBe(200);
  });

  it('C1: the e2e server (NODE_ENV=CI) refuses a banned account the same way and makes no session', async () => {
    const userId = await createUser('banned-ci@example.com');
    const { refreshToken } = await signIn(userId);
    await ban(userId);
    process.env.NODE_ENV = 'CI';
    const before = await sessionCount(userId);
    const res = await refresh(refreshToken);
    process.env.NODE_ENV = 'test';
    expect(answer(res)).toEqual(await unknownSessionAnswer());
    expect(await sessionCount(userId)).toBe(before);
  });
});

describe('POST /api/auth/login: the minting door (console #316)', () => {
  const login = (email, password = PASSWORD) =>
    request(app).post('/api/auth/login').set('User-Agent', BROWSER_UA).send({ email, password });

  it('L0: an ordinary account signs in and gets a session', async () => {
    const userId = await createUser('login-ok@example.com');
    const res = await login('login-ok@example.com');
    expect(res.status).toBe(200);
    expect(await sessionCount(userId)).toBe(1);
  });

  it("L1: a banned account is refused once its password matches (#357): the answer is an unknown email's, and no session is made", async () => {
    const userId = await createUser('login-banned@example.com');
    await ban(userId);
    const res = await login('login-banned@example.com');
    expect(await sessionCount(userId)).toBe(0);
    expect(cookieValue(res, 'refreshToken')).toBeUndefined();
    const unknown = await login('nobody-here@example.com');
    expect(unknown.status).toBe(404);
    expect(answer(res)).toEqual(answer(unknown));
  });

  it("L2: banned after the password check, the door refuses: the answer is an unknown email's, and no session is made", async () => {
    const userId = await createUser('login-late@example.com');
    hooks.banAfterPassword = () => ban(userId);
    const res = await login('login-late@example.com');
    hooks.banAfterPassword = null;
    expect(await sessionCount(userId)).toBe(0);
    expect(cookieValue(res, 'refreshToken')).toBeUndefined();
    const unknown = await login('nobody-here@example.com');
    expect(unknown.status).toBe(404);
    expect(answer(res)).toEqual(answer(unknown));
  });

  it("L3: banned after the password check with two-factor on, no temporary token is issued: the answer is an unknown email's", async () => {
    await createUser('login-tfa-late@example.com', {
      twoFactorEnabled: true,
      totpSecret: 'JBSWY3DPEHPK3PXP',
      backupCodes: [],
    });
    const user = await User.findOne({ email: 'login-tfa-late@example.com' }).lean();
    hooks.banAfterPassword = () => ban(user._id);
    const res = await login('login-tfa-late@example.com');
    hooks.banAfterPassword = null;
    expect(res.body.tempToken).toBeUndefined();
    const unknown = await login('nobody-here@example.com');
    expect(answer(res)).toEqual(answer(unknown));
  });
});

describe('POST /api/auth/2fa/verify-temp: the minting door (console #316)', () => {
  const verify = async (userId, code = {}) =>
    request(app)
      .post('/api/auth/2fa/verify-temp')
      .set('User-Agent', BROWSER_UA)
      .send({
        tempToken: jwt.sign({ userId, twoFAPending: true }, process.env.JWT_SECRET, {
          expiresIn: '5m',
        }),
        ...(code.backupCode ? code : { token: await generateTOTP(TOTP_SECRET) }),
      });
  const twoFactorUser = (email) =>
    createUser(email, { twoFactorEnabled: true, totpSecret: TOTP_SECRET, backupCodes: [] });

  it('T0: an ordinary account finishes two-factor sign-in and gets a session', async () => {
    const userId = await twoFactorUser('tfa-ok@example.com');
    const res = await verify(userId);
    expect(res.status).toBe(200);
    expect(await sessionCount(userId)).toBe(1);
  });

  it('T1: a banned account is refused by checkBan, as today, and no session is made', async () => {
    const userId = await twoFactorUser('tfa-banned@example.com');
    await ban(userId);
    const res = await verify(userId);
    expect(res.status).toBe(403);
    expect(await sessionCount(userId)).toBe(0);
  });

  it("T2: banned after the code is checked, the door refuses: the answer is a missing account's, and no session is made", async () => {
    const userId = await twoFactorUser('tfa-late@example.com');
    hooks.banAfterVerify = () => ban(userId);
    const res = await verify(userId);
    hooks.banAfterVerify = null;
    expect(await sessionCount(userId)).toBe(0);
    expect(cookieValue(res, 'refreshToken')).toBeUndefined();
    const missing = await verify(new mongoose.Types.ObjectId().toString());
    expect(missing.status).toBe(400);
    expect(answer(res)).toEqual(answer(missing));
  });

  it("T3: banned after checkBan, a backup code is not spent: it stays unused, and the answer is a missing account's", async () => {
    const { plainCodes, codeObjects } = await generateBackupCodes(1);
    const userId = await createUser('tfa-backup@example.com', {
      twoFactorEnabled: true,
      totpSecret: TOTP_SECRET,
      backupCodes: codeObjects,
    });
    hooks.banAfterCheckBan = () => ban(userId);
    const res = await verify(userId, { backupCode: plainCodes[0] });
    hooks.banAfterCheckBan = null;
    const stored = await User.findById(userId, '+backupCodes').lean();
    expect(stored.backupCodes.map((code) => Boolean(code.used))).toEqual([false]);
    expect(await sessionCount(userId)).toBe(0);
    const missing = await verify(new mongoose.Types.ObjectId().toString(), {
      backupCode: plainCodes[0],
    });
    expect(missing.status).toBe(400);
    expect(answer(res)).toEqual(answer(missing));
  });
});

describe('POST /api/user/password: the minting door (console #316)', () => {
  const changePassword = (token) =>
    request(app)
      .post('/api/user/password')
      .set('Authorization', `Bearer ${token}`)
      .set('User-Agent', BROWSER_UA)
      .send({ currentPassword: PASSWORD, newPassword: 'another long password 2' });
  const passwordHash = async (userId) => (await User.findById(userId, '+password').lean()).password;

  it('W0: an ordinary account changes its password and gets a fresh session', async () => {
    const userId = await createUser('pw-ok@example.com');
    const { token } = await signIn(userId);
    const res = await changePassword(token);
    expect(res.status).toBe(200);
    expect(res.body.token).toEqual(expect.any(String));
    expect(await sessionCount(userId)).toBe(1);
  });

  it('W1: a banned account with a live token reads as missing: nothing is written and nothing is minted', async () => {
    const userId = await createUser('pw-banned@example.com');
    const { token } = await signIn(userId);
    const hash = await passwordHash(userId);
    const sessions = await sessionCount(userId);
    await ban(userId);
    const res = await changePassword(token);
    expect(answer(res)).toEqual({
      status: 404,
      body: JSON.stringify({ message: 'Account not found.' }),
      setCookies: [],
      location: undefined,
    });
    expect(await passwordHash(userId)).toBe(hash);
    expect(await sessionCount(userId)).toBe(sessions);
  });

  it('W2: banned during the change, the door refuses the new session after the new password is saved', async () => {
    const userId = await createUser('pw-late@example.com');
    const { token } = await signIn(userId);
    const hash = await passwordHash(userId);
    hooks.banAfterRevoke = () => ban(userId);
    const res = await changePassword(token);
    hooks.banAfterRevoke = null;
    expect(res.status).toBe(404);
    expect(res.body).toEqual({ message: 'Account not found.' });
    expect(res.body.token).toBeUndefined();
    expect(cookieValue(res, 'refreshToken')).toBeUndefined();
    expect(await sessionCount(userId)).toBe(0);
    /** What the text says: the new password is saved and the sessions are ended before the door. */
    expect(await passwordHash(userId)).not.toBe(hash);
  });
});

describe('OAuth sign-in callback: the minting door (console #316)', () => {
  const callback = (userId) =>
    request(app).get(`/oauth/fake/callback/${userId}`).set('User-Agent', BROWSER_UA);

  it('A0: an ordinary account is signed in and sent on, with a session', async () => {
    const userId = await createUser('oauth-ok@example.com', { provider: 'github' });
    const res = await callback(userId);
    expect(res.status).toBe(302);
    expect(res.headers.location).toBe('http://client.example/c/new');
    expect(await sessionCount(userId)).toBe(1);
  });

  it('A1: a banned account is refused by checkBan, as today, and no session is made', async () => {
    const userId = await createUser('oauth-banned@example.com', { provider: 'github' });
    await ban(userId);
    const res = await callback(userId);
    expect(res.status).toBe(403);
    expect(await sessionCount(userId)).toBe(0);
  });

  it('A2: banned after checkBan, the door refuses: sent to the provider-failure page, as a sign-in that found no account is', async () => {
    const userId = await createUser('oauth-late@example.com', { provider: 'github' });
    hooks.banAfterCheckBan = () => ban(userId);
    const res = await callback(userId);
    hooks.banAfterCheckBan = null;
    expect(answer(res)).toEqual({
      status: 302,
      body: expect.any(String),
      setCookies: [],
      location: 'http://client.example/oauth/error',
    });
    expect(await sessionCount(userId)).toBe(0);
  });
});

describe('POST /api/admin/oauth/refresh: already refused (console #316)', () => {
  const claimsFor = (sub, email) => ({
    sub,
    email,
    iss: 'https://issuer.example',
  });
  const adminRefresh = () =>
    request(app)
      .post('/api/admin/oauth/refresh')
      .set('User-Agent', BROWSER_UA)
      .send({ refresh_token: 'idp-refresh-token' });

  beforeEach(() => {
    process.env.OPENID_REUSE_TOKENS = 'true';
    getOpenIdConfig.mockReturnValue({
      serverMetadata: () => ({ issuer: 'https://issuer.example' }),
    });
  });
  afterEach(() => {
    delete process.env.OPENID_REUSE_TOKENS;
  });

  it('R1: a banned account gets no admin token; an ordinary one does', async () => {
    const userId = await createUser('admin-banned@example.com', {
      provider: 'openid',
      openidId: 'sub-admin-banned',
      openidIssuer: 'https://issuer.example',
      role: 'ADMIN',
    });
    const claims = claimsFor('sub-admin-banned', 'admin-banned@example.com');
    openIdClient.refreshTokenGrant = jest.fn().mockResolvedValue({
      access_token: 'idp-access',
      id_token: 'idp-id',
      refresh_token: 'idp-refresh-2',
      expires_in: 3600,
      claims: () => claims,
    });

    const ordinary = await adminRefresh();
    expect(ordinary.status).toBe(200);
    expect(ordinary.body.token).toEqual(expect.any(String));

    await ban(userId);
    const refused = await adminRefresh();
    expect(refused.status).toBe(403);
    expect(refused.body.token).toBeUndefined();
    expect(refused.body.message).toMatch(/temporarily banned/);
  });
});
