/**
 * OAuth and OpenID sign-in, and the ban store (console #376, #378).
 *
 * - With the ban store failing, each sign-in callback refuses: a user is sent to the login error
 *   page and an admin gets no exchange code, and neither gets a session cookie. The Admin session
 *   refresh withholds its tokens when the refreshed account's ban can't be read.
 * - An IP ban refuses OAuth and OpenID sign-in, for users and admins, whether the ban is in the ban
 *   cache or only in the ban log.
 * - With the store working, an ordinary account signs in as before, and its sign-in logs no ban
 *   check error.
 *
 * Runs the real OAuth router (`/oauth`) and the real admin auth router (`/api/admin`), the real
 * callback handler, `checkBan`, AuthService and models, and the real ban stores on an in-memory
 * MongoDB. The store fails under the real store client (`api/test/banStoreDown.js`). Stubbed: the
 * app config, the admin capability check and the identity providers. Each provider is a fake
 * passport strategy registered under the real name; it signs in the row's account as the real
 * strategies do, with the account read from the database (its `_id` an ObjectId).
 */
process.env.LOGIN_MAX = '100000';
process.env.LOGIN_VIOLATION_SCORE = '0';
process.env.DOMAIN_CLIENT = 'http://client.example';
process.env.DOMAIN_SERVER = 'http://server.example';
process.env.ADMIN_PANEL_URL = 'http://admin.example';
process.env.GOOGLE_CLIENT_ID = 'google-client';
process.env.GOOGLE_CLIENT_SECRET = 'google-secret';

const express = require('express');
const passport = require('passport');
const request = require('supertest');
const mongoose = require('mongoose');
const { MongoMemoryServer } = require('mongodb-memory-server');
const { ViolationTypes } = require('librechat-data-provider');

jest.mock('~/server/services/Config', () => ({
  ...jest.requireActual('~/server/services/Config'),
  getAppConfig: jest.fn().mockResolvedValue({ fileStrategy: 'local', balance: { enabled: false } }),
}));

jest.mock('~/server/middleware/roles/capabilities', () => ({
  ...jest.requireActual('~/server/middleware/roles/capabilities'),
  hasCapability: jest.fn().mockResolvedValue(true),
  requireCapability: () => (_req, _res, next) => next(),
}));

jest.mock('~/strategies/openidStrategy', () => ({
  ...jest.requireActual('~/strategies/openidStrategy'),
  getOpenIdConfig: jest.fn(),
}));

const { Keyv } = require('keyv');
const openIdClient = require('openid-client');
const { logger } = require('@librechat/data-schemas');
const { ErrorController, keyvMongo, preAuthTenantMiddleware } = require('@librechat/api');
const { getOpenIdConfig } = require('~/strategies/openidStrategy');
const { getLogStores } = require('~/cache');
const { User, Session } = require('~/db/models');
const {
  breakBanStore,
  mendBanStore,
  banLogRecordOf,
  banCacheRecords,
  afterFirstRead,
  storeDetailsLogged,
} = require('~/test/banStoreDown');

const BROWSER_UA = 'Mozilla/5.0 (Macintosh) TestBrowser/1.0';
const ROW_IP = '203.0.113.7';
const ISSUER = 'https://issuer.example';
const HOUR = 60 * 60 * 1000;
const LOGIN_FAILED = 'http://client.example/login?redirect=false&error=auth_failed';
/** The login error page's redirect, as the browser receives it. */
const LOGIN_FAILED_ANSWER = {
  status: 302,
  body: `Found. Redirecting to ${LOGIN_FAILED}`,
  setCookies: [],
  location: LOGIN_FAILED,
};
const LOGIN_BANNED = 'http://client.example/login?redirect=false&error=auth_banned';
const BAN_MESSAGE = JSON.stringify({
  message: 'Your account has been temporarily banned due to violations of our service.',
});

/** The account the next fake provider sign-in names. */
let signingIn = null;

