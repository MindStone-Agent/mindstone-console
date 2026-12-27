/**
 * A password-reset link is only ever sent by e-mail (console #302). An answer never carries the
 * link or its token; a failed send leaves no usable link behind; and with no e-mail configured both
 * reset routes are refused, with the same answer for every account.
 *
 * Runs the real auth router, the real reset gate, controllers and AuthService, and the real models
 * on an in-memory MongoDB. Only the mailer is replaced (it records what it would send), the app
 * config reads as empty, and the reset limiters and the ban check are pass-throughs.
 */
process.env.DOMAIN_CLIENT = 'http://console.test';

const express = require('express');
const request = require('supertest');
const bcrypt = require('bcryptjs');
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

const mockSendEmail = jest.fn();
jest.mock('~/server/utils', () => ({
  ...jest.requireActual('~/server/utils'),
  sendEmail: (...args) => mockSendEmail(...args),
}));

jest.mock('~/server/services/Config', () => ({
  ...jest.requireActual('~/server/services/Config'),
  getAppConfig: jest.fn(async () => ({})),
}));

const { createModels } = require('@librechat/data-schemas');
const { settlePasswordResetDeliveries } = require('~/server/services/AuthService');
const authRouter = require('./auth');

const EMAIL_VARS = [
  'EMAIL_SERVICE',
  'EMAIL_HOST',
  'EMAIL_FROM',
  'EMAIL_USERNAME',
  'EMAIL_PASSWORD',
  'MAILGUN_API_KEY',
  'MAILGUN_DOMAIN',
];
const noEmail = () => EMAIL_VARS.forEach((name) => delete process.env[name]);
const withSmtp = () => {
  noEmail();
  process.env.EMAIL_HOST = 'smtp.example.com';
  process.env.EMAIL_FROM = 'console@example.com';
};
const GENERIC = 'If an account with that email exists, a password reset link has been sent to it.';

