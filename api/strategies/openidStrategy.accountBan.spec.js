/**
 * OpenID sign-in's on-behalf-of exchanges and the account's ban (console #333). Sign-in exchanges
 * the provider's token for a userinfo token and, under group overage, for a Graph token. A banned
 * account gets neither exchange and no session, with the answer #316's sign-in door gives it (the
 * provider-failure page); on the admin panel's sign-in, with the answer that sign-in gives when the
 * provider refuses it. An ordinary account is exchanged and signed in.
 *
 * Runs the real `/oauth` router (`GET /oauth/openid/callback`) and the real admin router
 * (`GET /api/admin/oauth/openid/callback`), the real callback authenticator, the real OpenID
 * strategies' sign-in (`setupOpenId`), the real OAuth handler and session publication, and the real
 * models and ban store on an in-memory MongoDB.
 * - The identity provider is `openid-client` (a recording mock of its grant and userinfo).
 * - The passport strategy is a stand-in that hands the strategy's real verify step the provider's
 *   token set, as `openid-client/passport` does once the code is exchanged, or that fails the sign-in
 *   as a provider's refusal does.
 * - The session is a plain-object stand-in, except in SA2 and SI5, which mount `express-session`
 *   as `configureOpenId` does.
 * - Microsoft Graph's group read is a stub (`undici`'s fetch) that records its calls.
 * - The account lookup (`findUser`) is the real one, wrapped to count its calls.
 */
process.env.CREDS_KEY = 'f'.repeat(64);
process.env.CREDS_IV = 'e'.repeat(32);
/** Generous limits, so the rows exercise the ban and not the sign-in limiter. */
process.env.LOGIN_MAX = '100000';
process.env.LOGIN_VIOLATION_SCORE = '0';
process.env.DOMAIN_CLIENT = 'http://client.example';
process.env.DOMAIN_SERVER = 'http://server.example';
process.env.OPENID_ISSUER = 'https://issuer.example';
process.env.OPENID_CLIENT_ID = 'client';
process.env.OPENID_CALLBACK_URL = '/oauth/openid/callback';

const express = require('express');
const jwt = require('jsonwebtoken');
const passport = require('passport');
const request = require('supertest');
const mongoose = require('mongoose');
const session = require('express-session');
const { MongoMemoryServer } = require('mongodb-memory-server');
const { DEFAULT_SESSION_EXPIRY } = require('@librechat/data-schemas');
const { ViolationTypes, CacheKeys } = require('librechat-data-provider');

/** The token set the provider returns for the next sign-in, or `refused` for a provider refusal. */
const mockSignIn = { tokenset: null, refused: false };
/** Every Graph request: the group read under overage. */
const mockGraph = [];

jest.mock('openid-client/passport', () => {
  const PassportStrategy = require('passport-strategy');
  class Strategy extends PassportStrategy {
    constructor(_options, verify) {
      super();
      this.name = 'openid';
      this.verify = verify;
    }
    authorizationRequestParams() {
      return new URLSearchParams();
    }
    authenticate() {
      if (mockSignIn.refused) {
        return this.fail({ message: 'access_denied' });
      }
      this.verify(mockSignIn.tokenset, (err, user, info) => {
        if (err) {
          return this.error(err);
        }
        if (!user) {
          return this.fail(info);
        }
        return this.success(user, info);
      });
    }
  }
  return { Strategy };
});

jest.mock('undici', () => ({
  ...jest.requireActual('undici'),
  fetch: jest.fn(async (url) => {
    mockGraph.push(String(url));
    return { ok: true, status: 200, json: async () => ({ value: ['group-a'] }) };
  }),
}));

jest.mock('~/server/services/Config', () => ({
  ...jest.requireActual('~/server/services/Config'),
  getAppConfig: jest.fn().mockResolvedValue({ fileStrategy: 'local', balance: { enabled: false } }),
}));

jest.mock('~/models', () => {
  const actual = jest.requireActual('~/models');
  return { ...actual, findUser: jest.fn((...args) => actual.findUser(...args)) };
});