class FakeProvider extends passport.Strategy {
  constructor(name) {
    super();
    this.name = name;
  }

  authenticate() {
    User.findById(signingIn)
      .lean()
      .then(
        (user) => this.success(user, {}),
        (error) => this.error(error),
      );
  }
}

let mongoServer;
let app;

const buildApp = () => {
  const server = express();
  server.use(express.json());
  server.use(express.urlencoded({ extended: true }));
  /** `checkBan` assigns `req.ip`, a getter in Express 5; the row names the caller's IP. */
  server.use((req, _res, next) => {
    Object.defineProperty(req, 'ip', { value: ROW_IP, writable: true, configurable: true });
    next();
  });
  server.use(passport.initialize());
  server.use('/oauth', preAuthTenantMiddleware, require('~/server/routes/oauth'));
  server.use('/api/admin', require('~/server/routes/admin/auth'));
  server.use(ErrorController);
  return server;
};

const createUser = async (email, extra = {}) => {
  const user = await User.create({
    email,
    name: email,
    username: email.split('@')[0],
    provider: 'google',
    emailVerified: true,
    role: 'ADMIN',
    ...extra,
  });
  return user._id.toString();
};

const banRecord = (extra = {}) => ({
  type: 'concurrent',
  violation_count: 20,
  duration: HOUR,
  expiresAt: Date.now() + HOUR,
  ...extra,
});
const banAccountInLog = (userId) =>
  getLogStores(ViolationTypes.BAN).set(String(userId), banRecord());
const banIPInLog = () => getLogStores(ViolationTypes.BAN).set(ROW_IP, banRecord());
/** The ban cache checkBan reads first, written as checkBan writes it. */
const banIPInCache = () =>
  new Keyv({ store: keyvMongo, namespace: 'ban-cache-v2', ttl: 0 }).set(
    `ip:${ROW_IP}`,
    banRecord(),
    HOUR,
  );

const setCookies = (res) => (res.headers['set-cookie'] ?? []).map((c) => c.split('=')[0]);
/** What a client sees: status, body, the cookies it would set, and where it is sent. */
const answer = (res) => ({
  status: res.status,
  body: res.text,
  setCookies: setCookies(res),
  location: res.headers.location,
});
const sessionCount = (userId) => Session.countDocuments({ user: userId });
const exchangeCode = (res) =>
  res.headers.location ? new URL(res.headers.location).searchParams.get('code') : null;

/** The provider callbacks, user and admin, each signing in `userId` through a fake provider. */
const USER_CALLBACKS = {
  google: (req) => req.get('/oauth/google/callback'),
  openid: (req) => req.get('/oauth/openid/callback'),
  saml: (req) => req.post('/oauth/saml/callback').type('form').send({ SAMLResponse: 'x' }),
};
const ADMIN_CALLBACKS = {
  googleAdmin: (req) => req.get('/api/admin/oauth/google/callback'),
  openidAdmin: (req) => req.get('/api/admin/oauth/openid/callback'),
};
const callback = (route, userId) => {
  signingIn = userId;
  const call = USER_CALLBACKS[route] ?? ADMIN_CALLBACKS[route];
  return call(request(app)).set('User-Agent', BROWSER_UA);
};

/** The ban check's own error lines in the log. */
const banCheckErrors = () =>
  logger.error.mock.calls.filter(([message]) =>
    ['Error in checkBan middleware:', '[passSignInBanCheck] Ban check failed to complete'].includes(
      message,
    ),
  );

