/**
 * Sign-in answers a wrong password and an unknown address the same way (console #357).
 *
 * - Local sign-in (`/api/auth/login`) and the admin panel's sign-in (`/api/admin/login/local`) give
 *   one answer, byte for byte, to a wrong password, an address with no account, an account without a
 *   password here, a banned account (any password), a disabled account with a wrong password and a
 *   two-factor account with a wrong password.
 * - The ban check before the password reads the IP only, not the address; the account's ban is read
 *   once the password matches, and sign-in caches no ban under the caller's IP.
 * - Every refusal does one password compare, at the cost stored passwords are hashed at, and is
 *   answered only once that compare finishes; the stand-in hash is made once, not per request.
 * - A banned account with the right password gets the one answer, even when it is also disabled or
 *   unverified.
 * - A disabled account with the right password keeps its own answer (#160), and the answers that
 *   depend on no account (an IP ban, the validation answers) keep theirs.
 *
 * Runs the real auth and admin auth routers with the real ban check, passport strategies,
 * controllers and models, and the real ban stores, on an in-memory MongoDB with bans on. Each request
 * names its IP in a test header. Stubbed: the app config and the admin capability check.
 */
process.env.BAN_VIOLATIONS = 'true';
process.env.LOGIN_MAX = '100000';
process.env.LOGIN_VIOLATION_SCORE = '0';
process.env.DOMAIN_CLIENT = 'http://client.example';
process.env.DOMAIN_SERVER = 'http://server.example';

jest.mock('~/server/services/Config', () => ({
  getAppConfig: jest.fn().mockResolvedValue({ fileStrategy: 'local', balance: { enabled: false } }),
}));
/** The admin capability check passes, so the Admin sign-in's control row can sign in. */
jest.mock('~/server/middleware/roles/capabilities', () => ({
  ...jest.requireActual('~/server/middleware/roles/capabilities'),
  hasCapability: jest.fn().mockResolvedValue(true),
  requireCapability: () => (_req, _res, next) => next(),
}));

const bcrypt = require('bcryptjs');
const express = require('express');
const passport = require('passport');
const request = require('supertest');
const mongoose = require('mongoose');
const { Keyv } = require('keyv');
const { MongoMemoryServer } = require('mongodb-memory-server');
const { ViolationTypes } = require('librechat-data-provider');
const { PASSWORD_HASH_ROUNDS } = require('~/server/services/MindStone/passwordHash');

const BROWSER =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const PASSWORD = 'correct horse battery staple 1';
const WRONG = 'wrong-password-1';
const TOTP_SECRET = 'JBSWY3DPEHPK3PXP';

/** The one answer, pinned: what a client and anything between it and the server can see. */
const REFUSED = {
  status: 404,
  body: '{"message":"Incorrect email or password."}',
  contentType: 'application/json; charset=utf-8',
  contentLength: '42',
  etag: 'W/"2a-7xhDPE7DjWc9gYJSg5IVjDI49pc"',
  setCookies: [],
};
/** #160's answer to a disabled account with the right password: only the password holder sees it. */
const DISABLED = {
  status: 403,
  body: '{"message":"This account is disabled. Ask your Admin to enable it.","code":"account_disabled","status":403}',
  contentType: 'application/json; charset=utf-8',
  contentLength: '107',
  etag: 'W/"6b-bVSDNe/e1vrJLtb81+bN/8buK9o"',
  setCookies: [],
};
/** An IP's ban, which depends on no address. */
const IP_BANNED = {
  status: 403,
  body: '{"message":"Your account has been temporarily banned due to violations of our service."}',
  contentType: 'application/json; charset=utf-8',
  contentLength: '88',
  etag: 'W/"58-hn93gWamnimU3P/jtyWc4z7Jb7Y"',
  setCookies: [],
};
const MISSING = {
  status: 404,
  body: '{"message":"Missing credentials"}',
  contentType: 'application/json; charset=utf-8',
  contentLength: '33',
  etag: 'W/"21-3ClehgzGjXZC/ELEDL3NRZaG0yo"',
  setCookies: [],
};
const NON_STRING = {
  status: 404,
  body: '{"message":"email: Expected string, received number"}',
  contentType: 'application/json; charset=utf-8',
  contentLength: '53',
  etag: 'W/"35-NvSqOr70F1kmx4t95ZfaC+LqJuc"',
  setCookies: [],
};

const ROUTES = [
  ['POST /api/auth/login', '/api/auth/login'],
  ['POST /api/admin/login/local', '/api/admin/login/local'],
];

