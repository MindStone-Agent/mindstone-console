/**
 * A password reset names one account: its `userId` is one 24-hex string. An array or an object would
 * match several accounts at once, so the reset is refused with the same answer as a wrong token,
 * and no account's password or sessions change.
 *
 * Runs the real auth router, the real reset controller and AuthService, and the real models on an
 * in-memory MongoDB. Only the limiters, the ban check and the reset switch are pass-throughs.
 */
const express = require('express');
const request = require('supertest');
const bcrypt = require('bcryptjs');
const mongoose = require('mongoose');
const { MongoMemoryServer } = require('mongodb-memory-server');
const { createModels } = require('@librechat/data-schemas');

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
    validatePasswordReset: pass,
    requireJwtAuth: pass,
  };
});

const db = require('~/models');
const authRouter = require('./auth');

const RESET_TOKEN = 'own-reset-token';

describe('POST /api/auth/resetPassword names exactly one account', () => {
  let mongoServer;
  let app;
  let User;
  let admin;
  let caller;

  beforeAll(async () => {
    mongoServer = await MongoMemoryServer.create({ instance: { args: ['--nounixsocket'] } });
    await mongoose.connect(mongoServer.getUri());
    createModels(mongoose);
    User = mongoose.models.User;
    app = express();
    app.use(express.json());
    app.use('/api/auth', authRouter);
  });

  afterAll(async () => {
    await mongoose.disconnect();
    await mongoServer?.stop();
  });

  beforeEach(async () => {
    await Promise.all([User.deleteMany({}), mongoose.models.Token.deleteMany({})]);
    admin = await User.create({
      email: 'admin@example.com',
      role: 'ADMIN',
      provider: 'local',
      password: bcrypt.hashSync('admin-password', 4),
    });
    caller = await User.create({
      email: 'caller@example.com',
      role: 'USER',
      provider: 'local',
      password: bcrypt.hashSync('caller-password', 4),
    });
    await db.createToken({
      userId: caller._id,
      email: caller.email,
      type: 'password_reset',
      token: bcrypt.hashSync(RESET_TOKEN, 4),
      createdAt: Date.now(),
      expiresIn: 900,
    });
  });

  const passwordOf = async (user) =>
    (await User.findById(user._id).select('+password').lean()).password;

  it.each([
    [
      'an array of the caller and another account',
      () => [caller._id.toString(), admin._id.toString()],
    ],
    [
      'an array of another account and the caller',
      () => [admin._id.toString(), caller._id.toString()],
    ],
    ['an operator object', () => ({ $in: [caller._id.toString(), admin._id.toString()] })],
    ['a number', () => 12345],
    ['a malformed id', () => `${caller._id.toString()}x`],
  ])('refuses %s, and changes no password', async (_label, userId) => {
    const before = { admin: await passwordOf(admin), caller: await passwordOf(caller) };
    /** The answer to the caller's own id with a wrong token: the one a refused reset always gets. */
    const wrongToken = await request(app)
      .post('/api/auth/resetPassword')
      .send({ userId: caller._id.toString(), token: 'wrong', password: 'a-new-password-1' });
    const response = await request(app)
      .post('/api/auth/resetPassword')
      .send({ userId: userId(), token: RESET_TOKEN, password: 'a-new-password-1' });
    expect(response.status).toBe(400);
    expect(response.status).toBe(wrongToken.status);
    expect(response.text).toBe(wrongToken.text);
    expect(await passwordOf(admin)).toBe(before.admin);
    expect(await passwordOf(caller)).toBe(before.caller);
    expect(await mongoose.models.Token.countDocuments()).toBe(1);
  });

  it("still resets the caller's own password with their own token", async () => {
    const before = await passwordOf(admin);
    const response = await request(app)
      .post('/api/auth/resetPassword')
      .send({ userId: caller._id.toString(), token: RESET_TOKEN, password: 'a-new-password-1' });
    expect(response.status).toBe(200);
    expect(bcrypt.compareSync('a-new-password-1', await passwordOf(caller))).toBe(true);
    expect(await passwordOf(admin)).toBe(before);
  });
});
