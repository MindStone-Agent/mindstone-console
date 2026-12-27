/**
 * OpenID sign-in's on-behalf-of exchanges and the account's ban (console #333). Sign-in exchanges
 * the provider's token for a userinfo token and, under group overage, for a Graph token. A banned
 * account gets neither exchange and no session, with the answer #316's sign-in door gives it (the
 * provider-failure page). An ordinary account is exchanged and signed in.
 *
 * Runs the real `/oauth` router (`GET /oauth/openid/callback`), the real callback authenticator,
 * the real OpenID strategy's sign-in (`setupOpenId`), the real OAuth handler and session
 * publication, and the real models and ban store on an in-memory MongoDB.
 * - The identity provider is `openid-client` (a recording mock of its grant and userinfo).
 * - The passport strategy is a stand-in that hands the strategy's real verify step the provider's
 *   token set, as `openid-client/passport` does once the code is exchanged.
 * - Microsoft Graph's group read is a stub (`undici`'s fetch) that records its calls.
 */
process.env.CREDS_KEY = 'f'.repeat(64);
process.env.CREDS_IV = 'e'.repeat(32);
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
const { MongoMemoryServer } = require('mongodb-memory-server');
const { ViolationTypes, CacheKeys } = require('librechat-data-provider');

/** The token set the provider returns for the next sign-in. */
const mockSignIn = { tokenset: null };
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

const openIdClient = require('openid-client');
const { getLogStores } = require('~/cache');
const { setupOpenId } = require('~/strategies/openidStrategy');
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

const openIDAccount = async (sub) => {
  const user = await User.create({
    email: `${sub}@example.com`,
    name: sub,
    username: sub,
    provider: 'openid',
    openidId: sub,
    openidIssuer: ISSUER,
    emailVerified: true,
    role: 'USER',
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
  app.use(passport.initialize());
  app.use('/oauth', require('~/server/routes/oauth'));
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
  mockGraph.length = 0;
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
});
