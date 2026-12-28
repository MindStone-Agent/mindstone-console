/**
 * A banned account gets no OpenID session (console #316): session-token reuse, the identity
 * provider refresh and the refresh-token bridge all read the account's ban, and so do the two
 * OpenID minting doors (`sendOpenIDAuthResponse`, every OpenID session publication, and
 * `performIdpRefreshGrant`, every in-request provider refresh). A banned account's refusal reads
 * as an unknown session's; a disabled account keeps its own answer (#160); an ordinary account
 * still refreshes.
 *
 * Runs the real auth router, `refreshController`, the real OpenID refresh, publication, flight and
 * bridge services, and the real models and ban store on an in-memory MongoDB. The identity
 * provider is a fake (`openid-client`'s grant), and the Express session is a plain object per row.
 */
/** The bridge and refresh-flight stores encrypt what they keep; test keys of the right length. */
process.env.CREDS_KEY = 'f'.repeat(64);
process.env.CREDS_IV = 'e'.repeat(32);
process.env.DOMAIN_CLIENT = 'http://client.example';
process.env.DOMAIN_SERVER = 'http://server.example';

/** Set by a row: write the ban right after the real checkBan lets the request through. */
const hooks = { banAfterCheckBan: null };

const express = require('express');
const crypto = require('node:crypto');
const jwt = require('jsonwebtoken');
const request = require('supertest');
const mongoose = require('mongoose');
const { MongoMemoryServer } = require('mongodb-memory-server');
const { ViolationTypes } = require('librechat-data-provider');

jest.mock('~/server/services/Config', () => ({
  getAppConfig: jest.fn().mockResolvedValue({ fileStrategy: 'local', balance: { enabled: false } }),
}));

jest.mock('~/server/middleware/checkBan', () => {
  const realCheckBan = jest.requireActual('~/server/middleware/checkBan');
  return async (req, res, next = () => {}) => {
    let passed = false;
    await realCheckBan(req, res, (error) => {
      if (error) {
        throw error;
      }
      passed = true;
    });
    if (!passed) {
      return undefined;
    }
    if (hooks.banAfterCheckBan) {
      await hooks.banAfterCheckBan();
    }
    return next();
  };
});

/** Observed, not changed: whether a refused refresh reached the provider refresh or the bridge. */
jest.mock('~/server/services/OpenIDRefreshRecovery', () => {
  const actual = jest.requireActual('~/server/services/OpenIDRefreshRecovery');
  return { ...actual, refreshOpenIDUser: jest.fn((...args) => actual.refreshOpenIDUser(...args)) };
});
jest.mock('~/server/services/RefreshTokenBridge', () => {
  const actual = jest.requireActual('~/server/services/RefreshTokenBridge');
  return {
    ...actual,
    getRefreshTokenBridge: jest.fn((...args) => actual.getRefreshTokenBridge(...args)),
  };
});

jest.mock('~/strategies/openidStrategy', () => ({
  ...jest.requireActual('~/strategies/openidStrategy'),
  getOpenIdConfig: jest.fn(),
}));

const openIdClient = require('openid-client');
const { getOpenIdConfig } = require('~/strategies/openidStrategy');
const { getLogStores } = require('~/cache');
const bridge = require('~/server/services/RefreshTokenBridge');
const { refreshOpenIDUser } = require('~/server/services/OpenIDRefreshRecovery');
const { refreshOpenIDSession } = require('~/server/services/OpenIDSessionRefresh');
const { createOAuthHandler } = require('~/server/controllers/auth/oauth');
const { User } = require('~/db/models');

const ISSUER = 'https://issuer.example';
const BROWSER_UA = 'Mozilla/5.0 (Macintosh) TestBrowser/1.0';

let mongoServer;
let app;
/** The Express session the next request carries. */
let session;

const idToken = (sub, { expiresIn = 3600 } = {}) =>
  jwt.sign({ sub, iss: ISSUER, aud: 'client', email: `${sub}@example.com` }, 'idp-key', {
    expiresIn,
  });

/** The fake provider's answer to a refresh grant for `sub`. */
const grantFor = (sub, refreshToken = `rt-next-${sub}`) => {
  const token = idToken(sub);
  const claims = jwt.decode(token);
  return {
    access_token: `at-next-${sub}`,
    id_token: token,
    refresh_token: refreshToken,
    expires_in: 3600,
    claims: () => claims,
  };
};