beforeAll(async () => {
  // Inside an assigned range when MINDSTONE_SMOKE_PORT_BASE gives one (the base plus 50); else any free port.
  const portBase = Number(process.env.MINDSTONE_SMOKE_PORT_BASE);
  const port = Number.isInteger(portBase) && portBase > 0 ? portBase + 50 : undefined;
  mongoServer = await MongoMemoryServer.create({ instance: { port, args: ['--nounixsocket'] } });
  await mongoose.connect(mongoServer.getUri());
  for (const name of ['google', 'openid', 'saml', 'googleAdmin', 'openidAdmin']) {
    passport.use(name, new FakeProvider(name));
  }
  getOpenIdConfig.mockReturnValue({ serverMetadata: () => ({ issuer: ISSUER }) });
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
  getOpenIdConfig.mockReturnValue({ serverMetadata: () => ({ issuer: ISSUER }) });
  await Promise.all([
    User.deleteMany({}),
    Session.deleteMany({}),
    mongoose.connection.db.collection('logs').deleteMany({}),
  ]);
});

afterEach(() => {
  mendBanStore();
});

describe('OAuth and OpenID sign-in with the ban store working (console #376, #378)', () => {
  it.each(Object.keys(USER_CALLBACKS))(
    'O-UP-1 %s: an ordinary account is signed in and sent on, with a session',
    async (route) => {
      const userId = await createUser(`up-${route}@example.com`);
      const res = await callback(route, userId);
      expect(res.status).toBe(302);
      expect(res.headers.location).toBe('http://client.example');
      expect(setCookies(res)).toContain('refreshToken');
      expect(await sessionCount(userId)).toBe(1);
    },
  );

  it.each(Object.keys(ADMIN_CALLBACKS))(
    'O-UP-2 %s: an ordinary admin is sent to the admin panel with an exchange code',
    async (route) => {
      const userId = await createUser(`up-${route}@example.com`);
      const res = await callback(route, userId);
      expect(res.status).toBe(302);
      expect(res.headers.location).toMatch(/^http:\/\/admin\.example\/auth\/\w+\/callback\?code=/);
      expect(setCookies(res)).not.toContain('refreshToken');
    },
  );

  it.each([...Object.keys(USER_CALLBACKS), ...Object.keys(ADMIN_CALLBACKS)])(
    'U-1 %s: an ordinary sign-in logs no ban check error',
    async (route) => {
      const userId = await createUser(`quiet-${route}@example.com`);
      const res = await callback(route, userId);
      expect(res.status).toBe(302);
      expect(banCheckErrors()).toEqual([]);
    },
  );

  it.each(Object.keys(USER_CALLBACKS))(
    "O-UP-3 %s: an account banned in the ban log is refused by checkBan's answer, with no session",
    async (route) => {
      const userId = await createUser(`banned-${route}@example.com`);
      await banAccountInLog(userId);
      const res = await callback(route, userId);
      expect(answer(res)).toEqual({
        status: 302,
        body: expect.any(String),
        setCookies: [],
        location: LOGIN_BANNED,
      });
      expect(await sessionCount(userId)).toBe(0);
    },
  );

  it.each(Object.keys(ADMIN_CALLBACKS))(
    "O-UP-5 %s: an admin banned in the ban log gets checkBan's 403 and no exchange code",
    async (route) => {
      const userId = await createUser(`banned-${route}@example.com`);
      await banAccountInLog(userId);
      const res = await callback(route, userId);
      expect(answer(res)).toEqual({
        status: 403,
        body: BAN_MESSAGE,
        setCookies: [],
        location: undefined,
      });
    },
  );
});