const ACCOUNT = 'account@example.com';
const NOBODY = 'nobody@example.com';
const BANNED = 'banned@example.com';
const DISABLED_ACCOUNT = 'disabled@example.com';
const SSO = 'sso@example.com';
const SSO_WITH_PASSWORD = 'sso-password@example.com';
const TWO_FACTOR = 'two-factor@example.com';

let mongoServer;
let server;
let base;
let User;
let Session;
let getLogStores;
let keyvMongo;
let ipCounter = 0;
/** Each request comes from its own IP unless a row names one, so no row's IP state reaches another. */
const nextIp = () => `198.51.100.${(ipCounter += 1) % 250}`;
const ids = {};

const buildApp = () => {
  const { preAuthTenantMiddleware } = require('@librechat/api');
  const { jwtLogin, passportLogin } = require('~/strategies');
  passport.use(jwtLogin());
  passport.use(passportLogin());
  const app = express();
  app.use(express.json());
  /** The ban check assigns req.ip (a getter in Express 5); the row names the caller's IP. */
  app.use((req, _res, next) => {
    const ip = req.headers['x-row-ip'] ?? req.ip;
    Object.defineProperty(req, 'ip', { value: ip, writable: true, configurable: true });
    next();
  });
  app.use(passport.initialize());
  app.use('/api/auth', preAuthTenantMiddleware, require('~/server/routes/auth'));
  app.use('/api/admin', require('~/server/routes/admin/auth'));
  return app;
};

const signIn = (path, body, ip = nextIp()) =>
  request(base).post(path).set('User-Agent', BROWSER).set('x-row-ip', ip).send(body);

const setCookies = (res) => res.headers['set-cookie'] ?? [];
/** Everything a caller can read from a refusal. */
const answer = (res) => ({
  status: res.status,
  body: res.text,
  contentType: res.headers['content-type'],
  contentLength: res.headers['content-length'],
  etag: res.headers.etag,
  setCookies: setCookies(res).map((cookie) => cookie.split('=')[0]),
});

const createUser = async (email, extra = {}) =>
  (
    await User.create({
      email,
      name: email,
      username: email.split('@')[0],
      provider: 'local',
      emailVerified: true,
      role: 'USER',
      password: await bcrypt.hash(PASSWORD, PASSWORD_HASH_ROUNDS),
      ...extra,
    })
  )._id.toString();

const banRecord = () => ({
  type: 'concurrent',
  violation_count: 20,
  duration: 3600000,
  expiresAt: Date.now() + 3600000,
});
const ban = (key) => getLogStores(ViolationTypes.BAN).set(String(key), banRecord());
const banCache = () => new Keyv({ store: keyvMongo, namespace: 'ban-cache-v2', ttl: 0 });

/** What sign-in left in the ban cache and the ban log under an IP. */
const ipBanState = async (ip) => ({
  cache: (await banCache().get(`ip:${ip}`)) ?? null,
  log: (await getLogStores(ViolationTypes.BAN).get(ip)) ?? null,
});

beforeAll(async () => {
  mongoServer = await MongoMemoryServer.create({ instance: { args: ['--nounixsocket'] } });
  await mongoose.connect(mongoServer.getUri());
  ({ User, Session } = require('~/db/models'));
  ({ getLogStores } = require('~/cache'));
  ({ keyvMongo } = require('@librechat/api'));
  const app = buildApp();
  // Inside an assigned range when MINDSTONE_SMOKE_PORT_BASE gives one (the base plus 27); else any free port.
  const portBase = Number(process.env.MINDSTONE_SMOKE_PORT_BASE);
  const port = Number.isInteger(portBase) && portBase > 0 ? portBase + 27 : 0;
  await new Promise((resolve, reject) => {
    server = app.listen(port, '127.0.0.1', (error) => (error ? reject(error) : resolve()));
  });
  base = `http://127.0.0.1:${server.address().port}`;
  ids.account = await createUser(ACCOUNT);
  ids.banned = await createUser(BANNED);
  ids.disabled = await createUser(DISABLED_ACCOUNT, { disabledAt: new Date() });
  ids.sso = await createUser(SSO, { provider: 'openid', openidId: 'sub-sso', password: undefined });
  ids.ssoWithPassword = await createUser(SSO_WITH_PASSWORD, {
    provider: 'openid',
    openidId: 'sub-sso-password',
  });
  ids.twoFactor = await createUser(TWO_FACTOR, {
    twoFactorEnabled: true,
    totpSecret: TOTP_SECRET,
    backupCodes: [],
  });
});