const openIdClient = require('openid-client');
const { getAdminPanelUrl, shouldUseSecureCookie } = require('@librechat/api');
const { getLogStores } = require('~/cache');
const { setupOpenId } = require('~/strategies/openidStrategy');
const { findUser, seedSystemGrants } = require('~/models');
const { User } = require('~/db/models');

const ISSUER = process.env.OPENID_ISSUER;

let mongoServer;
let app;

const ban = (userId) =>
  getLogStores(ViolationTypes.BAN).set(String(userId), {
    type: 'concurrent',
    violation_count: 20,
    duration: 60 * 60 * 1000,
    expiresAt: Date.now() + 60 * 60 * 1000,
  });

const openIDAccount = async (sub, role = 'USER') => {
  const user = await User.create({
    email: `${sub}@example.com`,
    name: sub,
    username: sub,
    provider: 'openid',
    openidId: sub,
    openidIssuer: ISSUER,
    emailVerified: true,
    role,
  });
  return user._id.toString();
};

/** The provider's token set for `sub`; its ID token signals group overage. */
const tokensetFor = (sub) => {
  const claims = {
    sub,
    iss: ISSUER,
    aud: 'client',
    email: `${sub}@example.com`,
    hasgroups: true,
    exp: Math.floor(Date.now() / 1000) + 3600,
  };
  return {
    access_token: `at-${sub}`,
    id_token: jwt.sign(claims, 'idp-key'),
    refresh_token: `rt-${sub}`,
    expires_at: claims.exp,
    claims: () => claims,
  };
};

const signIn = (sub) => {
  mockSignIn.tokenset = tokensetFor(sub);
  return request(app).get('/oauth/openid/callback').query({ code: 'c', state: 's' });
};

const adminSignIn = (sub) => {
  mockSignIn.tokenset = tokensetFor(sub);
  return request(app).get('/api/admin/oauth/openid/callback').query({ code: 'c', state: 's' });
};

/** The whole answer a sign-in gives, as the browser sees it. */
const answerOf = (res) => ({
  status: res.status,
  location: res.headers.location,
  body: res.text,
  cookies: res.headers['set-cookie'],
});

const grants = () => openIdClient.genericGrantRequest.mock.calls.map((call) => call[2].scope);
const exchanged = (sub) =>
  Promise.all(
    [sub, `${sub}:overage`].map((key) => getLogStores(CacheKeys.OPENID_EXCHANGED_TOKENS).get(key)),
  );

/** The answer #316's sign-in door gives a banned account. */
const expectProviderFailurePage = (res) => {
  expect(res.status).toBe(302);
  expect(res.headers.location).toBe('http://client.example/oauth/error');
  expect(res.headers['set-cookie']).toBeUndefined();
};

/**
 * `checkBan` assigns `req.ip`, a getter in Express 5. In production (CommonJS, not strict) the
 * assignment is ignored and `req.ip` keeps its value; under this suite's transform the file is
 * strict and the assignment throws. A writable copy of the same value keeps production's answer,
 * now that a ban check that can't complete refuses the sign-in (console #376).
 */
const writableIp = (req, _res, next) => {
  Object.defineProperty(req, 'ip', { value: req.ip, writable: true, configurable: true });
  next();
};

/**
 * The session middleware as `configureOpenId` mounts it (`express-session` on the OpenID session
 * store, then `passport.session()`), in front of the real `/oauth` and admin routers, with a route
 * that starts a session the way an earlier request in the browser would.
 */
const sessionApp = () => {
  const withSession = express();
  withSession.use(writableIp);
  withSession.use(passport.initialize());
  withSession.use(
    session({
      secret: 'openid-session-secret',
      resave: false,
      saveUninitialized: false,
      store: getLogStores(CacheKeys.OPENID_SESSION),
      cookie: { maxAge: DEFAULT_SESSION_EXPIRY, secure: shouldUseSecureCookie() },
    }),
  );
  withSession.use(passport.session());
  withSession.get('/seed', (req, res) => {
    req.session.seeded = true;
    res.sendStatus(204);
  });
  withSession.use('/oauth', require('~/server/routes/oauth'));
  withSession.use('/api/admin', require('~/server/routes/admin/auth'));
  return withSession;
};

