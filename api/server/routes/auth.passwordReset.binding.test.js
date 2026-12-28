/**
 * A reset link is bound to its account (console #302). A fresh link stores the account's e-mail; a
 * reset writes only to that account, and only while its e-mail and its last credential change are
 * still what the link was issued against; a link with no e-mail is refused; and an account that
 * signs in through an identity provider is never given a password this way. Every refusal gets
 * the answer a wrong token gets, and changes nothing.
 *
 * Runs the real auth, Users-page and password-change routers, the real controllers and services,
 * and the real models on an in-memory MongoDB with the seeded roles. Only the mailer is replaced
 * (it records the link), the JWT check reads a test header naming the signed-in account, and the
 * limiters, the ban check and the reset switch are pass-throughs.
 */
process.env.DOMAIN_CLIENT = 'http://console.test';

const express = require('express');
const request = require('supertest');
const bcrypt = require('bcryptjs');
const mongoose = require('mongoose');
const { SystemRoles } = require('librechat-data-provider');
const { MongoMemoryServer } = require('mongodb-memory-server');

jest.mock('~/server/middleware', () => {
  const pass = (_req, _res, next) => next();
  return {
    requireJwtAuth: async (req, res, next) => {
      const db = require('~/models');
      const id = req.headers['x-test-user'];
      const user = id ? await db.getUserById(id, '-password') : null;
      if (!user) {
        return res.status(401).json({ message: 'Unauthorized' });
      }
      user.id = user._id.toString();
      req.user = user;
      next();
    },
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
    validatePasswordReset: pass,
  };
});

const mockSendEmail = jest.fn();
jest.mock('~/server/utils', () => ({
  ...jest.requireActual('~/server/utils'),
  sendEmail: (...args) => mockSendEmail(...args),
}));

jest.mock('~/server/services/Config', () => ({
  ...jest.requireActual('~/server/services/Config'),
  getAppConfig: jest.fn(async () => ({ fileStrategy: 'local' })),
}));

/** A spy on the real account read, so a row can commit a change between the reset's read and write. */
let mockAccountReadHook = null;
jest.mock('~/models', () => {
  const actual = jest.requireActual('~/models');
  return {
    ...actual,
    getUserById: async (...args) => {
      const result = await actual.getUserById(...args);
      return mockAccountReadHook ? mockAccountReadHook(result, args) : result;
    },
  };
});

const { createModels } = require('@librechat/data-schemas');
const db = require('~/models');
const { settlePasswordResetDeliveries } = require('~/server/services/AuthService');
const authRouter = require('./auth');

const OLD = 'old-password-1';
const NEW = 'new-password-1';