afterAll(async () => {
  await new Promise((resolve) => server.close(resolve));
  await mongoose.disconnect();
  await mongoServer?.stop();
});

/** Every row starts from the same stores: only the banned account banned, plus what `also` names. */
const resetStores = async (also = []) => {
  const collections = await mongoose.connection.db.listCollections().toArray();
  for (const { name } of collections) {
    if (name !== 'users') {
      await mongoose.connection.db.collection(name).deleteMany({});
    }
  }
  await ban(ids.banned);
  for (const key of also) {
    await ban(key);
  }
};

beforeEach(async () => {
  process.env.BAN_VIOLATIONS = 'true';
  await resetStores();
});

describe.each(ROUTES)('%s: one answer for every refusal (console #357)', (route, path) => {
  const unknown = async () => answer(await signIn(path, { email: NOBODY, password: WRONG }));

  it(`S1 ${route}: a wrong password and an unknown address get the same answer, byte for byte`, async () => {
    const wrong = answer(await signIn(path, { email: ACCOUNT, password: WRONG }));
    expect(await unknown()).toEqual(REFUSED);
    expect(wrong).toEqual(REFUSED);
  });

  it(`S2 ${route}: an SSO account, with or without a stored password, gets the unknown address's answer`, async () => {
    const sso = answer(await signIn(path, { email: SSO, password: WRONG }));
    const ssoRight = answer(await signIn(path, { email: SSO_WITH_PASSWORD, password: PASSWORD }));
    const ssoWrong = answer(await signIn(path, { email: SSO_WITH_PASSWORD, password: WRONG }));
    const missing = await unknown();
    expect(missing).toEqual(REFUSED);
    expect(sso).toEqual(missing);
    expect(ssoRight).toEqual(missing);
    expect(ssoWrong).toEqual(missing);
  });

  it(`S3 ${route}: a banned address with a wrong password gets the unknown address's answer, and its IP is not banned by it`, async () => {
    const ip = nextIp();
    const banned = answer(await signIn(path, { email: BANNED, password: WRONG }, ip));
    const nextFromIp = answer(await signIn(path, { email: NOBODY, password: WRONG }, ip));
    expect(banned).toEqual(await unknown());
    expect(banned).toEqual(REFUSED);
    expect(nextFromIp).toEqual(REFUSED);
    expect(await ipBanState(ip)).toEqual({ cache: null, log: null });
  });

  it(`S4 ${route}: a banned address with the right password gets the unknown address's answer, with no session, and its IP is not banned by it`, async () => {
    const ip = nextIp();
    const banned = answer(await signIn(path, { email: BANNED, password: PASSWORD }, ip));
    const nextFromIp = answer(await signIn(path, { email: ACCOUNT, password: WRONG }, ip));
    expect(banned).toEqual(await unknown());
    expect(banned).toEqual(REFUSED);
    expect(await Session.countDocuments({ user: ids.banned })).toBe(0);
    expect(nextFromIp).toEqual(REFUSED);
    expect(await ipBanState(ip)).toEqual({ cache: null, log: null });
  });

  it(`S5 ${route}: a disabled account with a wrong password gets the unknown address's answer; with the right one it keeps #160's answer`, async () => {
    const wrong = answer(await signIn(path, { email: DISABLED_ACCOUNT, password: WRONG }));
    const right = answer(await signIn(path, { email: DISABLED_ACCOUNT, password: PASSWORD }));
    expect(wrong).toEqual(await unknown());
    expect(wrong).toEqual(REFUSED);
    expect(right).toEqual(DISABLED);
  });

  it(`S6 ${route}: a two-factor account with a wrong password gets the unknown address's answer, and no temporary token`, async () => {
    const res = await signIn(path, { email: TWO_FACTOR, password: WRONG });
    expect(res.body.tempToken).toBeUndefined();
    expect(answer(res)).toEqual(await unknown());
    expect(answer(res)).toEqual(REFUSED);
  });

  it(`S7 ${route}: controls: an account signs in; an IP ban and the validation answers keep theirs`, async () => {
    const ok = await signIn(path, { email: ACCOUNT, password: PASSWORD });
    expect(ok.status).toBe(200);
    expect(ok.body.token).toEqual(expect.any(String));
    expect(await Session.countDocuments({ user: ids.account })).toBe(1);

    const twoFactor = await signIn(path, { email: TWO_FACTOR, password: PASSWORD });
    expect(twoFactor.status).toBe(200);
    expect(twoFactor.body.tempToken).toEqual(expect.any(String));

    const bannedIp = nextIp();
    await ban(bannedIp);
    const fromBannedIp = answer(await signIn(path, { email: NOBODY, password: WRONG }, bannedIp));
    expect(fromBannedIp).toEqual(IP_BANNED);

    expect(answer(await signIn(path, { password: WRONG }))).toEqual(MISSING);
    expect(answer(await signIn(path, { email: 12345, password: WRONG }))).toEqual(NON_STRING);
  });
});

