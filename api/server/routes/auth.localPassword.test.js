/**
 * A password signs in only an account that signs in with a password stored here (console #302).
 * An account whose provider is an identity provider is answered at sign-in exactly as an unknown
 * e-mail is, even if a password is stored on it. An account that signs in with single sign-on
 * once, through the OpenID callback, signs in only with single sign-on from then on.
 *
 * Runs the real auth router, the real local strategy through passport, the real login controller,
 * the OpenID strategy's own callback with a stubbed provider, and the real models on an in-memory
 * MongoDB. The limiters, the ban check, the same-origin check and the login body check are
 * pass-throughs, and the app config reads as empty.
 */
const express = require('express');
const request = require('supertest');
const bcrypt = require('bcryptjs');
const passport = require('passport');
const mongoose = require('mongoose');
const { MongoMemoryServer } = require('mongodb-memory-server');

jest.mock('~/server/middleware', () => {
  const pass = (_req, _res, next) => next();
  return {
    logHeaders: pass,
    requireSameOrigin: pass,
    loginLimiter: pass,
    setTwoFactorTempUser: pass,
    twoFactorTempLimiter: pass,
    checkBan: pass,
    validateEmailLogin: pass,
    requireLocalAuth: jest.requireActual('~/server/middleware/requireLocalAuth'),
    requireLdapAuth: pass,
    registerLimiter: pass,
    checkInviteUser: pass,
    validateRegistration: pass,
    resetPasswordLimiter: pass,
    resetPasswordSubmissionLimiter: pass,
    validatePasswordReset: pass,
    requireJwtAuth: pass,
  };
});

jest.mock('~/server/services/Config', () => ({
  ...jest.requireActual('~/server/services/Config'),
  getAppConfig: jest.fn(async () => ({})),
}));

const { createModels } = require('@librechat/data-schemas');

const PASSWORD = 'local-password-1';
const UNKNOWN = 'nobody@example.com';

describe('a password signs in only an account that signs in with a password', () => {
  let mongoServer;
  let app;
  let users;
  let hash;
  let openidCallback;

  beforeAll(async () => {
    process.env.OPENID_ISSUER = 'https://issuer.example.com';
    process.env.OPENID_CLIENT_ID = 'console-client';
    process.env.OPENID_CLIENT_SECRET = 'console-secret';
    process.env.OPENID_CALLBACK_URL = '/oauth/openid/callback';
    process.env.OPENID_SCOPE = 'openid profile email';
    process.env.DOMAIN_SERVER = 'http://console.test';
    mongoServer = await MongoMemoryServer.create({ instance: { args: ['--nounixsocket'] } });
    await mongoose.connect(mongoServer.getUri());
    createModels(mongoose);
    users = mongoose.models.User.collection;
    hash = await bcrypt.hash(PASSWORD, 4);

    passport.use(require('~/strategies/localStrategy')());
    await require('~/strategies/openidStrategy').setupOpenId();
    const strategy = passport._strategy('openid');
    openidCallback = (tokenset) =>
      new Promise((resolve, reject) =>
        strategy.verify(tokenset, (error, user, info) =>
          error ? reject(error) : resolve({ user, info }),
        ),
      );

    app = express();
    app.use(express.json());
    app.use(passport.initialize());
    app.use('/api/auth', require('./auth'));
  });

  afterAll(async () => {
    for (const name of [
      'OPENID_ISSUER',
      'OPENID_CLIENT_ID',
      'OPENID_CLIENT_SECRET',
      'OPENID_CALLBACK_URL',
      'OPENID_SCOPE',
    ]) {
      delete process.env[name];
    }
    await mongoose.disconnect();
    await mongoServer?.stop();
  });

  beforeEach(async () => {
    await Promise.all([users.deleteMany({}), mongoose.models.Session.deleteMany({})]);
  });

  /** Stores the record as given, so it can lack fields the schema would fill in. */
  const store = (fields) =>
    users.insertOne({ emailVerified: true, role: 'USER', ...fields }).then(() => fields.email);
  const signIn = (email) =>
    request(app).post('/api/auth/login').send({ email, password: PASSWORD });
  const stored = (email) => users.findOne({ email });

  it.each(['openid', 'saml', 'google', 'ldap'])(
    'R5a: a %s account holding a password gets the answer an unknown e-mail gets',
    async (provider) => {
      const email = await store({ email: `${provider}@example.com`, provider, password: hash });
      const unknown = await signIn(UNKNOWN);
      const answer = await signIn(email);
      expect(answer.status).toBe(unknown.status);
      expect(answer.text).toBe(unknown.text);
      expect(answer.headers['set-cookie']).toBeUndefined();
      expect(await mongoose.models.Session.countDocuments()).toBe(0);
    },
  );

  it.each([
    ['local', { provider: 'local' }],
    ['missing', {}],
  ])('R5a: an account whose provider is %s signs in with its password', async (_name, fields) => {
    const email = await store({ email: 'person@example.com', ...fields, password: hash });
    const answer = await signIn(email);
    expect(answer.status).toBe(200);
    expect(answer.body.user.email).toBe(email);
  });

  it('R5b: an account that signs in with single sign-on then signs in only with single sign-on', async () => {
    const email = await store({ email: 'migrating@example.com', password: hash });
    expect((await signIn(email)).status).toBe(200);

    const { user } = await openidCallback({
      claims: () => ({
        sub: 'subject-migrating',
        iss: 'https://issuer.example.com',
        email,
        email_verified: true,
        name: 'Migrating Person',
      }),
    });
    expect(user.email).toBe(email);
    expect((await stored(email)).provider).toBe('openid');

    const unknown = await signIn(UNKNOWN);
    const answer = await signIn(email);
    expect(answer.status).toBe(unknown.status);
    expect(answer.text).toBe(unknown.text);
    expect((await stored(email)).password).toBe(hash);
  });

  it('R5b: an account stored as local is not taken over by single sign-on, and keeps its password', async () => {
    const email = await store({ email: 'local@example.com', provider: 'local', password: hash });
    const before = await stored(email);
    const { user, info } = await openidCallback({
      claims: () => ({
        sub: 'subject-local',
        iss: 'https://issuer.example.com',
        email,
        email_verified: true,
      }),
    });
    expect(user).toBe(false);
    expect(info).toBeDefined();
    expect(await stored(email)).toEqual(before);
    expect((await signIn(email)).status).toBe(200);
  });
});