describe('a reset link is bound to its account', () => {
  let mongoServer;
  let app;
  let User;
  let Token;
  let admin;
  let person;
  let wrongTokenText;

  beforeAll(async () => {
    process.env.EMAIL_HOST = 'smtp.example.com';
    process.env.EMAIL_FROM = 'console@example.com';
    mongoServer = await MongoMemoryServer.create({ instance: { args: ['--nounixsocket'] } });
    await mongoose.connect(mongoServer.getUri());
    Object.assign(mongoose.models, createModels(mongoose));
    await db.seedDatabase();
    await mongoose.models.User.init();
    User = mongoose.models.User;
    Token = mongoose.models.Token;
    app = express();
    app.use(express.json());
    app.use('/api/auth', authRouter);
    app.use('/api/mindstone-users', require('./mindstoneUsers'));
    app.use('/api/user/password', require('./mindstonePassword'));
  });

  afterAll(async () => {
    delete process.env.EMAIL_HOST;
    delete process.env.EMAIL_FROM;
    await mongoose.disconnect();
    await mongoServer?.stop();
  });

  const makeAccount = async (fields) =>
    User.create({
      role: SystemRoles.USER,
      provider: 'local',
      emailVerified: true,
      password: bcrypt.hashSync(OLD, 4),
      ...fields,
    });

  beforeEach(async () => {
    mockAccountReadHook = null;
    mockSendEmail.mockReset();
    mockSendEmail.mockResolvedValue({});
    await Promise.all([
      User.deleteMany({}),
      Token.deleteMany({}),
      mongoose.models.Session.deleteMany({}),
    ]);
    admin = await makeAccount({
      name: 'Admin',
      email: 'admin@example.com',
      username: 'admin',
      role: SystemRoles.ADMIN,
    });
    person = await makeAccount({ name: 'Person', email: 'person@example.com', username: 'person' });
    wrongTokenText = (await redeem(person, 'not-the-token')).text;
  });

  const as = (user) => ({ 'x-test-user': user._id.toString() });
  const full = (user) =>
    User.findById(user._id).select('+password +totpSecret +backupCodes').lean();
  const passwordOf = async (user) => (await full(user)).password;
  /** Asks for a link through the real route and returns the token the e-mail carried. */
  const askForLink = async (user) => {
    const answer = await request(app)
      .post('/api/auth/requestPasswordReset')
      .send({ email: user.email });
    expect(answer.status).toBe(200);
    // The lookup, the store and the send run after the answer.
    await settlePasswordResetDeliveries();
    const { payload } = mockSendEmail.mock.calls.at(-1)[0];
    return new URL(payload.link).searchParams.get('token');
  };
  function redeem(user, token) {
    return request(app)
      .post('/api/auth/resetPassword')
      .send({ userId: user._id.toString(), token, password: NEW });
  }
  const expectRefused = async (answer, user, password) => {
    expect(answer.status).toBe(400);
    expect(answer.text).toBe(wrongTokenText);
    if (password !== undefined) {
      expect(bcrypt.compareSync(password, await passwordOf(user))).toBe(true);
    }
  };

  it("R4a: a fresh link stores the account's e-mail, and redeems", async () => {
    const token = await askForLink(person);
    const stored = await Token.findOne({ userId: person._id }).lean();
    expect(stored.type).toBe('password_reset');
    expect(stored.email).toBe('person@example.com');
    expect((await redeem(person, token)).status).toBe(200);
  });

  it("R4b: a link is refused once the account's e-mail has changed", async () => {
    const token = await askForLink(person);
    const moved = await request(app)
      .patch(`/api/mindstone-users/${person._id}`)
      .set(as(admin))
      .send({ email: 'moved@example.com' });
    expect(moved.status).toBe(200);
    await expectRefused(await redeem(person, token), person, OLD);
  });

  it('R4c: a link is refused once the person has changed their own password', async () => {
    const token = await askForLink(person);
    const changed = await request(app)
      .post('/api/user/password')
      .set(as(person))
      .send({ currentPassword: OLD, newPassword: 'self-chosen-1' });
    expect(changed.status).toBe(200);
    await expectRefused(await redeem(person, token), person, 'self-chosen-1');
  });

  it("R4c': a link is refused once an Admin has reset the password", async () => {
    const token = await askForLink(person);
    const reset = await request(app)
      .post(`/api/mindstone-users/${person._id}/reset-password`)
      .set(as(admin))
      .send({});
    expect(reset.status).toBe(200);
    await expectRefused(await redeem(person, token), person, reset.body.temporaryPassword);
  });

  it('R4d: a credential change committed between the reset read and its write wins', async () => {
    const token = await askForLink(person);
    let temporary;
    mockAccountReadHook = async (result, args) => {
      if (
        temporary === undefined &&
        String(args[0]) === person._id.toString() &&
        String(args[1]).includes('credentialsChangedAt')
      ) {
        temporary = null;
        const reset = await request(app)
          .post(`/api/mindstone-users/${person._id}/reset-password`)
          .set(as(admin))
          .send({});
        expect(reset.status).toBe(200);
        temporary = reset.body.temporaryPassword;
      }
      return result;
    };
    const answer = await redeem(person, token);
    expect(typeof temporary).toBe('string');
    await expectRefused(answer, person, temporary);
  });

  it.each([
    ['a typed link with no e-mail', { type: 'password_reset' }],
    ['an untyped link with no e-mail', { type: null, identifier: null }],
  ])('R4e: %s is refused', async (_label, shape) => {
    await Token.create({
      userId: person._id,
      email: null,
      ...shape,
      token: bcrypt.hashSync('legacy-token', 4),
      createdAt: Date.now(),
      expiresAt: new Date(Date.now() + 900000),
    });
    await expectRefused(await redeem(person, 'legacy-token'), person, OLD);
    expect(await Token.countDocuments({ userId: person._id })).toBe(1);
  });

  it('R4f: an account that signs in through an identity provider is never given a password', async () => {
    const sso = await User.create({
      name: 'Single Sign-On',
      email: 'sso@example.com',
      username: 'sso',
      role: SystemRoles.USER,
      provider: 'openid',
      openidId: 'subject-1',
      emailVerified: true,
    });
    await Token.create({
      userId: sso._id,
      email: sso.email,
      type: 'password_reset',
      token: bcrypt.hashSync('sso-token', 4),
      createdAt: Date.now(),
      expiresAt: new Date(Date.now() + 900000),
    });
    const before = await full(sso);
    await expectRefused(await redeem(sso, 'sso-token'));
    expect(await full(sso)).toEqual(before);
  });

  it('R4g: a reset writes only to its account and records the credential change', async () => {
    const token = await askForLink(person);
    const issued = (await Token.findOne({ userId: person._id }).lean()).createdAt;
    const adminBefore = await full(admin);
    expect((await redeem(person, token)).status).toBe(200);
    const after = await full(person);
    expect(bcrypt.compareSync(NEW, after.password)).toBe(true);
    expect(after.credentialsChangedAt).toBeInstanceOf(Date);
    expect(after.credentialsChangedAt.getTime()).toBeGreaterThan(new Date(issued).getTime());
    expect(await full(admin)).toEqual(adminBefore);
    expect(await Token.countDocuments({ userId: person._id })).toBe(0);
    await expectRefused(await redeem(person, token), person, NEW);
  });

  it('R4k: a reset link is accepted only before it expires', async () => {
    await Token.create({
      userId: person._id,
      email: person.email,
      type: 'password_reset',
      token: bcrypt.hashSync('expired-token', 4),
      createdAt: new Date(Date.now() - 20 * 60000),
      expiresAt: new Date(Date.now() - 1000),
    });
    await expectRefused(await redeem(person, 'expired-token'));
    expect(bcrypt.compareSync(OLD, await passwordOf(person))).toBe(true);
  });

  it('R4h: an account an Admin creates starts with its credential change recorded', async () => {
    const created = await request(app).post('/api/mindstone-users').set(as(admin)).send({
      name: 'New Person',
      email: 'new@example.com',
      username: 'newperson',
      role: SystemRoles.USER,
    });
    expect(created.status).toBe(201);
    const stored = await User.findOne({ email: 'new@example.com' }).lean();
    expect(stored.credentialsChangedAt).toBeInstanceOf(Date);
  });
  it("R4i: a link is refused once the operator's reset script has set the password", async () => {
    const token = await askForLink(person);
    const { setLocalPassword } = require('../../../config/reset-password');
    expect(await setLocalPassword(person.email, 'operator-chosen-1')).toEqual({ ok: true });
    await expectRefused(await redeem(person, token), person, 'operator-chosen-1');
  });

  it("R4j: the operator's reset script refuses an account that signs in with single sign-on", async () => {
    const sso = await User.create({
      name: 'Single Sign-On',
      email: 'sso-script@example.com',
      username: 'ssoscript',
      role: SystemRoles.USER,
      provider: 'openid',
      openidId: 'subject-script',
      emailVerified: true,
    });
    const before = await full(sso);
    const { setLocalPassword } = require('../../../config/reset-password');
    const result = await setLocalPassword(sso.email, 'operator-chosen-1');
    expect(result.ok).toBe(false);
    expect(result.error).toContain('signs in with single sign-on');
    expect(result.error).toContain('would not be used');
    expect(await full(sso)).toEqual(before);
  });
});