const invalidGrant = () => Object.assign(new Error('invalid_grant'), { error: 'invalid_grant' });

const ban = async (userId) => {
  await getLogStores(ViolationTypes.BAN).set(String(userId), {
    type: 'concurrent',
    violation_count: 20,
    duration: 60 * 60 * 1000,
    expiresAt: Date.now() + 60 * 60 * 1000,
  });
};

const createOpenIDUser = async (sub, extra = {}) => {
  const user = await User.create({
    email: `${sub}@example.com`,
    name: sub,
    username: sub,
    provider: 'openid',
    openidId: sub,
    openidIssuer: ISSUER,
    emailVerified: true,
    role: 'USER',
    ...extra,
  });
  return user._id.toString();
};

const signedUserId = (userId, refreshToken) =>
  jwt.sign(
    {
      id: userId,
      refreshTokenHash: crypto.createHash('sha256').update(refreshToken).digest('base64url'),
    },
    process.env.JWT_REFRESH_SECRET,
    { expiresIn: '7d' },
  );

/** A signed-in OpenID browser: its session and its cookies. `recent` makes the token reusable. */
const signedInSession = (userId, sub, { recent = false, refreshToken = `rt-${sub}` } = {}) => {
  session = {
    openidTokens: {
      accessToken: `at-${sub}`,
      idToken: idToken(sub),
      refreshToken,
      browserRefreshToken: refreshToken,
      expiresAt: Date.now() + 7 * 24 * 3600 * 1000,
      lastRefreshedAt: recent ? Date.now() : Date.now() - 24 * 3600 * 1000,
      appUserId: userId,
      openidSubject: sub,
      openidIssuer: ISSUER,
    },
  };
  return [
    'token_provider=openid',
    `refreshToken=${refreshToken}`,
    `openid_user_id=${signedUserId(userId, refreshToken)}`,
  ].join('; ');
};

const refresh = (cookie) =>
  request(app)
    .post('/api/auth/refresh')
    .set('Cookie', cookie)
    .set('User-Agent', BROWSER_UA)
    .send({});

const setCookies = (res) => res.headers['set-cookie'] ?? [];
const answer = (res) => ({
  status: res.status,
  body: res.text,
  setCookies: setCookies(res).map((cookie) => cookie.split('=')[0]),
});

/** A session naming an account that doesn't exist: the unknown session. */
const unknownSessionAnswer = async () => {
  const ghost = new mongoose.Types.ObjectId().toString();
  const res = await refresh(signedInSession(ghost, 'ghost'));
  return answer(res);
};

beforeAll(async () => {
  mongoServer = await MongoMemoryServer.create({ instance: { args: ['--nounixsocket'] } });
  await mongoose.connect(mongoServer.getUri());
  process.env.OPENID_REUSE_TOKENS = 'true';
  getOpenIdConfig.mockReturnValue({
    serverMetadata: () => ({ issuer: ISSUER }),
    clientMetadata: () => ({ client_id: 'client' }),
  });
  const { preAuthTenantMiddleware } = require('@librechat/api');
  app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    /** checkBan assigns req.ip, a getter in Express 5 (ignored in production, strict here). */
    Object.defineProperty(req, 'ip', { value: req.ip, writable: true, configurable: true });
    req.session = session;
    next();
  });
  /** The provider's callback: the fake provider has signed in `userId`; the real handler runs. */
  app.get(
    '/oauth/fake/callback/:userId',
    async (req, _res, next) => {
      req.user = await User.findById(req.params.userId).lean();
      req.user.id = req.user._id.toString();
      req.user.tokenset = grantFor(req.user.openidId);
      next();
    },
    createOAuthHandler('http://client.example/c/new'),
  );
  app.use('/api/auth', preAuthTenantMiddleware, require('~/server/routes/auth'));
});

afterAll(async () => {
  delete process.env.OPENID_REUSE_TOKENS;
  await mongoose.disconnect();
  await mongoServer?.stop();
});