/** The whole answer, with the session cookie's expiry (the clock) masked. */
const sessionAnswerOf = (res) => ({
  ...answerOf(res),
  cookies: res.headers['set-cookie']?.map((cookie) => cookie.replace(/Expires=[^;]+/, 'Expires=*')),
});

beforeAll(async () => {
  mongoServer = await MongoMemoryServer.create({ instance: { args: ['--nounixsocket'] } });
  await mongoose.connect(mongoServer.getUri());
  process.env.OPENID_REQUIRED_ROLE = 'group-a';
  process.env.OPENID_REQUIRED_ROLE_PARAMETER_PATH = 'groups';
  process.env.OPENID_REQUIRED_ROLE_TOKEN_KIND = 'id';
  if (!(await setupOpenId())) {
    throw new Error('the OpenID strategy did not set up');
  }
  app = express();
  app.use((req, _res, next) => {
    req.session = {};
    next();
  });
  app.use(writableIp);
  app.use(passport.initialize());
  app.use('/oauth', require('~/server/routes/oauth'));
  app.use('/api/admin', require('~/server/routes/admin/auth'));
  /** Last, as production mounts it (`server/index.js`). */
  app.use(require('@librechat/api').ErrorController);
});

afterAll(async () => {
  for (const key of [
    'OPENID_REQUIRED_ROLE',
    'OPENID_REQUIRED_ROLE_PARAMETER_PATH',
    'OPENID_REQUIRED_ROLE_TOKEN_KIND',
    'OPENID_ON_BEHALF_FLOW_FOR_USERINFO_REQUIRED',
  ]) {
    delete process.env[key];
  }
  await mongoose.disconnect();
  await mongoServer?.stop();
});

beforeEach(async () => {
  process.env.BAN_VIOLATIONS = 'true';
  process.env.OPENID_ON_BEHALF_FLOW_FOR_USERINFO_REQUIRED = 'true';
  mockSignIn.refused = false;
  mockGraph.length = 0;
  findUser.mockClear();
  openIdClient.genericGrantRequest = jest.fn(async (_config, _grant, params) => ({
    access_token: `at-obo-${params.scope}`,
    expires_in: 3600,
  }));
  openIdClient.fetchUserInfo = jest.fn(async () => ({}));
  await getLogStores(CacheKeys.OPENID_EXCHANGED_TOKENS).clear?.();
  const names = (await mongoose.connection.db.listCollections().toArray()).map((c) => c.name);
  await Promise.all(names.map((name) => mongoose.connection.db.collection(name).deleteMany({})));
});