describe.each(ROUTES)('%s: a banned account, right password (console #357)', (route, path) => {
  const tag = path.includes('admin') ? 'admin' : 'local';

  it(`X1 ${route}: a banned and disabled account with the right password gets the one answer`, async () => {
    const email = `banned-disabled-${tag}@example.com`;
    await ban(await createUser(email, { disabledAt: new Date() }));
    expect(answer(await signIn(path, { email, password: PASSWORD }))).toEqual(REFUSED);
  });

  it(`X2 ${route}: a banned and unverified account with the right password gets the one answer`, async () => {
    const control = `unverified-${tag}@example.com`;
    await createUser(control, { emailVerified: false });
    const email = `banned-unverified-${tag}@example.com`;
    await ban(await createUser(email, { emailVerified: false }));
    /** Not banned, the same account reaches the unverified answer, so the ban is what refuses it. */
    expect((await signIn(path, { email: control, password: PASSWORD })).status).toBe(422);
    expect(answer(await signIn(path, { email, password: PASSWORD }))).toEqual(REFUSED);
  });
});

describe('C every refusal does one password compare, at the stored hashes cost (console #357)', () => {
  let compare;
  beforeEach(() => {
    compare = jest.spyOn(bcrypt, 'compare');
  });
  afterEach(() => {
    compare.mockRestore();
  });

  /** The compares one request made: the cost of the hash each was against. */
  const comparesOf = async (path, body) => {
    compare.mockClear();
    await signIn(path, body);
    return compare.mock.calls.map(([, hash]) => bcrypt.getRounds(hash));
  };

  for (const [route, path] of ROUTES) {
    it(`C1 ${route}: one compare per refusal, and the stand-in's cost is a fresh real hash's cost`, async () => {
      const { registerUser } = require('~/server/services/AuthService');
      const fresh = `fresh-${Date.now()}@example.com`;
      const registered = await registerUser({
        email: fresh,
        password: PASSWORD,
        confirm_password: PASSWORD,
        name: 'Fresh account',
        username: 'fresh',
      });
      expect(registered.status).toBe(200);
      const realCost = bcrypt.getRounds(
        (await User.findOne({ email: fresh }, '+password').lean()).password,
      );
      await User.deleteOne({ email: fresh });

      const counts = {
        wrong: await comparesOf(path, { email: ACCOUNT, password: WRONG }),
        unknown: await comparesOf(path, { email: NOBODY, password: WRONG }),
        sso: await comparesOf(path, { email: SSO, password: WRONG }),
        ssoWithPassword: await comparesOf(path, { email: SSO_WITH_PASSWORD, password: PASSWORD }),
        bannedWrong: await comparesOf(path, { email: BANNED, password: WRONG }),
        bannedRight: await comparesOf(path, { email: BANNED, password: PASSWORD }),
        disabledWrong: await comparesOf(path, { email: DISABLED_ACCOUNT, password: WRONG }),
        twoFactorWrong: await comparesOf(path, { email: TWO_FACTOR, password: WRONG }),
        missing: await comparesOf(path, { password: WRONG }),
        nonString: await comparesOf(path, { email: 12345, password: WRONG }),
      };
      expect(Object.fromEntries(Object.entries(counts).map(([k, v]) => [k, v.length]))).toEqual({
        wrong: 1,
        unknown: 1,
        sso: 1,
        ssoWithPassword: 1,
        bannedWrong: 1,
        bannedRight: 1,
        disabledWrong: 1,
        twoFactorWrong: 1,
        missing: 0,
        nonString: 0,
      });
      expect(counts.unknown).toEqual([realCost]);
      expect(counts.sso).toEqual([realCost]);
      expect(counts.ssoWithPassword).toEqual([realCost]);
    });
  }
});