beforeEach(async () => {
  process.env.BAN_VIOLATIONS = 'true';
  session = undefined;
  hooks.banAfterCheckBan = null;
  openIdClient.refreshTokenGrant = jest.fn();
  const names = (await mongoose.connection.db.listCollections().toArray()).map((c) => c.name);
  await Promise.all(names.map((name) => mongoose.connection.db.collection(name).deleteMany({})));
});

describe('POST /api/auth/refresh, OpenID (console #316)', () => {
  it('U2: the unknown session answers 403 "Invalid OpenID refresh token" and sets no cookie', async () => {
    expect(await unknownSessionAnswer()).toEqual({
      status: 403,
      body: 'Invalid OpenID refresh token',
      setCookies: [],
    });
    expect(openIdClient.refreshTokenGrant).not.toHaveBeenCalled();
  });

  it('O2: an ordinary account refreshes with the provider: 200 and a token', async () => {
    const userId = await createOpenIDUser('ordinary');
    openIdClient.refreshTokenGrant.mockResolvedValue(grantFor('ordinary'));
    const res = await refresh(signedInSession(userId, 'ordinary'));
    expect(res.status).toBe(200);
    expect(res.body.token).toEqual(expect.any(String));
    expect(openIdClient.refreshTokenGrant).toHaveBeenCalledTimes(1);
    expect(session.openidTokens.refreshToken).toBe('rt-next-ordinary');
  });

  it('O3: an ordinary account reuses its recent session token without the provider', async () => {
    const userId = await createOpenIDUser('reuser');
    const res = await refresh(signedInSession(userId, 'reuser', { recent: true }));
    expect(res.status).toBe(200);
    expect(res.body.token).toBe(session.openidTokens.idToken);
    expect(openIdClient.refreshTokenGrant).not.toHaveBeenCalled();
  });

  it('B2: a banned account cannot reuse its session token; it reads as an unknown session', async () => {
    const userId = await createOpenIDUser('banned-reuse');
    await ban(userId);
    const res = await refresh(signedInSession(userId, 'banned-reuse', { recent: true }));
    expect(res.body.token).toBeUndefined();
    expect(answer(res)).toEqual(await unknownSessionAnswer());
    expect(openIdClient.refreshTokenGrant).not.toHaveBeenCalled();
  });

  it('B3: a banned account cannot refresh with the provider; the provider is not called', async () => {
    const userId = await createOpenIDUser('banned-idp');
    await ban(userId);
    const cookie = signedInSession(userId, 'banned-idp');
    const own = session;
    const before = { ...own.openidTokens };
    const res = await refresh(cookie);
    expect(answer(res)).toEqual(await unknownSessionAnswer());
    expect(openIdClient.refreshTokenGrant).not.toHaveBeenCalled();
    expect(own.openidTokens).toEqual(before);
    /** Refused at the account read, before the provider refresh starts. */
    expect(refreshOpenIDUser).not.toHaveBeenCalled();
  });

  it('B3d: banned while the provider answers, an OpenID door refuses: nothing is published', async () => {
    const userId = await createOpenIDUser('banned-mid');
    const cookie = signedInSession(userId, 'banned-mid');
    const own = session;
    openIdClient.refreshTokenGrant.mockImplementation(async () => {
      await ban(userId);
      return grantFor('banned-mid');
    });
    const res = await refresh(cookie);
    expect(openIdClient.refreshTokenGrant).toHaveBeenCalledTimes(1);
    expect(own.openidTokens.refreshToken).toBe('rt-banned-mid');
    expect(answer(res)).toEqual(await unknownSessionAnswer());
  });

  it('B4: banned before the bridge is read, the bridge is not used', async () => {
    const userId = await createOpenIDUser('banned-bridge');
    const cookie = signedInSession(userId, 'banned-bridge');
    await bridge.storeRefreshTokenBridge({
      oldRefreshToken: 'rt-banned-bridge',
      newRefreshToken: 'rt-bridged',
      userId,
      openidIssuer: ISSUER,
      ttl: 60 * 1000,
    });
    openIdClient.refreshTokenGrant.mockImplementation(async () => {
      await ban(userId);
      throw invalidGrant();
    });
    const res = await refresh(cookie);
    expect(openIdClient.refreshTokenGrant).toHaveBeenCalledTimes(1);
    expect(answer(res)).toEqual(await unknownSessionAnswer());
    /** Refused at the account read, before the bridge is read. */
    expect(bridge.getRefreshTokenBridge).not.toHaveBeenCalled();
  });

  it('B4d: banned while the bridge refresh runs, an OpenID door refuses: nothing is published', async () => {
    const userId = await createOpenIDUser('banned-bridge-mid');
    const cookie = signedInSession(userId, 'banned-bridge-mid');
    await bridge.storeRefreshTokenBridge({
      oldRefreshToken: 'rt-banned-bridge-mid',
      newRefreshToken: 'rt-bridged-mid',
      userId,
      openidIssuer: ISSUER,
      ttl: 60 * 1000,
    });
    openIdClient.refreshTokenGrant
      .mockImplementationOnce(async () => {
        throw invalidGrant();
      })
      .mockImplementation(async () => {
        await ban(userId);
        return grantFor('banned-bridge-mid');
      });
    const res = await refresh(cookie);
    expect(answer(res)).toEqual(await unknownSessionAnswer());
  });

  it('O4: an ordinary account recovers through the bridge', async () => {
    const userId = await createOpenIDUser('bridged');
    const cookie = signedInSession(userId, 'bridged');
    await bridge.storeRefreshTokenBridge({
      oldRefreshToken: 'rt-bridged',
      newRefreshToken: 'rt-bridged-new',
      userId,
      openidIssuer: ISSUER,
      ttl: 60 * 1000,
    });
    openIdClient.refreshTokenGrant
      .mockImplementationOnce(async () => {
        throw invalidGrant();
      })
      .mockImplementation(async () => grantFor('bridged'));
    const res = await refresh(cookie);
    expect(res.status).toBe(200);
    expect(res.body.token).toEqual(expect.any(String));
  });

  const DISABLED = {
    message: 'This account is disabled. Ask your Admin to enable it.',
    code: 'account_disabled',
  };

  it("D2: a disabled account can't reuse its session token; it keeps #160's answer", async () => {
    const userId = await createOpenIDUser('disabled-reuse', { disabledAt: new Date() });
    const res = await refresh(signedInSession(userId, 'disabled-reuse', { recent: true }));
    expect(res.status).toBe(403);
    expect(res.body).toEqual(DISABLED);
    expect(openIdClient.refreshTokenGrant).not.toHaveBeenCalled();
  });

  it("D3: a disabled account can't refresh with the provider; it keeps #160's answer", async () => {
    const userId = await createOpenIDUser('disabled-idp', { disabledAt: new Date() });
    const res = await refresh(signedInSession(userId, 'disabled-idp'));
    expect(res.status).toBe(403);
    expect(res.body).toEqual(DISABLED);
    expect(openIdClient.refreshTokenGrant).not.toHaveBeenCalled();
  });

  it("D4: disabled before the bridge is read, the bridge is not used; it keeps #160's answer", async () => {
    const userId = await createOpenIDUser('disabled-bridge');
    const cookie = signedInSession(userId, 'disabled-bridge');
    await bridge.storeRefreshTokenBridge({
      oldRefreshToken: 'rt-disabled-bridge',
      newRefreshToken: 'rt-disabled-bridged',
      userId,
      openidIssuer: ISSUER,
      ttl: 60 * 1000,
    });
    openIdClient.refreshTokenGrant.mockImplementation(async () => {
      await User.updateOne({ _id: userId }, { disabledAt: new Date() });
      throw invalidGrant();
    });
    const res = await refresh(cookie);
    expect(res.status).toBe(403);
    expect(res.body).toEqual(DISABLED);
  });
});