describe('OpenID sign-in on-behalf-of exchanges (console #333)', () => {
  it('SI0: an ordinary account is exchanged for userinfo and for its groups, and signed in', async () => {
    await openIDAccount('sso-ok');
    const res = await signIn('sso-ok');
    expect(res.status).toBe(302);
    expect(res.headers.location).toBe('http://client.example');
    expect(grants()).toEqual(['user.read', 'https://graph.microsoft.com/User.Read']);
    expect(mockGraph).toHaveLength(1);
  });

  it('SI1: a banned account named by its ID token gets no exchange at all, and no session', async () => {
    const userId = await openIDAccount('sso-banned');
    await ban(userId);
    const res = await signIn('sso-banned');
    expectProviderFailurePage(res);
    expect(grants()).toEqual([]);
    expect(openIdClient.fetchUserInfo).not.toHaveBeenCalled();
    expect(mockGraph).toEqual([]);
    expect(await exchanged('sso-banned')).toEqual([undefined, undefined]);
  });

  it("SI-SD: the account's ban can't be read from the store: no exchange at all, and no session (console #378)", async () => {
    const { breakBanStore, mendBanStore, storeDetailsLogged } = require('~/test/banStoreDown');
    const { logger } = require('@librechat/data-schemas');
    await openIDAccount('sso-down');
    breakBanStore();
    const res = await signIn('sso-down');
    mendBanStore();
    /** The error controller's answer, as production mounts it; not the ban refusal's page (Q7). */
    expect(res.status).toBe(500);
    expect(res.text).toBe('An unknown error occurred.');
    expect(res.headers.location).toBeUndefined();
    expect(res.headers['set-cookie']).toBeUndefined();
    /** The strategy and the error controller log the error they were handed: the store's kind only. */
    expect(storeDetailsLogged(logger)).toEqual([]);
    expect(grants()).toEqual([]);
    expect(openIdClient.fetchUserInfo).not.toHaveBeenCalled();
    expect(mockGraph).toEqual([]);
    expect(await exchanged('sso-down')).toEqual([undefined, undefined]);
  });

  it('SI2: with no userinfo exchange, a banned account gets no group exchange, and no session', async () => {
    delete process.env.OPENID_ON_BEHALF_FLOW_FOR_USERINFO_REQUIRED;
    const userId = await openIDAccount('sso-banned-groups');
    await ban(userId);
    const res = await signIn('sso-banned-groups');
    expectProviderFailurePage(res);
    expect(grants()).toEqual([]);
    expect(mockGraph).toEqual([]);
    expect(await exchanged('sso-banned-groups')).toEqual([undefined, undefined]);
  });

  it('SI3: with the userinfo exchange on, an ordinary sign-in looks its account up as often as without it', async () => {
    await openIDAccount('sso-once');
    delete process.env.OPENID_ON_BEHALF_FLOW_FOR_USERINFO_REQUIRED;
    expect((await signIn('sso-once')).headers.location).toBe('http://client.example');
    const lookupsWithout = findUser.mock.calls.length;
    expect(lookupsWithout).toBeGreaterThan(0);

    findUser.mockClear();
    openIdClient.genericGrantRequest.mockClear();
    await getLogStores(CacheKeys.OPENID_EXCHANGED_TOKENS).clear?.();
    process.env.OPENID_ON_BEHALF_FLOW_FOR_USERINFO_REQUIRED = 'true';
    expect((await signIn('sso-once')).headers.location).toBe('http://client.example');
    expect(grants()).toEqual(['user.read', 'https://graph.microsoft.com/User.Read']);
    expect(findUser.mock.calls.length).toBe(lookupsWithout);
  });

  it('SI4: a banned account the ID token does not name, named by the userinfo answer, gets no group exchange, and no session', async () => {
    const user = await User.create({
      email: 'sso-userinfo-banned@example.com',
      name: 'sso-userinfo-banned',
      username: 'sso-userinfo-banned',
      provider: 'openid',
      emailVerified: true,
      role: 'USER',
    });
    await ban(user._id.toString());
    const tokenset = tokensetFor('sso-userinfo-sub');
    const { email: _email, ...claims } = tokenset.claims();
    tokenset.claims = () => claims;
    mockSignIn.tokenset = tokenset;
    openIdClient.fetchUserInfo = jest.fn(async () => ({
      email: 'sso-userinfo-banned@example.com',
    }));
    const res = await request(app).get('/oauth/openid/callback').query({ code: 'c', state: 's' });
    expectProviderFailurePage(res);
    expect(grants()).toEqual(['user.read']);
    expect(openIdClient.fetchUserInfo).toHaveBeenCalledTimes(1);
    expect(mockGraph).toEqual([]);
  });

  /** Console #345: the session middleware adds no cookie to a ban refusal that writes no session. */
  it('SI5: with the session middleware production mounts and a session already started, a banned account gets the provider-failure page and no cookie', async () => {
    const userId = await openIDAccount('sso-banned-session');
    await ban(userId);
    const withSession = sessionApp();
    const seeded = await request(withSession).get('/seed');
    const sessionCookie = seeded.headers['set-cookie'][0].split(';')[0];
    expect(sessionCookie).toMatch(/^connect\.sid=/);
    mockSignIn.tokenset = tokensetFor('sso-banned-session');
    const res = await request(withSession)
      .get('/oauth/openid/callback')
      .query({ code: 'c', state: 's' })
      .set('Cookie', sessionCookie);
    expectProviderFailurePage(res);
    expect(grants()).toEqual([]);
    expect(mockGraph).toEqual([]);
  });
});