describe('C3 a refusal waits for its compare, and the stand-in is made once (console #357)', () => {
  const settle = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

  for (const [route, path] of ROUTES) {
    it(`C3 ${route}: no refusal is answered before its compare finishes; no hash is made per request`, async () => {
      /**
       * The call profile of bcryptjs across the refusals, by spies on every hashing function the
       * product can use. The stand-in is made on first use, once per process. By this row an earlier
       * row has usually made it, and when this row runs alone the warm-up request below makes it, so
       * the warm-up is in view: it may create the stand-in at most once (one hash or hashSync, with
       * genSalt and genSaltSync at most once each). The loop after it must create nothing, whichever
       * case this is. The loop is not run from a fresh module registry; the warm-up window plus the
       * zero-creation loop together bound creations at one per process.
       */
      const realCompare = bcrypt.compare;
      const hash = jest.spyOn(bcrypt, 'hash');
      const hashFns = ['hashSync', 'genSalt', 'genSaltSync', 'compareSync'].map((name) => [
        name,
        jest.spyOn(bcrypt, name),
      ]);
      const hashFn = (name) => hashFns.find(([key]) => key === name)[1];
      /** Every hash a compare was given, in order; a compare's own hash call uses its first 29 characters. */
      const compared = [];
      let compare;
      let release;
      try {
        compare = jest.spyOn(bcrypt, 'compare').mockImplementation((...args) => {
          compared.push(args[1]);
          return realCompare(...args);
        });
        await signIn(path, { email: NOBODY, password: WRONG });
        compare.mockRestore();
        /** A hash call inside a compare carries a callback and the first 29 characters of the compared hash. */
        const insideCompare = (args) =>
          typeof args[2] === 'function' &&
          compared.some((stored) => args[1] === stored.slice(0, 29));
        const creations =
          hash.mock.calls.filter((args) => !insideCompare(args)).length +
          hashFn('hashSync').mock.calls.length;
        expect(creations).toBeLessThanOrEqual(1);
        expect(hashFn('genSalt').mock.calls.length).toBeLessThanOrEqual(1);
        expect(hashFn('genSaltSync').mock.calls.length).toBeLessThanOrEqual(1);
        expect(hashFn('compareSync')).not.toHaveBeenCalled();
        hash.mockClear();
        hashFns.forEach(([, spy]) => spy.mockClear());
        compared.length = 0;
      } catch (error) {
        compare?.mockRestore();
        hash.mockRestore();
        hashFns.forEach(([, spy]) => spy.mockRestore());
        throw error;
      }
      let compares = 0;
      /** Every hash a refusal with no stored hash compares with: one stand-in, made once. */
      const standIns = [];
      try {
        for (const body of [
          { email: NOBODY, password: WRONG },
          { email: SSO, password: WRONG },
          { email: ACCOUNT, password: WRONG },
        ]) {
          const gate = new Promise((resolve) => {
            release = resolve;
          });
          let started = 0;
          compare = jest.spyOn(bcrypt, 'compare').mockImplementation(async (...args) => {
            started += 1;
            compares += 1;
            compared.push(args[1]);
            if (body.email !== ACCOUNT) {
              standIns.push(args[1]);
            }
            await gate;
            return realCompare(...args);
          });
          let answered = false;
          const pending = signIn(path, body).then((res) => {
            answered = true;
            return res;
          });
          for (let i = 0; i < 200 && started === 0; i += 1) {
            await settle(5);
          }
          expect(started).toBe(1);
          /** The compare is held: the refusal must not be answered until it is let go. */
          await settle(150);
          expect(answered).toBe(false);
          release();
          expect(answer(await pending)).toEqual(REFUSED);
          compare.mockRestore();
        }
        /**
         * The profile across the three refusals: exactly one compare each, and every refusal with no
         * stored hash compares with the same stand-in hash. No stand-in is created here, and nothing
         * else hashes or makes a salt: the only hash calls are the three inside the compares, each
         * with a callback and the first 29 characters of the hash that compare was given (bcryptjs's
         * compare calls hash that way), and hashSync, genSalt, genSaltSync and compareSync are not
         * called at all.
         */
        expect(compares).toBe(3);
        expect(standIns).toHaveLength(2);
        expect(new Set(standIns).size).toBe(1);
        expect(hash.mock.calls.map((args) => [typeof args[2], args[1]])).toEqual(
          compared.map((stored) => ['function', stored.slice(0, 29)]),
        );
        expect(
          hashFns.filter(([, spy]) => spy.mock.calls.length > 0).map(([name]) => name),
        ).toEqual([]);
      } finally {
        /** A held compare is let go even when a check fails, so no request is left open. */
        release?.();
        compare?.mockRestore();
        hash.mockRestore();
        hashFns.forEach(([, spy]) => spy.mockRestore());
      }
    });
  }
});