describe('a password-reset link only goes by e-mail', () => {
  let mongoServer;
  let app;
  let User;
  let Token;
  let account;

  beforeAll(async () => {
    process.env.ALLOW_PASSWORD_RESET = 'true';
    mongoServer = await MongoMemoryServer.create({ instance: { args: ['--nounixsocket'] } });
    await mongoose.connect(mongoServer.getUri());
    createModels(mongoose);
    User = mongoose.models.User;
    Token = mongoose.models.Token;
    app = express();
    app.use(express.json());
    app.use('/api/auth', authRouter);
  });

  afterAll(async () => {
    noEmail();
    delete process.env.ALLOW_PASSWORD_RESET;
    await mongoose.disconnect();
    await mongoServer?.stop();
  });

  beforeEach(async () => {
    mockSendEmail.mockReset();
    mockSendEmail.mockResolvedValue({});
    await Promise.all([User.deleteMany({}), Token.deleteMany({})]);
    account = await User.create({
      email: 'person@example.com',
      role: 'USER',
      provider: 'local',
      password: bcrypt.hashSync('old-password-1', 4),
    });
  });

  const passwordOf = async () =>
    (await User.findById(account._id).select('+password').lean()).password;
  const ask = (email) => request(app).post('/api/auth/requestPasswordReset').send({ email });
  const redeem = (token) =>
    request(app)
      .post('/api/auth/resetPassword')
      .send({ userId: account._id.toString(), token, password: 'new-password-1' });

  it('R3a: with no e-mail configured both reset routes are refused, the same for every account', async () => {
    noEmail();
    const known = await ask('person@example.com');
    const unknown = await ask('nobody@example.com');
    expect(known.status).toBe(403);
    expect(unknown.status).toBe(known.status);
    expect(unknown.text).toBe(known.text);
    expect(known.text).not.toMatch(/reset-password|token/i);
    expect(await Token.countDocuments()).toBe(0);
    expect(mockSendEmail).not.toHaveBeenCalled();

    await Token.create({
      userId: account._id,
      email: account.email,
      type: 'password_reset',
      token: bcrypt.hashSync('seeded-token', 4),
      createdAt: Date.now(),
      expiresAt: new Date(Date.now() + 900000),
    });
    const before = await passwordOf();
    const submit = await redeem('seeded-token');
    expect(submit.status).toBe(403);
    expect(submit.text).toBe(known.text);
    expect(await passwordOf()).toBe(before);
    expect(await Token.countDocuments()).toBe(1);
  });

  it('R3b: with e-mail configured the link goes only by e-mail, and the answer is the generic one', async () => {
    withSmtp();
    const known = await ask('person@example.com');
    const unknown = await ask('nobody@example.com');
    expect(known.status).toBe(200);
    expect(known.body).toEqual({ message: GENERIC });
    expect(unknown.status).toBe(200);
    expect(unknown.body).toEqual(known.body);

    // The account's lookup, store and send run after the answer.
    await settlePasswordResetDeliveries();
    expect(mockSendEmail).toHaveBeenCalledTimes(1);
    const [{ email, payload }] = mockSendEmail.mock.calls[0];
    expect(email).toBe('person@example.com');
    const link = new URL(payload.link);
    expect(link.origin).toBe('http://console.test');
    expect(link.pathname).toBe('/reset-password');
    const token = link.searchParams.get('token');
    expect(link.searchParams.get('userId')).toBe(account._id.toString());
    expect(known.text).not.toContain(token);

    const redeemed = await redeem(token);
    expect(redeemed.status).toBe(200);
    expect(bcrypt.compareSync('new-password-1', await passwordOf())).toBe(true);
  });

  it('R3c: a failed send leaves no usable link, and the answer is still the generic one', async () => {
    withSmtp();
    mockSendEmail.mockRejectedValue(
      new Error('mail provider down: http://console.test/reset-password?token=x'),
    );
    const answer = await ask('person@example.com');
    expect(answer.status).toBe(200);
    expect(answer.body).toEqual({ message: GENERIC });
    expect(answer.text).not.toMatch(/reset-password|token|provider/i);
    // The send runs after the answer: wait for it to settle before counting what it left.
    await settlePasswordResetDeliveries();
    expect(mockSendEmail).toHaveBeenCalledTimes(1);
    expect(await Token.countDocuments({ userId: account._id })).toBe(0);
  });

  it('R3d: the reset service mints and returns nothing without e-mail, even past the gate', async () => {
    noEmail();
    const { requestPasswordReset } = require('~/server/services/AuthService');
    const result = await requestPasswordReset({
      body: { email: 'person@example.com' },
      ip: '127.0.0.1',
    });
    expect(result).toEqual({ message: GENERIC });
    await settlePasswordResetDeliveries();
    expect(await Token.countDocuments()).toBe(0);
    expect(mockSendEmail).not.toHaveBeenCalled();
  });
  it('R3i: an account that signs in through an identity provider is sent no link', async () => {
    withSmtp();
    const sso = await User.create({
      email: 'sso@example.com',
      role: 'USER',
      provider: 'openid',
      openidId: 'subject-sso',
    });
    const unknown = await ask('nobody@example.com');
    const answer = await ask('sso@example.com');
    expect(answer.status).toBe(200);
    expect(answer.status).toBe(unknown.status);
    expect(answer.text).toBe(unknown.text);
    await settlePasswordResetDeliveries();
    expect(mockSendEmail).not.toHaveBeenCalled();
    expect(await Token.countDocuments({ userId: sso._id })).toBe(0);
  });

  it.each([
    ['an array of addresses', () => ['person@example.com', 'admin@example.com']],
    ['an operator object', () => ({ $in: ['person@example.com'] })],
    ['an object', () => ({ address: 'person@example.com' })],
    ['a number', () => 12345],
  ])(
    'R3j: an e-mail given as %s gets the unknown-address answer and sends nothing',
    async (_label, email) => {
      withSmtp();
      await User.create({ email: 'admin@example.com', role: 'ADMIN', provider: 'local' });
      const unknown = await ask('nobody@example.com');
      const answer = await ask(email());
      expect(answer.status).toBe(unknown.status);
      expect(answer.text).toBe(unknown.text);
      await settlePasswordResetDeliveries();
      expect(mockSendEmail).not.toHaveBeenCalled();
      expect(await Token.countDocuments()).toBe(0);
    },
  );
});
