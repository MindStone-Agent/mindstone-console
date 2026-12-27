/**
 * An authenticator code is accepted once (console #317). Each account stores the time step of its
 * last accepted code, and a code is accepted only for a later step, on every route that checks a
 * code: sign-in, enable, verify, confirm, disable, regenerate backup codes and account deletion.
 * The step is recorded in the same atomic write that accepts the code, so two requests with one
 * code admit one, and a second use gets exactly the answer a wrong code gets on that route.
 *
 * Runs the real auth and user routers, the real controllers, service and models, and the real
 * management limiter, on an in-memory MongoDB. The JWT check is replaced by a test header naming the
 * signed-in account, loaded from the database as requireJwtAuth would; the sign-in limiters, the ban
 * check and the same-origin check are pass-throughs, except in L2, which runs the real sign-in
 * limiter. Each row starts one second into a time step, and codes are minted for explicit steps.
 */
process.env.CREDS_KEY = 'f'.repeat(64);

const express = require('express');
const request = require('supertest');
const jwt = require('jsonwebtoken');
const mongoose = require('mongoose');
const { randomBytes } = require('node:crypto');
const { MongoMemoryServer } = require('mongodb-memory-server');

/** L2 turns on the real sign-in limiter. */
let mockRealSignInLimiter = false;
jest.mock('~/server/middleware', () => {
  const pass = (_req, _res, next) => next();
  const realInL2 = (path) => (req, res, next) =>
    mockRealSignInLimiter ? jest.requireActual(path)(req, res, next) : next();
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
    setTwoFactorTempUser: realInL2('~/server/middleware/setTwoFactorTempUser'),
    twoFactorTempLimiter: realInL2('~/server/middleware/limiters/twoFactorTempLimiter'),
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

/**
 * The real models, watched: a row can hold requests just before (or after) an account access, so
 * two requests meet inside the same check.
 */
let mockHold = null;
jest.mock('~/models', () => {
  const actual = jest.requireActual('~/models');
  const watched =
    (name) =>
    async (...args) => {
      if (mockHold) {
        await mockHold(name, args, 'before');
      }
      const result = await actual[name](...args);
      if (mockHold) {
        await mockHold(name, args, 'after');
      }
      return result;
    };
  return {
    ...actual,
    getUserById: watched('getUserById'),
    updateUser: watched('updateUser'),
    consumeTOTPStep: watched('consumeTOTPStep'),
  };
});

const { encryptV3, createModels } = require('@librechat/data-schemas');
const { generateTOTP, generateBackupCodes } = require('~/server/services/twoFactorService');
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

const STEP_MS = 30 * 1000;
const BUDGET = 7;
const realNow = Date.now.bind(Date);
let clockShift = 0;
/** The time step `offset` steps from now. */
const stepAt = (offset = 0) => Math.floor(Date.now() / STEP_MS) + offset;
/** The code for the time step `offset` steps from now. */
const codeAt = (secret, offset = 0) => generateTOTP(secret, Date.now() + offset * STEP_MS);
/** A six-digit code that matches none of the steps within reach. */
const wrongCode = async (secret) => {
  const near = new Set(await Promise.all([-2, -1, 0, 1, 2].map((k) => codeAt(secret, k))));
  for (let n = 0; ; n++) {
    const code = String(n).padStart(6, '0');
    if (!near.has(code)) {
      return code;
    }
  }
};
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

describe('an authenticator code is accepted once', () => {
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

  beforeEach(async () => {
    const now = realNow();
    clockShift = (Math.floor(now / STEP_MS) + 1) * STEP_MS + 1000 - now;
    jest.spyOn(Date, 'now').mockImplementation(() => realNow() + clockShift);
    mockHold = null;
    mockRealSignInLimiter = false;
    /** Rows on the last Admin need no other Admin in the database. */
    await User.deleteMany({});
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  let seq = 0;
  const makeUser = async (fields) => {
    seq += 1;
    const user = await User.create({
      email: `once${seq}@example.com`,
      role: 'USER',
      provider: 'local',
      ...fields,
    });
    return user._id.toString();
  };
  /** Two-factor on, with a live secret the row can compute codes for. */
  const enrolled = async (fields = {}) => {
    const secret = newSecret();
    const id = await makeUser({
      twoFactorEnabled: true,
      totpSecret: encryptV3(secret),
      backupCodes: [],
      ...fields,
    });
    return { id, secret };
  };
  /** A first setup started and not yet confirmed: only a staged secret. */
  const staged = async () => {
    const secret = newSecret();
    const id = await makeUser({ twoFactorEnabled: false, pendingTotpSecret: encryptV3(secret) });
    return { id, secret };
  };
  /** The only Admin: deleting the account passes the code check, then is refused (409). */
  const lastAdmin = () => enrolled({ role: 'ADMIN' });
  const stored = (id) =>
    User.findById(id)
      .select('+totpSecret +totpLastStep +backupCodes +pendingTotpSecret +pendingBackupCodes')
      .lean();
  const lastStep = async (id) => (await stored(id))?.totpLastStep;
  /**
   * What a code check could change: the secrets, the codes, the step and whether two-factor is on.
   * (A sign-in also records its time in the background, so the whole account is not compared.)
   */
  const twoFactorState = async (id) => {
    const account = await stored(id);
    if (!account) {
      return null;
    }
    const { totpSecret, totpLastStep, backupCodes, pendingTotpSecret, pendingBackupCodes } =
      account;
    return {
      twoFactorEnabled: account.twoFactorEnabled,
      totpSecret,
      totpLastStep,
      backupCodes,
      pendingTotpSecret,
      pendingBackupCodes,
    };
  };

  const tempToken = (id) => jwt.sign({ userId: id, twoFAPending: true }, process.env.JWT_SECRET);
  const signIn = (id, body) =>
    request(app)
      .post('/api/auth/2fa/verify-temp')
      .send({ tempToken: tempToken(id), ...body });
  const send = (method, path, id, body) =>
    request(app)[method](path).set({ 'x-test-user': id }).send(body);
  const routeCall = (method, path) => (id, token, extra) =>
    send(method, path, id, { token, ...extra });
  const signInCall = (id, token, extra) => signIn(id, { token, ...extra });

  const ENABLE = routeCall('post', '/api/auth/2fa/enable');
  const VERIFY = routeCall('post', '/api/auth/2fa/verify');
  const CONFIRM = routeCall('post', '/api/auth/2fa/confirm');
  const DISABLE = routeCall('post', '/api/auth/2fa/disable');
  const REGENERATE = routeCall('post', '/api/auth/2fa/backup/regenerate');
  const DELETE = routeCall('delete', '/api/user/delete');

  /**
   * Holds every request at its first account access after its code matched (the step's
   * compare-and-set, the guarded promotion that records a step, or any read of the stored step),
   * until two have arrived. Returns how many arrived.
   */
  const holdTwo = (id) => {
    let arrived = 0;
    let release;
    const both = new Promise((resolve) => {
      release = resolve;
    });
    mockHold = async (name, args, phase) => {
      if (phase !== 'before' || String(args[0]) !== id) {
        return;
      }
      const critical =
        name === 'consumeTOTPStep' ||
        (name === 'updateUser' && args[1] != null && 'totpLastStep' in args[1]) ||
        (name === 'getUserById' && String(args[1]).includes('totpLastStep'));
      if (!critical) {
        return;
      }
      arrived += 1;
      if (arrived >= 2) {
        release();
      }
      await Promise.race([both, sleep(3000)]);
    };
    return () => arrived;
  };

  /**
   * Each path that checks a code. `ok` is the answer when the code is accepted. `rearm` puts back
   * what a success took away, so the same route checks a code again.
   */
  const PATHS = [
    { label: 'P1 sign-in', make: enrolled, call: signInCall, ok: 200 },
    { label: 'P2 enable (re-enroll)', make: enrolled, call: ENABLE, ok: 200 },
    { label: 'P3 verify (live secret)', make: enrolled, call: VERIFY, ok: 200 },
    { label: 'P4 confirm (live secret)', make: enrolled, call: CONFIRM, ok: 200 },
    { label: 'P5 confirm (staged secret)', make: staged, call: CONFIRM, ok: 200 },
    {
      label: 'P6 disable',
      make: enrolled,
      call: DISABLE,
      ok: 200,
      /** Two-factor back on with the same secret: the stored step outlives a disable. */
      rearm: (id, before) =>
        User.updateOne(
          { _id: id },
          { $set: { twoFactorEnabled: true, totpSecret: before.totpSecret } },
        ),
    },
    { label: 'P7 regenerate backup codes', make: enrolled, call: REGENERATE, ok: 200 },
    /** The code check passes, then the last-Admin rule refuses; the code stays spent. */
    { label: 'P8 delete account', make: lastAdmin, call: DELETE, ok: 409 },
  ];

  it.each(PATHS)('A-a: $label accepts a fresh code and records its step', async (path) => {
    const { id, secret } = await path.make();
    const answer = await path.call(id, await codeAt(secret));
    expect(answer.status).toBe(path.ok);
    expect(await lastStep(id)).toBe(stepAt(0));
  });

  it.each(PATHS)(
    'A-b: $label refuses the same code again with its wrong-code answer, and changes nothing',
    async (path) => {
      const { id, secret } = await path.make();
      const original = await stored(id);
      const code = await codeAt(secret);
      expect((await path.call(id, code)).status).toBe(path.ok);
      await path.rearm?.(id, original);
      const before = await twoFactorState(id);
      const wrong = await path.call(id, await wrongCode(secret));
      expect(wrong.status).not.toBe(path.ok);
      const replay = await path.call(id, code);
      expect(replay.status).toBe(wrong.status);
      expect(replay.text).toBe(wrong.text);
      expect(await twoFactorState(id)).toEqual(before);
      expect(before.totpLastStep).toBe(stepAt(0));
    },
  );

  it.each(PATHS)(
    'A-c: $label admits one of two requests sent at once with one code',
    async (path) => {
      const { id, secret } = await path.make();
      const wrong = await path.call(id, await wrongCode(secret));
      const code = await codeAt(secret);
      const arrived = holdTwo(id);
      const answers = await Promise.all([path.call(id, code), path.call(id, code)]);
      mockHold = null;
      expect(arrived()).toBeGreaterThanOrEqual(2);
      expect(answers.map((answer) => answer.status).sort()).toEqual([path.ok, wrong.status].sort());
      expect(answers.find((answer) => answer.status !== path.ok).text).toBe(wrong.text);
      expect(await lastStep(id)).toBe(stepAt(0));
    },
  );

  it('A-c: P7 regenerate backup codes stores the one admitted set', async () => {
    const { id, secret } = await enrolled();
    const code = await codeAt(secret);
    holdTwo(id);
    const answers = await Promise.all([REGENERATE(id, code), REGENERATE(id, code)]);
    mockHold = null;
    const admitted = answers.filter((answer) => answer.status === 200);
    expect(admitted).toHaveLength(1);
    expect((await stored(id)).backupCodes).toHaveLength(admitted[0].body.backupCodes.length);
    expect((await signIn(id, { backupCode: admitted[0].body.backupCodes[0] })).status).toBe(200);
  });

  it.each(PATHS)(
    'Z1: $label refuses a code for an earlier step than the stored one with its wrong-code answer, and changes nothing',
    async (path) => {
      const { id, secret } = await path.make();
      const original = await stored(id);
      expect((await path.call(id, await codeAt(secret, 0))).status).toBe(path.ok);
      await path.rearm?.(id, original);
      const before = await twoFactorState(id);
      const wrong = await path.call(id, await wrongCode(secret));
      const earlier = await path.call(id, await codeAt(secret, -1));
      expect(earlier.status).toBe(wrong.status);
      expect(earlier.text).toBe(wrong.text);
      expect(await twoFactorState(id)).toEqual(before);
    },
  );

  it('D1: a code one step behind is accepted, then the current one, then not the behind one again', async () => {
    const { id, secret } = await enrolled();
    const behind = await codeAt(secret, -1);
    expect((await signIn(id, { token: behind })).status).toBe(200);
    expect(await lastStep(id)).toBe(stepAt(-1));
    expect((await signIn(id, { token: await codeAt(secret) })).status).toBe(200);
    expect(await lastStep(id)).toBe(stepAt(0));
    expect((await signIn(id, { token: behind })).status).toBe(401);
  });

  it('D2: a code one step ahead is accepted, and then the current and the behind codes are not', async () => {
    const { id, secret } = await enrolled();
    expect((await signIn(id, { token: await codeAt(secret, 1) })).status).toBe(200);
    expect((await signIn(id, { token: await codeAt(secret) })).status).toBe(401);
    expect((await signIn(id, { token: await codeAt(secret, -1) })).status).toBe(401);
    expect(await lastStep(id)).toBe(stepAt(1));
  });

  it('D3: the window stays one step either side, and a refused code records nothing', async () => {
    const { id, secret } = await enrolled();
    expect((await signIn(id, { token: await codeAt(secret, -2) })).status).toBe(401);
    expect((await signIn(id, { token: await codeAt(secret, 2) })).status).toBe(401);
    expect(await lastStep(id)).toBeUndefined();
    expect((await signIn(id, { token: await codeAt(secret) })).status).toBe(200);
    expect(await lastStep(id)).toBe(stepAt(0));
  });

  it.each([
    ['enable', ENABLE],
    ['verify', VERIFY],
    ['confirm', CONFIRM],
    ['disable', DISABLE],
    ['regenerate backup codes', REGENERATE],
    ['delete account', DELETE],
  ])(
    'X1: a code accepted at sign-in is refused at %s with its wrong-code answer',
    async (_name, call) => {
      const { id, secret } = await enrolled();
      const code = await codeAt(secret);
      expect((await signIn(id, { token: code })).status).toBe(200);
      const before = await twoFactorState(id);
      const wrong = await call(id, await wrongCode(secret));
      const replay = await call(id, code);
      expect(replay.status).toBe(wrong.status);
      expect(replay.text).toBe(wrong.text);
      expect(await twoFactorState(id)).toEqual(before);
    },
  );

  it('V1: a setup verifies and confirms with one code, and records its step once, at confirm', async () => {
    const { id, secret } = await staged();
    const code = await codeAt(secret, -1);
    expect((await VERIFY(id, code)).status).toBe(200);
    expect(await lastStep(id)).toBeUndefined();
    expect((await CONFIRM(id, code)).status).toBe(200);
    const account = await stored(id);
    expect(account.twoFactorEnabled).toBe(true);
    expect(account.totpLastStep).toBe(stepAt(-1));
  });

  it.each([
    ['confirm', CONFIRM],
    ['verify', VERIFY],
    ['sign-in', signInCall],
    ['enable', ENABLE],
    ['disable', DISABLE],
    ['regenerate backup codes', REGENERATE],
    ['delete account', DELETE],
  ])(
    'V2: a code a setup verified and then confirmed is refused at %s afterwards, with its wrong-code answer',
    async (_name, call) => {
      const { id, secret } = await staged();
      const code = await codeAt(secret);
      expect((await VERIFY(id, code)).status).toBe(200);
      expect((await CONFIRM(id, code)).status).toBe(200);
      const before = await twoFactorState(id);
      const wrong = await call(id, await wrongCode(secret));
      const replay = await call(id, code);
      expect(replay.status).toBe(wrong.status);
      expect(replay.text).toBe(wrong.text);
      expect(await twoFactorState(id)).toEqual(before);
      expect(before.totpLastStep).toBe(stepAt(0));
    },
  );

  it('E1: the code that confirmed a first setup does not then sign in', async () => {
    const { id, secret } = await staged();
    const code = await codeAt(secret);
    expect((await CONFIRM(id, code)).status).toBe(200);
    const wrong = await signIn(id, { token: await wrongCode(secret) });
    const replay = await signIn(id, { token: code });
    expect(replay.status).toBe(401);
    expect(replay.text).toBe(wrong.text);
  });

  it("E2: re-enrolling keeps the live step until confirm, which replaces it with the confirming code's step", async () => {
    const { id, secret: oldSecret } = await enrolled();
    const enableCode = await codeAt(oldSecret, 1);
    const enable = await ENABLE(id, enableCode);
    expect(enable.status).toBe(200);
    const newSecretText = new URL(enable.body.otpauthUrl).searchParams.get('secret');
    expect(await lastStep(id)).toBe(stepAt(1));
    expect((await signIn(id, { token: enableCode })).status).toBe(401);

    const confirmCode = await codeAt(newSecretText, -1);
    expect((await CONFIRM(id, confirmCode)).status).toBe(200);
    expect(await lastStep(id)).toBe(stepAt(-1));
    expect((await signIn(id, { token: await codeAt(oldSecret, 1) })).status).toBe(401);
    expect((await signIn(id, { token: confirmCode })).status).toBe(401);
    expect((await signIn(id, { token: await codeAt(newSecretText) })).status).toBe(200);
    expect(await lastStep(id)).toBe(stepAt(0));
  });

  it('E3: a sign-in that read the old secret before a re-enroll confirmed is refused after it', async () => {
    const { id, secret: oldSecret } = await enrolled();
    const enable = await ENABLE(id, await codeAt(oldSecret, -1));
    expect(enable.status).toBe(200);
    const newSecretText = new URL(enable.body.otpauthUrl).searchParams.get('secret');

    let reached;
    const signInRead = new Promise((resolve) => {
      reached = resolve;
    });
    let release;
    const promoted = new Promise((resolve) => {
      release = resolve;
    });
    mockHold = async (name, args, phase) => {
      if (
        name === 'getUserById' &&
        phase === 'after' &&
        String(args[0]) === id &&
        args[1] === '+totpSecret +backupCodes'
      ) {
        reached();
        await Promise.race([promoted, sleep(3000)]);
      }
    };
    const pendingSignIn = signIn(id, { token: await codeAt(oldSecret) }).then((answer) => answer);
    await Promise.race([signInRead, sleep(3000)]);
    expect((await CONFIRM(id, await codeAt(newSecretText, -1))).status).toBe(200);
    release();
    const answer = await pendingSignIn;
    mockHold = null;
    expect(answer.status).toBe(401);
    expect(await lastStep(id)).toBe(stepAt(-1));
  });

  const withBackupCodes = async () => {
    const { plainCodes, codeObjects } = await generateBackupCodes();
    const account = await enrolled({ backupCodes: codeObjects });
    return { ...account, codes: plainCodes };
  };

  it.each([
    ['sign-in', signInCall],
    ['disable', DISABLE],
  ])(
    'B1: at %s a used code sent with a good backup code is refused, and the backup code stays unspent',
    async (_name, call) => {
      const { id, secret, codes } = await withBackupCodes();
      const code = await codeAt(secret);
      expect((await signIn(id, { token: code })).status).toBe(200);
      const wrong = await call(id, await wrongCode(secret), { backupCode: codes[0] });
      const replay = await call(id, code, { backupCode: codes[0] });
      expect(replay.status).toBe(wrong.status);
      expect(replay.text).toBe(wrong.text);
      const account = await stored(id);
      expect(account.backupCodes.every((entry) => entry.used === false)).toBe(true);
      expect(account.twoFactorEnabled).toBe(true);
      expect(account.totpLastStep).toBe(stepAt(0));
      expect((await signIn(id, { backupCode: codes[0] })).status).toBe(200);
    },
  );

  it('B2: a backup-code sign-in does not move the step', async () => {
    const { id, secret, codes } = await withBackupCodes();
    expect((await signIn(id, { token: await codeAt(secret, -1) })).status).toBe(200);
    expect((await signIn(id, { backupCode: codes[0] })).status).toBe(200);
    expect(await lastStep(id)).toBe(stepAt(-1));
    expect((await signIn(id, { token: await codeAt(secret) })).status).toBe(200);
    expect(await lastStep(id)).toBe(stepAt(0));
  });

  it('L1: replays count toward the management budget, and then a fresh code is refused and not spent', async () => {
    const { id, secret } = await enrolled();
    const code = await codeAt(secret, -1);
    expect((await REGENERATE(id, code)).status).toBe(200);
    for (let i = 1; i < BUDGET; i++) {
      expect((await REGENERATE(id, code)).status).toBe(401);
    }
    const limited = await REGENERATE(id, await codeAt(secret));
    expect(limited.status).toBe(429);
    expect(await lastStep(id)).toBe(stepAt(-1));
  });

  it('L2: replays count toward the sign-in budget, and then a fresh code is refused and not spent', async () => {
    mockRealSignInLimiter = true;
    const { id, secret } = await enrolled();
    const code = await codeAt(secret, -1);
    expect((await signIn(id, { token: code })).status).toBe(200);
    for (let i = 1; i < BUDGET; i++) {
      expect((await signIn(id, { token: code })).status).toBe(401);
    }
    expect((await signIn(id, { token: await codeAt(secret) })).status).toBe(429);
    expect(await lastStep(id)).toBe(stepAt(-1));
  });

  it.each([
    ['missing', {}],
    ['unreadable', { totpSecret: 'v3:not-hex' }],
  ])(
    'K1: a sign-in with a %s secret gets the wrong-code answer, not a server error',
    async (_name, fields) => {
      const reference = await enrolled();
      const wrong = await signIn(reference.id, { token: await wrongCode(reference.secret) });
      const id = await makeUser({ twoFactorEnabled: true, backupCodes: [], ...fields });
      const answer = await signIn(id, { token: await codeAt(reference.secret) });
      expect(answer.status).toBe(401);
      expect(answer.text).toBe(wrong.text);
    },
  );
});
