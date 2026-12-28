/**
 * Every password-reset answer follows the same work, whether or not the account exists (console
 * #318). A reset request's answer is written after one token is minted and hashed at a link's cost
 * and before anything that depends on the account: the lookup, both token deletes, the store and
 * the send all start after it, for every account and for none; only an account that gets a link
 * stores the token. A reset submission runs both token reads and one compare at a link's cost,
 * with or without a link. Both e-mails are sent after the answer, and a failed send still leaves
 * no usable link.
 *
 * These rows count the work; they don't time it, so they hold on any runner. The timing itself is
 * measured by `npm run check:reset-timing`.
 *
 * Runs the real auth router, the real reset gate, controllers and AuthService, and the real models
 * on an in-memory MongoDB. The token models and bcrypt are spied on, not replaced. Only the mailer
 * is replaced (a row can hold its send open), the app config reads as empty except for one tenant
 * whose domain rule blocks the address, and the reset limiters and the ban check are pass-throughs.
 */
process.env.DOMAIN_CLIENT = 'http://console.test';

const express = require('express');
const request = require('supertest');
const bcrypt = require('bcryptjs');
const mongoose = require('mongoose');
const { webcrypto } = require('node:crypto');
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
    requireLocalAuth: pass,
    requireLdapAuth: pass,
    registerLimiter: pass,
    checkInviteUser: pass,
    validateRegistration: pass,
    resetPasswordLimiter: pass,
    resetPasswordSubmissionLimiter: pass,
    validatePasswordReset: jest.requireActual('~/server/middleware/validatePasswordReset'),
    requireJwtAuth: pass,
  };
});

/**
 * Each lookup, write and send that depends on the account, and each answer written, in the order
 * they start.
 */
const mockEvents = [];
const mockSendEmail = jest.fn();
jest.mock('~/server/utils', () => ({
  ...jest.requireActual('~/server/utils'),
  sendEmail: (...args) => {
    mockEvents.push('sendEmail');
    return mockSendEmail(...args);
  },
}));

const BLOCKING_TENANT = 'tenant-blocking';
jest.mock('~/server/services/Config', () => ({
  ...jest.requireActual('~/server/services/Config'),
  getAppConfig: jest.fn(async (options) => {
    if (options?.tenantId) {
      mockEvents.push('tenantConfig');
    }
    return options?.tenantId === 'tenant-blocking'
      ? { registration: { allowedDomains: ['elsewhere.example'] } }
      : {};
  }),
}));

/**
 * Spies on the real account lookup and the real token reads, deletes and store: each call is
 * recorded, then runs as it would. A row can hold the store open until it releases it.
 */
const mockTokenCalls = [];
let mockStoreHold = null;
jest.mock('~/models', () => {
  const actual = jest.requireActual('~/models');
  const spy =
    (name) =>
    (...args) => {
      mockTokenCalls.push([name, args[0]]);
      if (name !== 'findToken') {
        mockEvents.push(name);
      }
      if (name === 'createToken' && mockStoreHold) {
        return mockStoreHold.then(() => actual[name](...args));
      }
      return actual[name](...args);
    };
  return {
    ...actual,
    findUser: spy('findUser'),
    findToken: spy('findToken'),
    deleteTokens: spy('deleteTokens'),
    createToken: spy('createToken'),
  };
});

const { createModels } = require('@librechat/data-schemas');
const { settlePasswordResetDeliveries } = require('~/server/services/AuthService');
const authRouter = require('./auth');

const GENERIC = 'If an account with that email exists, a password reset link has been sent to it.';
const NEW = 'new-password-1';