describe('an IP ban refuses OAuth and OpenID sign-in (console #376)', () => {
  it.each(Object.keys(USER_CALLBACKS))(
    'O-IP-1 %s: an IP ban only in the ban log refuses a user: the login page with the ban error, no session',
    async (route) => {
      const userId = await createUser(`ip-log-${route}@example.com`);
      await banIPInLog();
      const res = await callback(route, userId);
      expect(answer(res)).toEqual({
        status: 302,
        body: expect.any(String),
        setCookies: [],
        location: LOGIN_BANNED,
      });
      expect(await sessionCount(userId)).toBe(0);
    },
  );

  it.each(Object.keys(ADMIN_CALLBACKS))(
    "O-IP-2 %s: an IP ban only in the ban log refuses an admin: checkBan's 403, no exchange code",
    async (route) => {
      const userId = await createUser(`ip-log-${route}@example.com`);
      await banIPInLog();
      const res = await callback(route, userId);
      expect(answer(res)).toEqual({
        status: 403,
        body: BAN_MESSAGE,
        setCookies: [],
        location: undefined,
      });
    },
  );

  /** Regression pins: a cached IP ban already refuses these sign-ins on the code before #376. */
  it.each(Object.keys(USER_CALLBACKS))(
    'O-IP-3 %s (regression pin): an IP ban in the ban cache refuses a user, no session',
    async (route) => {
      const userId = await createUser(`ip-cache-${route}@example.com`);
      await banIPInCache();
      const res = await callback(route, userId);
      expect(answer(res)).toEqual({
        status: 302,
        body: expect.any(String),
        setCookies: [],
        location: LOGIN_BANNED,
      });
      expect(await sessionCount(userId)).toBe(0);
    },
  );

  it.each(Object.keys(ADMIN_CALLBACKS))(
    "O-IP-4 %s (regression pin): an IP ban in the ban cache refuses an admin: checkBan's 403",
    async (route) => {
      const userId = await createUser(`ip-cache-${route}@example.com`);
      await banIPInCache();
      const res = await callback(route, userId);
      expect(answer(res)).toEqual({
        status: 403,
        body: BAN_MESSAGE,
        setCookies: [],
        location: undefined,
      });
    },
  );
});

describe('OAuth and OpenID sign-in with the ban store failing (console #376, #378)', () => {
  it.each(Object.keys(USER_CALLBACKS))(
    'O-SD-1 %s: the ban store failing sends a user to the login error page, with no session',
    async (route) => {
      const userId = await createUser(`down-${route}@example.com`);
      breakBanStore();
      const res = await callback(route, userId);
      mendBanStore();
      expect(answer(res)).toEqual(LOGIN_FAILED_ANSWER);
      expect(await sessionCount(userId)).toBe(0);
      /** Logged by kind and status only. */
      for (const [, details] of banCheckErrors()) {
        expect(details).toEqual({ error_type: 'MongoNetworkError' });
      }
      expect(banCheckErrors().length).toBeGreaterThan(0);
      expect(storeDetailsLogged(logger)).toEqual([]);
    },
  );

  it.each(['google', 'openid'])(
    "O-SD-6 %s: the session door's ban read fails after checkBan's: no session, the error controller's answer",
    async (route) => {
      const userId = await createUser(`door-down-${route}@example.com`);
      breakBanStore({ keys: afterFirstRead(banLogRecordOf(userId)) });
      const res = await callback(route, userId);
      mendBanStore();
      expect(answer(res)).toEqual({
        status: 500,
        body: 'An unknown error occurred.',
        setCookies: [],
        location: undefined,
      });
      expect(await sessionCount(userId)).toBe(0);
      /** The callback's catch logs the error it was handed: the store's kind only. */
      expect(logger.error).toHaveBeenCalledWith(
        'Error in setting authentication tokens:',
        expect.any(Error),
      );
      expect(storeDetailsLogged(logger)).toEqual([]);
    },
  );

  it.each(Object.keys(ADMIN_CALLBACKS))(
    'O-SD-2 %s: the ban store failing gives an admin no exchange code: the login error page',
    async (route) => {
      const userId = await createUser(`down-${route}@example.com`);
      breakBanStore();
      const res = await callback(route, userId);
      mendBanStore();
      expect(exchangeCode(res)).toBeNull();
      expect(answer(res)).toEqual(LOGIN_FAILED_ANSWER);
      expect(storeDetailsLogged(logger)).toEqual([]);
    },
  );

  it.each(Object.keys(USER_CALLBACKS))(
    'O-SD-5 %s: only the ban cache failing refuses a user the same way',
    async (route) => {
      const userId = await createUser(`cache-down-${route}@example.com`);
      breakBanStore({ keys: banCacheRecords });
      const res = await callback(route, userId);
      mendBanStore();
      expect(answer(res)).toEqual(LOGIN_FAILED_ANSWER);
      expect(await sessionCount(userId)).toBe(0);
      expect(storeDetailsLogged(logger)).toEqual([]);
    },
  );

  it.each(Object.keys(USER_CALLBACKS))(
    'X1 %s: with BAN_VIOLATIONS off, a failing ban store is not read and an ordinary account signs in',
    async (route) => {
      process.env.BAN_VIOLATIONS = 'false';
      const userId = await createUser(`off-${route}@example.com`);
      breakBanStore();
      const res = await callback(route, userId);
      mendBanStore();
      expect(res.status).toBe(302);
      expect(res.headers.location).toBe('http://client.example');
      expect(await sessionCount(userId)).toBe(1);
    },
  );
});

