/**
 * Signed-in two-factor management is limited per user (console #302): enabling, verifying,
 * confirming, disabling, regenerating backup codes, and the code check on deleting one's own
 * account share one budget per user, 7 requests in 5 minutes by default. Successes count. Once the
 * budget is spent the request is refused before its code is checked, so a correct code changes
 * nothing.
 *
 * Runs the real auth and user routers, the real controllers and the real limiter, on an in-memory
 * MongoDB. The JWT check is replaced by a test header naming the signed-in account, loaded from the
 * database as requireJwtAuth would; the other middleware are pass-throughs.
 */
process.env.CREDS_KEY = 'f'.repeat(64);

const express = require('express');
const request = require('supertest');
const mongoose = require('mongoose');
const { randomBytes } = require('node:crypto');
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
    canDeleteAccount: pass,
    configMiddleware: pass,
    verifyEmailLimiter: pass,
    verifyEmailSubmissionLimiter: pass,
  };
});

jest.mock('./settings', () => require('express').Router());

const { encryptV3, createModels } = require('@librechat/data-schemas');
const { generateTOTP } = require('~/server/services/twoFactorService');
const authRouter = require('./auth');
const userRouter = require('./user');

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
const WRONG = 'wrong1';
const BUDGET = 7;

describe('signed-in two-factor management is limited per user', () => {
  let mongoServer;
  let app;
  let User;

  beforeAll(async () => {
    mongoServer = await MongoMemoryServer.create({ instance: { args: ['--nounixsocket'] } });
    await mongoose.connect(mongoServer.getUri());
    createModels(mongoose);
    User = mongoose.models.User;
    app = express();
    app.use(express.json());
    app.use('/api/auth', authRouter);
    app.use('/api/user', userRouter);
  });

  afterAll(async () => {
    await mongoose.disconnect();
    await mongoServer?.stop();
  });

  let seq = 0;
  const makeUser = async (fields) => {
    seq += 1;
    const user = await User.create({
      email: `limited${seq}@example.com`,
      role: 'USER',
      provider: 'local',
      ...fields,
    });
    return user._id.toString();
  };
  /** Two-factor on, with a secret the row can compute codes for and an earlier accepted code. */
  const enrolled = async () => {
    const secret = newSecret();
    const id = await makeUser({
      twoFactorEnabled: true,
      totpSecret: encryptV3(secret),
      totpLastStep: 1,
      backupCodes: [],
    });
    return { id, secret };
  };
  /** A setup started and not yet confirmed. */
  const pending = async () => {
    const secret = newSecret();
    const id = await makeUser({ twoFactorEnabled: false, pendingTotpSecret: encryptV3(secret) });
    return { id, secret };
  };
  /** Includes the last accepted code's step (console #317): a refused request leaves it too. */
  const stored = (id) =>
    User.findById(id)
      .select('+totpSecret +totpLastStep +backupCodes +pendingTotpSecret +pendingBackupCodes')
      .lean();
  const send = (method, path, id, body) =>
    request(app)[method](path).set({ 'x-test-user': id }).send(body);

  const routes = [
    ['POST /api/auth/2fa/enable (re-enroll)', 'post', '/api/auth/2fa/enable', enrolled],
    ['POST /api/auth/2fa/verify', 'post', '/api/auth/2fa/verify', pending],
    ['POST /api/auth/2fa/confirm', 'post', '/api/auth/2fa/confirm', pending],
    ['POST /api/auth/2fa/disable', 'post', '/api/auth/2fa/disable', enrolled],
    ['POST /api/auth/2fa/backup/regenerate', 'post', '/api/auth/2fa/backup/regenerate', enrolled],
    ['DELETE /api/user/delete', 'delete', '/api/user/delete', enrolled],
  ];

  it.each(routes)(
    'R2a: %s refuses the request after the budget, even with a correct code, and changes nothing',
    async (_label, method, path, make) => {
      const { id, secret } = await make();
      for (let i = 0; i < BUDGET; i++) {
        const answer = await send(method, path, id, { token: WRONG });
        expect(answer.status).not.toBe(429);
      }
      const before = await stored(id);
      const refused = await send(method, path, id, { token: await generateTOTP(secret) });
      expect(refused.status).toBe(429);
      expect(refused.body.code).toBe('TWO_FACTOR_RATE_LIMITED');
      expect(await stored(id)).toEqual(before);
    },
  );

  it('R2b: the routes share one budget per user, and another user keeps theirs', async () => {
    const { id } = await enrolled();
    const spend = [
      ['post', '/api/auth/2fa/disable'],
      ['post', '/api/auth/2fa/disable'],
      ['post', '/api/auth/2fa/backup/regenerate'],
      ['post', '/api/auth/2fa/backup/regenerate'],
      ['post', '/api/auth/2fa/enable'],
      ['delete', '/api/user/delete'],
      ['post', '/api/auth/2fa/confirm'],
    ];
    for (const [method, path] of spend) {
      expect((await send(method, path, id, { token: WRONG })).status).not.toBe(429);
    }
    expect((await send('post', '/api/auth/2fa/verify', id, { token: WRONG })).status).toBe(429);
    expect((await send('delete', '/api/user/delete', id, { token: WRONG })).status).toBe(429);

    const other = await enrolled();
    expect((await send('post', '/api/auth/2fa/disable', other.id, { token: WRONG })).status).toBe(
      401,
    );
  });

  it('R2c: a setup completes within the budget, and its successful requests count', async () => {
    const id = await makeUser({});
    const enable = await send('post', '/api/auth/2fa/enable', id, {});
    expect(enable.status).toBe(200);
    const secret = new URL(enable.body.otpauthUrl).searchParams.get('secret');
    expect(
      (await send('post', '/api/auth/2fa/verify', id, { token: await generateTOTP(secret) }))
        .status,
    ).toBe(200);
    expect(
      (await send('post', '/api/auth/2fa/confirm', id, { token: await generateTOTP(secret) }))
        .status,
    ).toBe(200);
    for (let i = 3; i < BUDGET; i++) {
      expect((await send('post', '/api/auth/2fa/disable', id, { token: WRONG })).status).toBe(401);
    }
    expect((await send('post', '/api/auth/2fa/disable', id, { token: WRONG })).status).toBe(429);
  });
});
