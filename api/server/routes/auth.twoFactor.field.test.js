/**
 * The time step of the last accepted authenticator code (console #317) is not selected by default,
 * and no answer that returns an account includes it. Each row has a code accepted first, so the step
 * is stored, and then checks the raw text of the answers: two-factor and password sign-in, refresh,
 * GET /api/user, the admin account reads and the two-factor routes.
 *
 * Runs the real auth, user, admin sign-in and Users routers, the real controllers, models, password
 * strategy and capability checks (with the seeded roles) on an in-memory MongoDB. The JWT check is
 * replaced by a test header naming the signed-in account, loaded from the database as
 * requireJwtAuth would; the sign-in limiters, the ban check and the same-origin check are
 * pass-throughs.
 */
process.env.CREDS_KEY = 'f'.repeat(64);

const express = require('express');
const request = require('supertest');
const jwt = require('jsonwebtoken');
const bcrypt = require('bcryptjs');
const passport = require('passport');
const mongoose = require('mongoose');
const { randomBytes } = require('node:crypto');
const { MongoMemoryServer } = require('mongodb-memory-server');
const { SystemRoles } = require('librechat-data-provider');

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
    requireLocalAuth: jest.requireActual('~/server/middleware/requireLocalAuth'),
    logHeaders: pass,
    requireSameOrigin: pass,
    loginLimiter: pass,
    setTwoFactorTempUser: pass,
    twoFactorTempLimiter: pass,
    checkBan: pass,
    checkDomainAllowed: pass,
    validateEmailLogin: pass,
    requireLdapAuth: pass,
    registerLimiter: pass,
    checkInviteUser: pass,
    validateRegistration: pass,
    resetPasswordLimiter: pass,
    resetPasswordSubmissionLimiter: pass,
    validatePasswordReset: pass,
    canDeleteAccount: pass,
    configMiddleware: pass,
    verifyEmailLimiter: pass,
    verifyEmailSubmissionLimiter: pass,
  };
});

jest.mock('./settings', () => require('express').Router());

const { encryptV3, createModels } = require('@librechat/data-schemas');
const { generateTOTP } = require('~/server/services/twoFactorService');