describe('every password-reset answer follows the same work', () => {
  let mongoServer;
  let app;
  let User;
  let Token;
  let person;
  let hashSync;
  let compareSync;
  let getRandomValues;

  beforeAll(async () => {
    process.env.ALLOW_PASSWORD_RESET = 'true';
    process.env.EMAIL_HOST = 'smtp.example.com';
    process.env.EMAIL_FROM = 'console@example.com';
    mongoServer = await MongoMemoryServer.create({ instance: { args: ['--nounixsocket'] } });
    await mongoose.connect(mongoServer.getUri());
    Object.assign(mongoose.models, createModels(mongoose));
    User = mongoose.models.User;
    Token = mongoose.models.Token;
    await User.init();
    app = express();
    app.use(express.json());
    /** Records when an answer is written, in the same order as the spies' events. */
    app.use((_req, res, next) => {
      const end = res.end;
      res.end = function (...args) {
        mockEvents.push('answer');
        return end.apply(this, args);
      };
      next();
    });
    app.use('/api/auth', authRouter);
  });

  afterAll(async () => {
    delete process.env.ALLOW_PASSWORD_RESET;
    delete process.env.EMAIL_HOST;
    delete process.env.EMAIL_FROM;
    await mongoose.disconnect();
    await mongoServer?.stop();
  });

  const makeAccount = (fields) =>
    User.create({
      role: 'USER',
      provider: 'local',
      emailVerified: true,
      password: bcrypt.hashSync('old-password-1', 4),
      ...fields,
    });

  beforeEach(async () => {
    mockSendEmail.mockReset();
    mockSendEmail.mockResolvedValue({});
    await Promise.all([User.deleteMany({}), Token.deleteMany({})]);
    person = await makeAccount({ name: 'Person', email: 'person@example.com' });
    hashSync = jest.spyOn(bcrypt, 'hashSync');
    compareSync = jest.spyOn(bcrypt, 'compareSync');
    getRandomValues = jest.spyOn(webcrypto, 'getRandomValues');
  });

  afterEach(async () => {
    heldMailers.splice(0).forEach((held) => held.release?.());
    releaseStore?.();
    mockStoreHold = null;
    await settlePasswordResetDeliveries();
    hashSync.mockRestore();
    compareSync.mockRestore();
    getRandomValues.mockRestore();
  });

  /** Releases a store a row holds open. */
  let releaseStore = null;

  /** Clears every count, so the next request's work is all that is counted. */
  const startCounting = () => {
    mockTokenCalls.length = 0;
    hashSync.mockClear();
    compareSync.mockClear();
    getRandomValues.mockClear();
  };
  const ask = (email) => request(app).post('/api/auth/requestPasswordReset').send({ email });
  const redeem = (userId, token) =>
    request(app).post('/api/auth/resetPassword').send({ userId, token, password: NEW });
  const askForLink = async (user) => {
    const answer = await ask(user.email);
    expect(answer.status).toBe(200);
    await settlePasswordResetDeliveries();
    const { payload } = mockSendEmail.mock.calls.at(-1)[0];
    return new URL(payload.link).searchParams.get('token');
  };
  const tokenCalls = (name) => mockTokenCalls.filter(([called]) => called === name);
  /** A mint is 32 random bytes; the salts bcrypt draws are 16. */
  const mints = () => getRandomValues.mock.calls.filter(([bytes]) => bytes?.length === 32);
  /** A link's hash: a 64-hex token hashed at cost 10. */
  const linkHashes = () =>
    hashSync.mock.calls.filter(([token, cost]) => /^[a-f\d]{64}$/.test(token) && cost === 10);

  /** Each case: its label, the address, whether it gets a link, and whether it reads a tenant's config. */
  const requestCases = [
    ['an account', 'person@example.com', true, false],
    ['no account', 'nobody@example.com', false, false],
    ['an account that signs in elsewhere', 'sso@example.com', false, false],
    ['a non-string address', { address: 'person@example.com' }, false, false],
    ['a tenant account', 'tenant@example.com', true, true],
    ["a tenant account its tenant's domain rule blocks", 'blocked@example.com', false, true],
  ];

  it.each(requestCases)(
    'W1: a reset request for %s mints one token, hashes it once and runs both deletes',
    async (_label, email, getsLink) => {
      await User.create({
        email: 'sso@example.com',
        role: 'USER',
        provider: 'openid',
        openidId: 's',
      });
      await makeAccount({ email: 'tenant@example.com', tenantId: 'tenant-a' });
      await makeAccount({ email: 'blocked@example.com', tenantId: BLOCKING_TENANT });
      const unknown = await ask('nobody@example.com');
      await settlePasswordResetDeliveries();
      mockSendEmail.mockClear();
      const tokensBefore = await Token.countDocuments();

      startCounting();
      const answer = await ask(email);
      await settlePasswordResetDeliveries();

      expect(answer.status).toBe(200);
      expect(answer.text).toBe(unknown.text);
      expect(answer.body).toEqual({ message: GENERIC });
      expect(mints()).toHaveLength(1);
      expect(linkHashes()).toHaveLength(1);
      const deletes = tokenCalls('deleteTokens').map(([, query]) => query);
      expect(deletes).toHaveLength(2);
      expect(deletes).toEqual([
        { userId: deletes[0].userId, type: 'password_reset' },
        { userId: deletes[0].userId, email: null, identifier: null, type: null },
      ]);
      expect(await Token.countDocuments()).toBe(tokensBefore + (getsLink ? 1 : 0));
      expect(mockSendEmail).toHaveBeenCalledTimes(getsLink ? 1 : 0);
    },
  );

  it.each(requestCases)(
    'W6: a reset request for %s is answered before any lookup, write or send starts',
    async (_label, email, getsLink, readsTenant) => {
      await User.create({
        email: 'sso@example.com',
        role: 'USER',
        provider: 'openid',
        openidId: 's',
      });
      await makeAccount({ email: 'tenant@example.com', tenantId: 'tenant-a' });
      await makeAccount({ email: 'blocked@example.com', tenantId: BLOCKING_TENANT });
      mockStoreHold = new Promise((resolve) => {
        releaseStore = resolve;
      });
      mockEvents.length = 0;

      const answer = await answerOrHeld(ask(email));

      expect(answer).not.toBe('held');
      expect(answer.body).toEqual({ message: GENERIC });
      expect(mockEvents.indexOf('answer')).toBe(0);

      releaseStore();
      await settlePasswordResetDeliveries();
      const after = mockEvents.slice(1);
      const named = typeof email === 'string';
      expect(after.filter((event) => event === 'findUser')).toHaveLength(named ? 1 : 0);
      expect(after.filter((event) => event === 'deleteTokens')).toHaveLength(2);
      expect(after.filter((event) => event === 'createToken')).toHaveLength(getsLink ? 1 : 0);
      expect(after.filter((event) => event === 'sendEmail')).toHaveLength(getsLink ? 1 : 0);
      expect(after.includes('tenantConfig')).toBe(readsTenant);
    },
  );

  const submissionCases = [
    ['a valid link', 'valid', 200],
    ['a wrong token', 'wrong', 400],
    ['a spent link', 'spent', 400],
    ['an expired link', 'expired', 400],
    ['no link', 'none', 400],
    ['no account', 'ghost', 400],
  ];

  it.each(submissionCases)(
    'W2: a reset submission with %s runs both token reads and one compare at a link cost',
    async (_label, shape, status) => {
      const wrongTokenText = (await redeem(person._id.toString(), 'not-the-token')).text;
      let userId = person._id.toString();
      let token = 'any-token';
      if (shape === 'valid' || shape === 'wrong' || shape === 'spent') {
        token = await askForLink(person);
      }
      if (shape === 'wrong') {
        token = 'not-the-token';
      }
      if (shape === 'spent') {
        await User.updateOne({ _id: person._id }, { $set: { credentialsChangedAt: new Date() } });
      }
      if (shape === 'expired') {
        token = 'expired-token';
        await Token.create({
          userId: person._id,
          email: person.email,
          type: 'password_reset',
          token: bcrypt.hashSync(token, 10),
          createdAt: new Date(Date.now() - 20 * 60000),
          expiresAt: new Date(Date.now() - 5 * 60000),
        });
      }
      if (shape === 'ghost') {
        userId = new mongoose.Types.ObjectId().toString();
      }

      startCounting();
      const answer = await redeem(userId, token);

      expect(answer.status).toBe(status);
      if (status === 400) {
        expect(answer.text).toBe(wrongTokenText);
      }
      const reads = tokenCalls('findToken').map(([, query]) => query);
      expect(reads).toEqual([
        { userId, type: 'password_reset' },
        { userId, email: null, identifier: null, type: null },
      ]);
      const compares = compareSync.mock.calls;
      expect(compares).toHaveLength(1);
      expect(compares[0][1]).toMatch(/^\$2[aby]\$10\$/);
    },
  );

  /** Resolves to the answer, or to 'held' when it has not arrived after the guard. */
  const answerOrHeld = async (pending) => {
    let timer;
    const guard = new Promise((resolve) => {
      timer = setTimeout(() => resolve('held'), 5000);
    });
    try {
      return await Promise.race([pending.then((answer) => answer), guard]);
    } finally {
      clearTimeout(timer);
    }
  };
  /** A mailer the row holds open: its send settles only when the row releases it. */
  const heldMailers = [];
  const holdMailer = () => {
    const held = {};
    heldMailers.push(held);
    held.called = new Promise((resolveCalled) => {
      mockSendEmail.mockImplementation(() => {
        resolveCalled();
        return new Promise((resolve) => {
          held.release = () => resolve({});
        });
      });
    });
    return held;
  };

  it('W3: a reset request is answered before its e-mail is sent, and the e-mail carries the link', async () => {
    const held = holdMailer();
    const answer = await answerOrHeld(ask('person@example.com'));

    expect(answer).not.toBe('held');
    expect(answer.status).toBe(200);
    expect(answer.body).toEqual({ message: GENERIC });
    await held.called;
    expect(mockSendEmail).toHaveBeenCalledTimes(1);

    held.release();
    await settlePasswordResetDeliveries();
    const { payload } = mockSendEmail.mock.calls[0][0];
    const token = new URL(payload.link).searchParams.get('token');
    expect(await Token.countDocuments({ userId: person._id })).toBe(1);
    mockSendEmail.mockResolvedValue({});
    expect((await redeem(person._id.toString(), token)).status).toBe(200);
  });

  it('W4: a reset is answered before its notice is sent, and the link is gone by the answer', async () => {
    const token = await askForLink(person);
    mockSendEmail.mockClear();
    const held = holdMailer();
    const answer = await answerOrHeld(redeem(person._id.toString(), token));

    expect(answer).not.toBe('held');
    expect(answer.status).toBe(200);
    expect(answer.body).toEqual({ message: 'Password reset was successful' });
    expect(await Token.countDocuments({ userId: person._id })).toBe(0);
    expect(mockSendEmail).toHaveBeenCalledTimes(1);
    expect(mockSendEmail.mock.calls[0][0].subject).toBe('Password Reset Successfully');

    held.release();
    await settlePasswordResetDeliveries();
  });

  it('W5: a failed notice after a reset leaves the reset done and the link gone', async () => {
    const token = await askForLink(person);
    mockSendEmail.mockRejectedValue(new Error('mail provider down'));
    const answer = await redeem(person._id.toString(), token);
    await settlePasswordResetDeliveries();

    expect(answer.status).toBe(200);
    expect(answer.body).toEqual({ message: 'Password reset was successful' });
    const stored = await User.findById(person._id).select('+password').lean();
    expect(bcrypt.compareSync(NEW, stored.password)).toBe(true);
    expect(await Token.countDocuments({ userId: person._id })).toBe(0);
  });
});
