/**
 * Two-factor credentials (console #302): a new secret is 160 bits; backup codes are 128-bit codes,
 * each stored with its own salt; a code admits one sign-in; current secrets and codes keep working
 * until they are replaced; and the regenerate answer carries the new codes and nothing stored.
 *
 * Runs the real auth router, the real two-factor controllers and service, and the real models on
 * an in-memory MongoDB. The JWT check is replaced by a test header naming the signed-in account,
 * loaded from the database as requireJwtAuth would; the sign-in limiters, the ban check and the
 * same-origin check are pass-throughs. The signed-in management limit is the real one.
 */
process.env.CREDS_KEY = 'f'.repeat(64);

const express = require('express');
const request = require('supertest');
const jwt = require('jsonwebtoken');
const mongoose = require('mongoose');
const { createHash, randomBytes } = require('node:crypto');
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

/** A spy on the real account read, so a row can hold two requests inside the same check. */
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

const { encryptV3, decryptV3, createModels } = require('@librechat/data-schemas');
const { generateTOTP } = require('~/server/services/twoFactorService');
const authRouter = require('./auth');

const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
const toBase32 = (bytes) => {
  let bits = 0;
  let value = 0;
  let out = '';
  for (const byte of bytes) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += ALPHABET[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) {
    out += ALPHABET[(value << (5 - bits)) & 31];
  }
  return out;
};
const base32Bytes = (text) => {
  let bits = 0;
  let value = 0;
  let count = 0;
  for (const char of text) {
    value = (value << 5) | ALPHABET.indexOf(char);
    bits += 5;
    if (bits >= 8) {
      count += 1;
      bits -= 8;
    }
  }
  return count;
};
const sha256 = (text) => createHash('sha256').update(text).digest('hex');
/**
 * An authenticator code is accepted once (console #317), so a row that uses two codes mints them
 * for explicit time steps. Each row starts one second into a step, so it never straddles a boundary.
 */
const STEP_MS = 30 * 1000;
const realNow = Date.now.bind(Date);
const codeAt = (secret, offset = 0) => generateTOTP(secret, Date.now() + offset * STEP_MS);
const STRONG_HASH = /^sha256:([a-f0-9]{32}):([a-f0-9]{64})$/;

