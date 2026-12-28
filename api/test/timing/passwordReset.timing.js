/**
 * Measures how long each password-reset answer takes, per case, for `npm run check:reset-timing`
 * (console #318). It is not a CI row: the CI rows count the work instead. The script runs this
 * file and decides; this file only measures and writes one JSON object to RESET_TIMING_OUT.
 *
 * Runs the real auth router, the real reset gate, controllers, AuthService and models on an
 * in-memory MongoDB. Only the mailer is replaced (it answers at once), the app config reads as
 * empty except for one tenant whose domain rule blocks the address, and the reset limiters and the
 * ban check are pass-throughs. Each pass runs every case once, in a shuffled order, so a burst of
 * load on the runner falls on every case alike; the first passes warm up and are not kept. The
 * order comes from RESET_TIMING_SEED, and each route's whole order is written as a fingerprint, so
 * a run repeated from its seed can be shown to have run the same order.
 */
process.env.DOMAIN_CLIENT = 'http://console.test';

const fs = require('fs');
const { createHash } = require('crypto');

const N = Number(process.env.RESET_TIMING_N || 30);
const WARM = Number(process.env.RESET_TIMING_WARM || 5);
const SEED = Number(process.env.RESET_TIMING_SEED || 1);
/** The first port to try for the app and for its database; 0 lets the system choose. */
const PORT = Number(process.env.RESET_TIMING_PORT || 0);
const MONGO_PORT = Number(process.env.RESET_TIMING_MONGO_PORT || 0);
/** A port in use moves on to the next one, up to this many, and is never taken from its holder. */
const PORT_TRIES = 10;
const OUT = process.env.RESET_TIMING_OUT;

jest.setTimeout(30 * 60 * 1000);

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

jest.mock('~/server/utils', () => ({
  ...jest.requireActual('~/server/utils'),
  sendEmail: async () => ({}),
}));

jest.mock('~/server/services/Config', () => ({
  ...jest.requireActual('~/server/services/Config'),
  getAppConfig: async (options) =>
    options?.tenantId === 'tenant-blocking'
      ? { registration: { allowedDomains: ['elsewhere.example'] } }
      : {},
}));

const express = require('express');
const bcrypt = require('bcryptjs');
const mongoose = require('mongoose');
const { MongoMemoryServer } = require('mongodb-memory-server');
const { createModels } = require('@librechat/data-schemas');
const authRouter = require('~/server/routes/auth');