const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
const newSecret = () => {
  let bits = 0;
  let value = 0;
  let out = '';
  for (const byte of randomBytes(20)) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += ALPHABET[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  return out;
};
const STEP_MS = 30 * 1000;
const realNow = Date.now.bind(Date);
const codeAt = (secret, offset = 0) => generateTOTP(secret, Date.now() + offset * STEP_MS);
const PASSWORD = 'Typed-pass-123';
const FIELD = 'totpLastStep';

describe('the stored step of the last accepted code is absent from every answer that returns an account', () => {
  let mongoServer;
  let app;
  let User;

  beforeAll(async () => {
    mongoServer = await MongoMemoryServer.create({ instance: { args: ['--nounixsocket'] } });
    await mongoose.connect(mongoServer.getUri());
    createModels(mongoose);
    User = mongoose.models.User;
    await require('~/models').seedDatabase();
    passport.use(require('~/strategies/localStrategy')());
    app = express();
    app.use(express.json());
    app.use('/api/auth', require('./auth'));
    app.use('/api/user', require('./user'));
    app.use('/api/admin/auth', require('./admin/auth'));
    app.use('/api/admin/users', require('./admin/users'));
    app.use('/api/mindstone-users', require('./mindstoneUsers'));
  });

  afterAll(async () => {
    await mongoose.disconnect();
    await mongoServer?.stop();
  });

  beforeEach(async () => {
    const now = realNow();
    const shift = (Math.floor(now / STEP_MS) + 1) * STEP_MS + 1000 - now;
    jest.spyOn(Date, 'now').mockImplementation(() => realNow() + shift);
    await Promise.all([User.deleteMany({}), mongoose.models.Session.deleteMany({})]);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  let seq = 0;
  /** An account with a password and two-factor on. */
  const enrolled = async (fields = {}) => {
    seq += 1;
    const secret = newSecret();
    const user = await User.create({
      name: `field${seq}`,
      username: `field${seq}`,
      email: `field${seq}@example.com`,
      role: SystemRoles.USER,
      provider: 'local',
      emailVerified: true,
      password: await bcrypt.hash(PASSWORD, 4),
      twoFactorEnabled: true,
      totpSecret: encryptV3(secret),
      backupCodes: [],
      ...fields,
    });
    return { id: user._id.toString(), email: user.email, secret };
  };
  const storedStep = async (id) => (await User.findById(id).select(`+${FIELD}`).lean())?.[FIELD];
  const as = (id) => ({ 'x-test-user': id });
  const tempToken = (id) => jwt.sign({ userId: id, twoFAPending: true }, process.env.JWT_SECRET);
  const signIn = (id, token) =>
    request(app)
      .post('/api/auth/2fa/verify-temp')
      .send({ tempToken: tempToken(id), token });
  /** An account whose step is stored: a code was accepted at sign-in. */
  const withStep = async (fields) => {
    const account = await enrolled(fields);
    const answer = await signIn(account.id, await codeAt(account.secret, -1));
    expect(answer.status).toBe(200);
    expect(await storedStep(account.id)).toEqual(expect.any(Number));
    return { ...account, signInAnswer: answer };
  };
  const expectAbsent = (answer, status = 200) => {
    expect(answer.status).toBe(status);
    expect(answer.text.length).toBeGreaterThan(0);
    expect(answer.text).not.toContain(FIELD);
  };

  it('F1a: the two-factor sign-in answer does not carry the step', async () => {
    const { id, secret } = await withStep();
    /** A second sign-in reads the account with a step already stored. */
    const answer = await signIn(id, await codeAt(secret, 0));
    expect(answer.body.user).toEqual(expect.objectContaining({ email: expect.any(String) }));
    expectAbsent(answer);
  });

  it('F1b: a password sign-in answer does not carry the step, with two-factor on or after it is turned off', async () => {
    const { id, email, secret } = await withStep();
    const pending = await request(app).post('/api/auth/login').send({ email, password: PASSWORD });
    expectAbsent(pending);
    expect(pending.body.twoFAPending).toBe(true);

    const disable = await request(app)
      .post('/api/auth/2fa/disable')
      .set(as(id))
      .send({ token: await codeAt(secret) });
    expect(disable.status).toBe(200);
    expect(disable.text).not.toContain(FIELD);
    /** Turning two-factor off leaves the stored step in place. */
    expect(await storedStep(id)).toEqual(expect.any(Number));
    const login = await request(app).post('/api/auth/login').send({ email, password: PASSWORD });
    expect(login.body.user).toEqual(expect.objectContaining({ email }));
    expectAbsent(login);
  });

  it('F1c: the refresh answer does not carry the step', async () => {
    const { signInAnswer } = await withStep();
    const cookie = (signInAnswer.headers['set-cookie'] ?? []).map((line) => line.split(';')[0]);
    expect(cookie.some((pair) => pair.startsWith('refreshToken='))).toBe(true);
    const refresh = await request(app).post('/api/auth/refresh').set('Cookie', cookie.join('; '));
    expect(refresh.body.user).toEqual(expect.objectContaining({ email: expect.any(String) }));
    expectAbsent(refresh);
  });

  it('F1d: GET /api/user does not carry the step', async () => {
    /** This answer can't carry the field whatever the schema says: it is built from a list of fields. */
    const { id } = await withStep();
    const answer = await request(app).get('/api/user').set(as(id));
    expect(answer.body.email).toEqual(expect.any(String));
    expectAbsent(answer);
  });

  it("F1e: the admin account reads do not carry the step, nor an Admin's own sign-in check", async () => {
    const admin = await withStep({ role: SystemRoles.ADMIN });
    const other = await withStep();
    const verify = await request(app).get('/api/admin/auth/verify').set(as(admin.id));
    expect(verify.body.user).toEqual(expect.objectContaining({ email: admin.email }));
    expectAbsent(verify);
    for (const path of ['/api/mindstone-users', '/api/admin/users']) {
      const list = await request(app).get(path).set(as(admin.id));
      expect(list.text).toContain(other.email);
      expectAbsent(list);
    }
    const search = await request(app)
      .get('/api/admin/users/search')
      .query({ q: other.email })
      .set(as(admin.id));
    expect(search.text).toContain(other.email);
    expectAbsent(search);
    const edit = await request(app)
      .patch(`/api/mindstone-users/${other.id}`)
      .set(as(admin.id))
      .send({ name: 'Renamed' });
    expect(edit.body.user).toEqual(expect.objectContaining({ name: 'Renamed' }));
    expectAbsent(edit);
  });

  it('F1f: no two-factor route answer carries the step', async () => {
    /** These answers can't carry the field whatever the schema says: none of them returns an account. */
    const { id, secret } = await withStep();
    const enable = await request(app)
      .post('/api/auth/2fa/enable')
      .set(as(id))
      .send({ token: await codeAt(secret) });
    expectAbsent(enable);
    const staged = new URL(enable.body.otpauthUrl).searchParams.get('secret');
    const verify = await request(app)
      .post('/api/auth/2fa/verify')
      .set(as(id))
      .send({ token: await codeAt(staged) });
    expect(verify.status).toBe(200);
    expect(verify.text).not.toContain(FIELD);
    const confirm = await request(app)
      .post('/api/auth/2fa/confirm')
      .set(as(id))
      .send({ token: await codeAt(staged) });
    expect(confirm.status).toBe(200);
    expect(confirm.text).not.toContain(FIELD);
    const regenerate = await request(app)
      .post('/api/auth/2fa/backup/regenerate')
      .set(as(id))
      .send({ token: await codeAt(staged, 1) });
    expectAbsent(regenerate);
    const refused = await request(app)
      .delete('/api/user/delete')
      .set(as(id))
      .send({ token: await codeAt(staged, 1) });
    expectAbsent(refused, 401);
    expect(await storedStep(id)).toEqual(expect.any(Number));
  });
});