describe('two-factor credentials through the real auth router', () => {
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
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  afterAll(async () => {
    await mongoose.disconnect();
    await mongoServer?.stop();
  });

  beforeEach(async () => {
    const now = realNow();
    const shift = (Math.floor(now / STEP_MS) + 1) * STEP_MS + 1000 - now;
    jest.spyOn(Date, 'now').mockImplementation(() => realNow() + shift);
    mockAccountReadHook = null;
    await Promise.all([User.deleteMany({}), mongoose.models.Session.deleteMany({})]);
  });

  let seq = 0;
  const makeUser = async (fields = {}) => {
    seq += 1;
    const user = await User.create({
      email: `person${seq}@example.com`,
      role: 'USER',
      provider: 'local',
      ...fields,
    });
    return user._id.toString();
  };
  const stored = (id) =>
    User.findById(id)
      .select('+totpSecret +backupCodes +pendingTotpSecret +pendingBackupCodes')
      .lean();
  const as = (id) => ({ 'x-test-user': id });
  const tempToken = (id) => jwt.sign({ userId: id, twoFAPending: true }, process.env.JWT_SECRET);
  const signIn = (id, body) =>
    request(app)
      .post('/api/auth/2fa/verify-temp')
      .send({ tempToken: tempToken(id), ...body });

  /** An account enrolled before this change: an 80-bit secret and 8-character unsalted codes. */
  const makeCurrentUser = async () => {
    const secret = toBase32(randomBytes(10));
    const codes = Array.from({ length: 3 }, () => randomBytes(4).toString('hex'));
    const id = await makeUser({
      twoFactorEnabled: true,
      totpSecret: encryptV3(secret),
      backupCodes: codes.map((code) => ({ codeHash: sha256(code), used: false, usedAt: null })),
    });
    return { id, secret, codes };
  };

  const enroll = async (id) => {
    const enable = await request(app).post('/api/auth/2fa/enable').set(as(id)).send({});
    expect(enable.status).toBe(200);
    const secret = new URL(enable.body.otpauthUrl).searchParams.get('secret');
    const confirm = await request(app)
      .post('/api/auth/2fa/confirm')
      .set(as(id))
      .send({ token: await codeAt(secret, -1) });
    expect(confirm.status).toBe(200);
    return { secret, codes: enable.body.backupCodes };
  };

  it('R1a: a new secret is 160 bits, and the stored one is that secret', async () => {
    const id = await makeUser();
    const response = await request(app).post('/api/auth/2fa/enable').set(as(id)).send({});
    expect(response.status).toBe(200);
    const secret = new URL(response.body.otpauthUrl).searchParams.get('secret');
    expect(secret).toMatch(/^[A-Z2-7]{32}$/);
    expect(base32Bytes(secret)).toBe(20);
    expect(decryptV3((await stored(id)).pendingTotpSecret)).toBe(secret);
  });

  it('R1b: new backup codes are 128-bit, each stored with its own salt, and sign in once', async () => {
    const id = await makeUser();
    const { codes } = await enroll(id);
    expect(codes).toHaveLength(10);
    codes.forEach((code) => expect(code).toMatch(/^[a-f0-9]{32}$/));
    expect(new Set(codes).size).toBe(10);

    const hashes = (await stored(id)).backupCodes.map((entry) => entry.codeHash);
    expect(hashes).toHaveLength(10);
    const salts = hashes.map((hash) => {
      const match = hash.match(STRONG_HASH);
      expect(match).not.toBeNull();
      return match[1];
    });
    expect(new Set(salts).size).toBe(10);
    hashes.forEach((hash, index) => {
      expect(hash).not.toContain(sha256(codes[index]));
      expect(hash.split(':')[2]).toBe(sha256(`${salts[index]}${codes[index]}`));
    });

    expect((await signIn(id, { backupCode: codes[3] })).status).toBe(200);
    expect((await signIn(id, { backupCode: codes[3] })).status).toBe(401);
  });

  it('R1c: regenerated codes are 128-bit and salted, and sign in', async () => {
    const id = await makeUser();
    const { secret } = await enroll(id);
    const response = await request(app)
      .post('/api/auth/2fa/backup/regenerate')
      .set(as(id))
      .send({ token: await codeAt(secret) });
    expect(response.status).toBe(200);
    expect(response.body.backupCodes).toHaveLength(10);
    response.body.backupCodes.forEach((code) => expect(code).toMatch(/^[a-f0-9]{32}$/));
    const hashes = (await stored(id)).backupCodes.map((entry) => entry.codeHash);
    hashes.forEach((hash) => expect(hash).toMatch(STRONG_HASH));
    expect((await signIn(id, { backupCode: response.body.backupCodes[0] })).status).toBe(200);
  });

  it('R1f: the regenerate answer carries the new codes once, and nothing stored', async () => {
    const id = await makeUser();
    const { secret } = await enroll(id);
    const response = await request(app)
      .post('/api/auth/2fa/backup/regenerate')
      .set(as(id))
      .send({ token: await codeAt(secret) });
    expect(response.status).toBe(200);
    expect(Object.keys(response.body)).toEqual(['backupCodes']);
    const hashes = (await stored(id)).backupCodes.map((entry) => entry.codeHash);
    expect(hashes).toHaveLength(10);
    for (const hash of hashes) {
      expect(response.text).not.toContain(hash.split(':')[1]);
      expect(response.text).not.toContain(hash.split(':')[2]);
    }
  });

  it('R1d: a current secret and current 8-character codes keep working until replaced', async () => {
    const { id, secret, codes } = await makeCurrentUser();
    expect((await signIn(id, { token: await codeAt(secret, -1) })).status).toBe(200);
    expect((await signIn(id, { backupCode: codes[0] })).status).toBe(200);
    expect((await signIn(id, { backupCode: codes[0] })).status).toBe(401);

    const regenerate = await request(app)
      .post('/api/auth/2fa/backup/regenerate')
      .set(as(id))
      .send({ token: await codeAt(secret) });
    expect(regenerate.status).toBe(200);
    regenerate.body.backupCodes.forEach((code) => expect(code).toMatch(/^[a-f0-9]{32}$/));
    (await stored(id)).backupCodes.forEach((entry) => expect(entry.codeHash).toMatch(STRONG_HASH));
    expect((await signIn(id, { backupCode: codes[1] })).status).toBe(401);
    expect((await signIn(id, { backupCode: regenerate.body.backupCodes[0] })).status).toBe(200);
  });

  it('R1e: one backup code admits one of two sign-ins sent at once', async () => {
    const id = await makeUser();
    const { codes } = await enroll(id);
    let arrived = 0;
    let release;
    const bothRead = new Promise((resolve) => {
      release = resolve;
    });
    /** Both requests read the unused code before either marks it used; the second one's write
     *  then follows the first's by a few milliseconds, so it can't pass as the same write. */
    mockAccountReadHook = async (result, args) => {
      if (String(args[0]) !== id || !String(args[1]).includes('+backupCodes')) {
        return result;
      }
      arrived += 1;
      const order = arrived;
      if (arrived >= 2) {
        release();
      }
      await Promise.race([bothRead, new Promise((resolve) => setTimeout(resolve, 3000))]);
      if (order === 2) {
        await new Promise((resolve) => setTimeout(resolve, 25));
      }
      return result;
    };
    const answers = await Promise.all([
      signIn(id, { backupCode: codes[0] }),
      signIn(id, { backupCode: codes[0] }),
    ]);
    expect(arrived).toBe(2);
    expect(answers.map((answer) => answer.status).sort()).toEqual([200, 401]);
    const entry = (await stored(id)).backupCodes[0];
    expect(entry.used).toBe(true);
  });
  it('R1g: a backup code used to re-enroll is spent, and signs in no more', async () => {
    const { id, codes } = await makeCurrentUser();
    const reenroll = await request(app)
      .post('/api/auth/2fa/enable')
      .set(as(id))
      .send({ backupCode: codes[0] });
    expect(reenroll.status).toBe(200);
    expect((await stored(id)).backupCodes[0].used).toBe(true);
    expect(
      (await request(app).post('/api/auth/2fa/enable').set(as(id)).send({ backupCode: codes[0] }))
        .status,
    ).toBe(401);
    expect((await signIn(id, { backupCode: codes[0] })).status).toBe(401);
    expect((await signIn(id, { backupCode: codes[1] })).status).toBe(200);
  });
});