let seed = SEED;
const random = () => {
  seed = (seed * 1103515245 + 12345) % 2147483648;
  return seed / 2147483648;
};
const shuffle = (list) => {
  const out = [...list];
  for (let i = out.length - 1; i > 0; i -= 1) {
    const j = Math.floor(random() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
};
const quantile = (sorted, q) =>
  sorted[Math.min(sorted.length - 1, Math.floor(q * (sorted.length - 1) + 0.5))];
const summary = (times) => {
  const sorted = [...times].sort((a, b) => a - b);
  const twoPlaces = (value) => Number(value.toFixed(2));
  return {
    n: sorted.length,
    median: twoPlaces(quantile(sorted, 0.5)),
    p10: twoPlaces(quantile(sorted, 0.1)),
    p90: twoPlaces(quantile(sorted, 0.9)),
  };
};

/** Listens on PORT, or the next free port after it; resolves to the listening server. */
async function listen(app) {
  for (let i = 0; i < (PORT ? PORT_TRIES : 1); i += 1) {
    const port = PORT ? PORT + i : 0;
    try {
      return await new Promise((resolve, reject) => {
        const candidate = app.listen(port, '127.0.0.1', (error) =>
          error ? reject(error) : resolve(candidate),
        );
        candidate.once('error', reject);
      });
    } catch (error) {
      if (error.code !== 'EADDRINUSE') {
        throw error;
      }
    }
  }
  throw new Error(`no free port from ${PORT} to ${PORT + PORT_TRIES - 1}`);
}

/** Starts the in-memory database on MONGO_PORT, or the next free port after it. */
async function startDatabase() {
  let lastError;
  for (let i = 0; i < (MONGO_PORT ? PORT_TRIES : 1); i += 1) {
    try {
      return await MongoMemoryServer.create({
        instance: {
          port: MONGO_PORT ? MONGO_PORT + i : undefined,
          /** A port in use must fail here, so the loop moves on; by default the server picks any port. */
          portGeneration: !MONGO_PORT,
          args: ['--nounixsocket'],
        },
      });
    } catch (error) {
      lastError = error;
    }
  }
  throw lastError;
}

describe('password-reset answer timing', () => {
  let mongoServer;
  let server;
  let base;
  let User;
  let Token;
  const result = {
    n: N,
    warm: WARM,
    seed: SEED,
    node: process.version,
    order: {},
    request: {},
    submit: {},
  };

  beforeAll(async () => {
    process.env.ALLOW_PASSWORD_RESET = 'true';
    process.env.EMAIL_HOST = 'smtp.example.com';
    process.env.EMAIL_FROM = 'console@example.com';
    mongoServer = await startDatabase();
    await mongoose.connect(mongoServer.getUri());
    Object.assign(mongoose.models, createModels(mongoose));
    User = mongoose.models.User;
    Token = mongoose.models.Token;
    await User.init();
    await Token.init();
    const app = express();
    app.use(express.json());
    app.use('/api/auth', authRouter);
    server = await listen(app);
    base = `http://127.0.0.1:${server.address().port}`;
    result.ports = {
      app: server.address().port,
      database: Number(new URL(mongoServer.getUri()).port),
    };
    // Self-test: each listens inside its given range, never on a port chosen elsewhere.
    for (const [name, port, first] of [
      ['app', result.ports.app, PORT],
      ['database', result.ports.database, MONGO_PORT],
    ]) {
      if (first && !(port >= first && port < first + PORT_TRIES)) {
        throw new Error(`the ${name} is on ${port}, outside ${first}-${first + PORT_TRIES - 1}`);
      }
    }
  });

  afterAll(async () => {
    if (OUT) {
      fs.writeFileSync(OUT, JSON.stringify(result, null, 1));
    }
    // A run that failed to start has no server to close; waiting on one would hang the run.
    if (server) {
      await new Promise((resolve) => server.close(resolve));
    }
    await mongoose.disconnect();
    await mongoServer?.stop();
  });

  const post = async (path, body) => {
    const start = performance.now();
    const res = await fetch(base + path, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
    const text = await res.text();
    return { ms: performance.now() - start, answer: `${res.status} ${text}` };
  };

  const makeAccount = (fields) =>
    User.create({
      role: 'USER',
      provider: 'local',
      emailVerified: true,
      password: bcrypt.hashSync('old-password-1', 4),
      ...fields,
    });

  /**
   * Runs every case once per pass, in a shuffled order, and keeps the passes after the warm-up.
   * Returns a fingerprint of the whole order, warm-up passes included.
   */
  const measure = async (cases, sink) => {
    const names = Object.keys(cases);
    const times = Object.fromEntries(names.map((name) => [name, []]));
    const answers = Object.fromEntries(names.map((name) => [name, {}]));
    const order = createHash('sha256');
    for (let sweep = 0; sweep < WARM + N; sweep += 1) {
      const sweepOrder = shuffle(names);
      order.update(`${sweepOrder.join(',')};`);
      for (const name of sweepOrder) {
        const { path, body, before } = cases[name];
        if (before) {
          await before();
        }
        const { ms, answer } = await post(path, body());
        if (sweep >= WARM) {
          times[name].push(ms);
          answers[name][answer] = (answers[name][answer] ?? 0) + 1;
        }
      }
    }
    for (const name of names) {
      sink[name] = { ...summary(times[name]), answers: answers[name] };
    }
    return order.digest('hex').slice(0, 16);
  };

  it('request route', async () => {
    await Promise.all([User.deleteMany({}), Token.deleteMany({})]);
    await makeAccount({ email: 'person@example.com', name: 'Person' });
    await makeAccount({ email: 'tenant@example.com', tenantId: 'tenant-a' });
    await makeAccount({ email: 'blocked@example.com', tenantId: 'tenant-blocking' });
    await User.create({
      email: 'sso@example.com',
      role: 'USER',
      provider: 'openid',
      openidId: 's',
    });
    const path = '/api/auth/requestPasswordReset';
    const ask = (email) => ({ path, body: () => ({ email }) });
    result.order.request = await measure(
      {
        account: ask('person@example.com'),
        noAccount: ask('nobody@example.com'),
        signsInElsewhere: ask('sso@example.com'),
        nonString: ask({ address: 'person@example.com' }),
        tenantAccount: ask('tenant@example.com'),
        tenantBlocked: ask('blocked@example.com'),
      },
      result.request,
    );
    expect(Object.values(result.request).map(({ n }) => n)).toEqual(Array(6).fill(N));
  });

  it('submission route', async () => {
    await Promise.all([User.deleteMany({}), Token.deleteMany({})]);
    const pending = await makeAccount({ email: 'pending@example.com' });
    const noLink = await makeAccount({ email: 'nolink@example.com' });
    const spent = await makeAccount({ email: 'spent@example.com' });
    const expired = await makeAccount({ email: 'expired@example.com' });
    const mint = (user, secret, fields = {}) =>
      Token.create({
        userId: user._id,
        email: user.email,
        type: 'password_reset',
        token: bcrypt.hashSync(secret, 10),
        createdAt: new Date(),
        expiresAt: new Date(Date.now() + 900000),
        ...fields,
      });
    await mint(pending, 'pending-secret');
    await mint(spent, 'spent-secret', { createdAt: new Date(Date.now() - 60000) });
    await User.updateOne({ _id: spent._id }, { $set: { credentialsChangedAt: new Date() } });
    const path = '/api/auth/resetPassword';
    const submit = (userId, token) => ({
      path,
      body: () => ({ userId: String(userId), token, password: 'new-password-1' }),
    });
    result.order.submit = await measure(
      {
        wrongToken: submit(pending._id, 'not-the-token'),
        noLink: submit(noLink._id, 'any-token'),
        noAccount: submit(new mongoose.Types.ObjectId(), 'any-token'),
        spentLink: submit(spent._id, 'spent-secret'),
        expiredLink: {
          ...submit(expired._id, 'expired-secret'),
          /** The right token, issued after the last credential change, past its expiry. */
          before: async () => {
            await Token.deleteMany({ userId: expired._id });
            await User.updateOne({ _id: expired._id }, { $unset: { credentialsChangedAt: '' } });
            await mint(expired, 'expired-secret', {
              createdAt: new Date(Date.now() - 20 * 60000),
              expiresAt: new Date(Date.now() - 5 * 60000),
            });
          },
        },
      },
      result.submit,
    );
    expect(Object.values(result.submit).map(({ n }) => n)).toEqual(Array(5).fill(N));
  });
});