describe('POST /api/admin/oauth/refresh with the account ban unreadable (console #376)', () => {
  const idTokenFor = (claims) =>
    [{ alg: 'none' }, claims, 'sig']
      .map((part) => Buffer.from(JSON.stringify(part)).toString('base64url'))
      .join('.');
  let realFetch;

  beforeEach(() => {
    process.env.OPENID_REUSE_TOKENS = 'true';
    realFetch = global.fetch;
  });
  afterEach(() => {
    delete process.env.OPENID_REUSE_TOKENS;
    global.fetch = realFetch;
  });

  const refreshAs = async (provider) => {
    const sub = `sub-${provider}`;
    const userId = await createUser(`refresh-${provider}@example.com`, {
      provider,
      ...(provider === 'google' ? { googleId: sub } : { openidId: sub, openidIssuer: ISSUER }),
    });
    const tokenset = {
      access_token: 'idp-access',
      id_token: idTokenFor({ sub, aud: 'google-client', iss: ISSUER }),
      refresh_token: 'idp-refresh-2',
      expires_in: 3600,
    };
    openIdClient.refreshTokenGrant = jest.fn().mockResolvedValue({
      ...tokenset,
      claims: () => ({ sub, iss: ISSUER, email: `refresh-${provider}@example.com` }),
    });
    global.fetch = jest.fn(async (url, init) =>
      String(url) === 'https://oauth2.googleapis.com/token'
        ? new Response(JSON.stringify(tokenset), { status: 200 })
        : realFetch(url, init),
    );
    const send = () =>
      request(app)
        .post('/api/admin/oauth/refresh')
        .set('User-Agent', BROWSER_UA)
        .send({ refresh_token: 'idp-refresh-token', provider });
    return { userId, send };
  };

  it.each(['google', 'openid'])(
    'O-UP-4 %s: with the store working, an ordinary admin gets a token',
    async (provider) => {
      const { send } = await refreshAs(provider);
      const res = await send();
      expect(res.status).toBe(200);
      expect(res.body.token).toEqual(expect.any(String));
    },
  );

  it.each(['google', 'openid'])(
    "O-SD-3/4 %s: the refreshed account's ban unreadable withholds the tokens: 500 INTERNAL_ERROR",
    async (provider) => {
      const { userId, send } = await refreshAs(provider);
      breakBanStore({ keys: banLogRecordOf(userId) });
      const res = await send();
      mendBanStore();
      expect(answer(res)).toEqual({
        status: 500,
        body: JSON.stringify({ error: 'Internal server error', error_code: 'INTERNAL_ERROR' }),
        setCookies: [],
        location: undefined,
      });
      /** The refresh's outer catch logs the error it was handed: the store's kind only. */
      expect(logger.error).toHaveBeenCalledWith('[admin/oauth/refresh] Error:', expect.any(Error));
      expect(storeDetailsLogged(logger)).toEqual([]);
    },
  );
});