describe("the admin panel's OpenID sign-in (console #333)", () => {
  const adminFailure = () =>
    `${getAdminPanelUrl()}/auth/openid/callback?error=auth_failed&error_description=Authentication+failed`;

  it('SA0: an ordinary admin is exchanged for userinfo and for its groups, and signed in to the admin panel', async () => {
    await seedSystemGrants();
    await openIDAccount('admin-ok', 'ADMIN');
    const res = await adminSignIn('admin-ok');
    expect(res.status).toBe(302);
    const callback = new URL(res.headers.location);
    expect(`${callback.origin}${callback.pathname}`).toBe(
      `${getAdminPanelUrl()}/auth/openid/callback`,
    );
    expect(callback.searchParams.get('code')).toMatch(/^[a-f0-9]{64}$/);
    expect(grants()).toEqual(['user.read', 'https://graph.microsoft.com/User.Read']);
    expect(mockGraph).toHaveLength(1);
  });

  /**
   * The session here is the plain-object stand-in the shared app mounts, so this row compares the
   * answers without a session cookie; SA2 compares them with the session middleware production
   * mounts.
   */
  it('SA1: a banned admin gets no exchange, and the answer the admin sign-in gives when the provider refuses it', async () => {
    await seedSystemGrants();
    const userId = await openIDAccount('admin-banned', 'ADMIN');
    mockSignIn.refused = true;
    const providerRefused = await adminSignIn('admin-banned');
    mockSignIn.refused = false;
    expect(providerRefused.status).toBe(302);
    expect(providerRefused.headers.location).toBe(adminFailure());

    await ban(userId);
    const res = await adminSignIn('admin-banned');
    expect(answerOf(res)).toEqual(answerOf(providerRefused));
    expect(grants()).toEqual([]);
    expect(openIdClient.fetchUserInfo).not.toHaveBeenCalled();
    expect(mockGraph).toEqual([]);
    expect(await exchanged('admin-banned')).toEqual([undefined, undefined]);
  });

  it('SA2: with the session middleware production mounts, a banned admin gets the answer the provider refusal gets, session cookie included', async () => {
    await seedSystemGrants();
    const userId = await openIDAccount('admin-banned-session', 'ADMIN');
    const withSession = sessionApp();
    const seeded = await request(withSession).get('/seed');
    const sessionCookie = seeded.headers['set-cookie'][0].split(';')[0];
    expect(sessionCookie).toMatch(/^connect\.sid=/);
    const adminCallback = () => {
      mockSignIn.tokenset = tokensetFor('admin-banned-session');
      return request(withSession)
        .get('/api/admin/oauth/openid/callback')
        .query({ code: 'c', state: 's' })
        .set('Cookie', sessionCookie);
    };

    mockSignIn.refused = true;
    const providerRefused = await adminCallback();
    mockSignIn.refused = false;
    expect(providerRefused.status).toBe(302);
    expect(providerRefused.headers.location).toBe(adminFailure());
    expect(providerRefused.headers['set-cookie']).toHaveLength(1);

    await ban(userId);
    const res = await adminCallback();
    expect(sessionAnswerOf(res)).toEqual(sessionAnswerOf(providerRefused));
    expect(grants()).toEqual([]);
    expect(openIdClient.fetchUserInfo).not.toHaveBeenCalled();
    expect(mockGraph).toEqual([]);
  });
});