describe('In-request provider refresh (MCP and tools): the minting door (console #316)', () => {
  const inRequest = async (userId, sub) => {
    signedInSession(userId, sub);
    const req = { session, headers: {}, user: { _id: userId, id: userId } };
    const res = { cookie: jest.fn(), clearCookie: jest.fn(), headersSent: false };
    const user = await User.findById(userId).lean();
    return { req, res, user };
  };

  it('I0: an ordinary account gets fresh provider tokens', async () => {
    const userId = await createOpenIDUser('tool-user');
    openIdClient.refreshTokenGrant.mockResolvedValue(grantFor('tool-user'));
    const { req, res, user } = await inRequest(userId, 'tool-user');
    const tokens = await refreshOpenIDSession(req, res, user, 'access_token', undefined, {
      forceRefresh: true,
    });
    expect(tokens).toBeTruthy();
    expect(openIdClient.refreshTokenGrant).toHaveBeenCalledTimes(1);
  });

  it("I1: a banned account's provider is not asked, nothing is written and no token is returned", async () => {
    const userId = await createOpenIDUser('tool-banned');
    await ban(userId);
    openIdClient.refreshTokenGrant.mockResolvedValue(grantFor('tool-banned'));
    const { req, res, user } = await inRequest(userId, 'tool-banned');
    const before = JSON.stringify(req.session.openidTokens);
    const outcome = await refreshOpenIDSession(req, res, user, 'access_token', undefined, {
      forceRefresh: true,
    }).then(
      (tokens) => ({ tokens }),
      (error) => ({ error }),
    );
    expect(JSON.stringify(req.session.openidTokens)).toBe(before);
    expect(res.cookie).not.toHaveBeenCalled();
    expect(outcome.tokens).toBeUndefined();
    expect(outcome.error?.code).toBe('account_banned_internal');
    expect(openIdClient.refreshTokenGrant).not.toHaveBeenCalled();
    expect(await mongoose.connection.db.collection('sessions').countDocuments({})).toBe(0);
  });

  it("I-SD: the account's ban can't be read from the store: the provider is not asked, nothing is written and no token is returned (console #378)", async () => {
    const { breakBanStore, mendBanStore } = require('~/test/banStoreDown');
    const userId = await createOpenIDUser('tool-down');
    openIdClient.refreshTokenGrant.mockResolvedValue(grantFor('tool-down'));
    const { req, res, user } = await inRequest(userId, 'tool-down');
    const before = JSON.stringify(req.session.openidTokens);
    breakBanStore();
    const outcome = await refreshOpenIDSession(req, res, user, 'access_token', undefined, {
      forceRefresh: true,
    }).then(
      (tokens) => ({ tokens }),
      (error) => ({ error }),
    );
    mendBanStore();
    expect(JSON.stringify(req.session.openidTokens)).toBe(before);
    expect(res.cookie).not.toHaveBeenCalled();
    expect(outcome.tokens).toBeUndefined();
    expect(outcome.error?.name).toBe('MongoNetworkError');
    expect(openIdClient.refreshTokenGrant).not.toHaveBeenCalled();
  });

  it('I2: banned while the provider answers, nothing is written and no token is returned', async () => {
    const userId = await createOpenIDUser('tool-late');
    openIdClient.refreshTokenGrant.mockImplementation(async () => {
      await ban(userId);
      return grantFor('tool-late');
    });
    const { req, res, user } = await inRequest(userId, 'tool-late');
    const before = JSON.stringify(req.session.openidTokens);
    const outcome = await refreshOpenIDSession(req, res, user, 'access_token', undefined, {
      forceRefresh: true,
    }).then(
      (tokens) => ({ tokens }),
      (error) => ({ error }),
    );
    expect(JSON.stringify(req.session.openidTokens)).toBe(before);
    expect(res.cookie).not.toHaveBeenCalled();
    expect(outcome.tokens).toBeUndefined();
    expect(outcome.error?.code).toBe('account_banned_internal');
  });
});

describe('OpenID sign-in callback: the publication door (console #316)', () => {
  const callback = (userId) =>
    request(app).get(`/oauth/fake/callback/${userId}`).set('User-Agent', BROWSER_UA);

  it('A3o: an ordinary account is signed in: its OpenID session is published', async () => {
    const userId = await createOpenIDUser('sso-ok');
    session = {};
    const res = await callback(userId);
    expect(res.status).toBe(302);
    expect(res.headers.location).toBe('http://client.example/c/new');
    expect(session.openidTokens?.appUserId).toBe(userId);
  });

  it('A3: banned after checkBan, the door publishes nothing: sent to the provider-failure page', async () => {
    const userId = await createOpenIDUser('sso-late');
    session = {};
    hooks.banAfterCheckBan = () => ban(userId);
    const res = await callback(userId);
    expect(answer(res)).toEqual({ status: 302, body: expect.any(String), setCookies: [] });
    expect(res.headers.location).toBe('http://client.example/oauth/error');
    expect(session.openidTokens).toBeUndefined();
  });
});
