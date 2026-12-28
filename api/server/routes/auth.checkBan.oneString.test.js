/**
 * The ban check names an account only by one string e-mail (console #326).
 *
 * - An e-mail in a request is used to look an account up only when it is one string. An array, an
 *   object, a number or null names no account: the request gets the answer it gets with bans off,
 *   and the IP is still checked.
 * - An address with no account does the same ban-store reads as an address with an account, made
 *   together in the same way, and what it reads under the id no account has bans no one.
 * - Each ban is cached only under its own key: a ban found by the e-mail is never cached under the
 *   caller's IP, and an IP's ban never under the account.
 * - The two sign-in routes, the two-factor step and the Admin session refresh read no e-mail at all
 *   (console #357): every address gets the same lookups, reads and answer there, and a banned
 *   account's address gets the answer an address with no account gets.
 *
 * Runs the real auth router, admin auth router and access-permissions router, the real ban check,
 * passport strategies, controllers and models, and the real ban stores, on an in-memory MongoDB with
 * bans on. The app is built as api/server/index.js builds it for these paths (JSON and extended
 * form parsers, the writable `req.query`, the app-wide operator sanitizer, the error controller).
 * Each request names its IP in a test header. Stubbed: the app config, sending e-mail and the admin
 * capability check. The ban check, `findUser` and the ban stores' reads are wrapped to record what
 * the ban check does on each request.
 */
const { AsyncLocalStorage } = require('node:async_hooks');

const mockAls = new AsyncLocalStorage();
/** What each ban check did: its `findUser` filters and its ban-store reads, in call order. */
const mockRecords = [];

process.env.BAN_VIOLATIONS = 'true';
process.env.LOGIN_MAX = '100000';
process.env.LOGIN_VIOLATION_SCORE = '0';
process.env.REGISTER_MAX = '100000';
process.env.REGISTRATION_VIOLATION_SCORE = '0';
process.env.RESET_PASSWORD_MAX = '100000';
process.env.RESET_PASSWORD_VIOLATION_SCORE = '0';
process.env.RESET_PASSWORD_SUBMISSION_MAX = '100000';
process.env.RESET_PASSWORD_SUBMISSION_VIOLATION_SCORE = '0';
process.env.TWO_FACTOR_TEMP_MAX = '100000';
process.env.TWO_FACTOR_TEMP_VIOLATION_SCORE = '0';
process.env.DOMAIN_CLIENT = 'http://client.example';
process.env.DOMAIN_SERVER = 'http://server.example';
process.env.ALLOW_PASSWORD_RESET = 'true';
process.env.EMAIL_SERVICE = 'test';
process.env.EMAIL_USERNAME = 'test';
process.env.EMAIL_PASSWORD = 'test';
process.env.EMAIL_FROM = 'noreply@example.com';
/** The Admin session refresh then answers any OpenID refresh token with its token-reuse refusal. */
delete process.env.OPENID_REUSE_TOKENS;

jest.mock('~/server/services/Config', () => ({
  getAppConfig: jest.fn().mockResolvedValue({ fileStrategy: 'local', balance: { enabled: false } }),
}));
jest.mock('~/server/utils/sendEmail', () => jest.fn().mockResolvedValue({}));
jest.mock('~/server/middleware/roles/capabilities', () => ({
  ...jest.requireActual('~/server/middleware/roles/capabilities'),
  hasCapability: jest.fn().mockResolvedValue(true),
}));

/** The ban stores' namespaces: the ban log, and the ban cache (its current and its old namespace). */
const mockBanStores = { BANS: 'log', 'ban-cache-v2': 'cache', ban: 'cache' };
jest.mock('keyv', () => {
  const actual = jest.requireActual('keyv');
  class Keyv extends actual.Keyv {
    constructor(...args) {
      super(...args);
      const opts = args.find((arg) => arg && typeof arg === 'object' && 'namespace' in arg);
      this.mockStore = mockBanStores[opts?.namespace];
    }

    /** Records each read, with how many of the check's reads are still in flight when it starts. */
    get(key, ...rest) {
      const rec = mockAls.getStore();
      if (rec && !rec.done && this.mockStore) {
        rec.reads.push({ store: this.mockStore, key, inFlight: rec.inFlight });
        rec.inFlight += 1;
        return super.get(key, ...rest).finally(() => {
          rec.inFlight -= 1;
        });
      }
      return super.get(key, ...rest);
    }
  }
  return { ...actual, __esModule: true, Keyv, default: Keyv };
});
jest.mock('~/models', () => {
  const actual = jest.requireActual('~/models');
  return {
    ...actual,
    findUser: (...args) => {
      const rec = mockAls.getStore();
      if (rec && !rec.done) {
        rec.lookups.push(args[0]);
      }
      return actual.findUser(...args);
    },
  };
});
jest.mock('~/server/middleware/checkBan', () => {
  const checkBan = jest.requireActual('~/server/middleware/checkBan');
  return (req, res, next = () => {}, options) => {
    const rec = { path: req.originalUrl, lookups: [], reads: [], inFlight: 0, done: false };
    mockRecords.push(rec);
    return mockAls.run(rec, () =>
      checkBan(
        req,
        res,
        (err) => {
          rec.done = true;
          return next(err);
        },
        options,
      ),
    );
  };
});

const bcrypt = require('bcryptjs');
const express = require('express');
const passport = require('passport');
const request = require('supertest');
const mongoose = require('mongoose');
const mongoSanitize = require('express-mongo-sanitize');
const { MongoMemoryServer } = require('mongodb-memory-server');
const { ViolationTypes } = require('librechat-data-provider');

const BROWSER =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const PASSWORD = 'correct horse battery staple 1';
const BAN_MESSAGE = 'Your account has been temporarily banned due to violations of our service.';
const ROW_IP = '203.0.113.10';
/** The id no account has, under which an address with no account reads the account keys. */
const NO_ACCOUNT_ID = '000000000000000000000000';

const ACCOUNT = 'account@example.com';
const BANNED = 'banned@example.com';
const NOBODY = 'nobody@example.com';

/** Every value of `email` that is not one string, as JSON or as an extended form body. */
const NON_STRINGS = [
  ['array [banned account]', { json: [BANNED] }],
  ['array [account]', { json: [ACCOUNT] }],
  ['array []', { json: [] }],
  ['object {a:"b"}', { json: { a: 'b' } }],
  ['object {$ne:null}', { json: { $ne: null } }],
  ['number 12345', { json: 12345 }],
  ['null', { json: null }],
  ['form email[]=banned account', { form: `email[]=${encodeURIComponent(BANNED)}` }],
  ['form email[a]=b', { form: 'email[a]=b' }],
];

/**
 * Every route that runs the ban check before any account is known. Registration and both
 * password-reset routes read the body e-mail; the two sign-in routes, the two-factor step and the
 * Admin session refresh read none (console #357). `unknown` is what a route that reads no address
 * answers an address with no account, pinned.
 */
const NO_ADDRESS_ROUTES = [
  'POST /api/auth/login',
  'POST /api/auth/2fa/verify-temp',
  'POST /api/admin/login/local',
  'POST /api/admin/oauth/refresh',
];
const SIGN_IN_REFUSED = { status: 404, body: '{"message":"Incorrect email or password."}' };
const ROUTES = [
  {
    route: 'POST /api/auth/login',
    path: '/api/auth/login',
    extra: { password: 'wrong-password-1' },
    unknown: SIGN_IN_REFUSED,
  },
  {
    route: 'POST /api/auth/register',
    path: '/api/auth/register',
    extra: { password: 'pw-12345678', confirm_password: 'pw-12345678', name: 'n', username: 'u' },
  },
  {
    route: 'POST /api/auth/requestPasswordReset',
    path: '/api/auth/requestPasswordReset',
    extra: {},
  },
  {
    route: 'POST /api/auth/resetPassword',
    path: '/api/auth/resetPassword',
    extra: { userId: 'a'.repeat(24), token: 'wrong', password: 'a-new-password-1' },
  },
  {
    route: 'POST /api/auth/2fa/verify-temp',
    path: '/api/auth/2fa/verify-temp',
    extra: { token: '123456' },
    unknown: { status: 400, body: '{"message":"Missing temporary token"}' },
    /** The same route with a temporary token that is not valid. */
    invalid: {
      extra: { token: '123456', tempToken: 'not-a-temporary-token' },
      unknown: { status: 401, body: '{"message":"Invalid or expired temporary token"}' },
    },
  },
  {
    route: 'POST /api/admin/login/local',
    path: '/api/admin/login/local',
    extra: { password: 'wrong-password-1' },
    unknown: SIGN_IN_REFUSED,
  },
  {
    route: 'POST /api/admin/oauth/refresh',
    path: '/api/admin/oauth/refresh',
    extra: {},
    unknown: {
      status: 400,
      body: '{"error":"Missing refresh_token","error_code":"MISSING_REFRESH_TOKEN"}',
    },
    /** The same route with a refresh token that is not valid. */
    invalid: {
      extra: { refresh_token: 'not-a-refresh-token' },
      unknown: {
        status: 403,
        body: '{"error":"OpenID token reuse is not enabled","error_code":"TOKEN_REUSE_DISABLED"}',
      },
    },
  },
];
const ADDRESS_ROUTES = ROUTES.filter((r) => !NO_ADDRESS_ROUTES.includes(r.route));
const NO_ADDRESS = ROUTES.filter((r) => NO_ADDRESS_ROUTES.includes(r.route));
/** The two routes before sign-in completes that take a token, not an address. */
const TOKEN_ROUTES = NO_ADDRESS.filter((r) => r.invalid);

const formOf = (extra) =>
  Object.entries(extra)
    .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`)
    .join('&');

let mongoServer;
let server;
let base;
let accountId;
let bannedId;
let accountToken;
let User;
let getLogStores;
let keyvMongo;
const unhandled = [];
const onUnhandled = (error) => unhandled.push(String(error?.message ?? error));

const buildApp = () => {
  const { preAuthTenantMiddleware, ErrorController } = require('@librechat/api');
  const { jwtLogin, passportLogin } = require('~/strategies');
  passport.use(jwtLogin());
  passport.use(passportLogin());
  const app = express();
  app.use(express.json({ limit: '3mb' }));
  app.use(express.urlencoded({ extended: true, limit: '3mb' }));
  app.use((req, _res, next) => {
    Object.defineProperty(req, 'query', {
      ...Object.getOwnPropertyDescriptor(req, 'query'),
      value: req.query,
      writable: true,
    });
    next();
  });
  app.use(mongoSanitize());
  /** The ban check assigns req.ip (a getter in Express 5); the row names the caller's IP. */
  app.use((req, _res, next) => {
    const ip = req.headers['x-row-ip'] ?? req.ip;
    Object.defineProperty(req, 'ip', { value: ip, writable: true, configurable: true });
    next();
  });
  app.use(passport.initialize());
  app.use('/api/auth', preAuthTenantMiddleware, require('~/server/routes/auth'));
  app.use('/api/admin', require('~/server/routes/admin/auth'));
  app.use('/api/permissions', require('~/server/routes/accessPermissions'));
  app.use(ErrorController);
  return app;
};

/** POSTs a body with this `email` value from `ip`. */
const post = (path, value, extra, ip = ROW_IP) => {
  const r = request(base).post(path).set('User-Agent', BROWSER).set('x-row-ip', ip);
  if (value.form !== undefined) {
    return r.type('form').send([value.form, formOf(extra)].filter(Boolean).join('&'));
  }
  return r.send({ ...extra, email: value.json });
};

/** GETs a route that signs the caller in first, with this `email` value in the body. */
const getSignedIn = (path, value, ip = ROW_IP) =>
  request(base)
    .get(path)
    .set('User-Agent', BROWSER)
    .set('x-row-ip', ip)
    .set('Authorization', `Bearer ${accountToken}`)
    .send({ email: value.json });

const createUser = async (email) =>
  (
    await User.create({
      email,
      name: email,
      username: email.split('@')[0],
      provider: 'local',
      emailVerified: true,
      role: 'USER',
      password: await bcrypt.hash(PASSWORD, 4),
    })
  )._id.toString();

const banRecord = () => ({
  type: 'concurrent',
  violation_count: 20,
  duration: 3600000,
  expiresAt: Date.now() + 3600000,
});
const ban = (key) => getLogStores(ViolationTypes.BAN).set(String(key), banRecord());

/** Every row starts from the same stores: only the banned account banned, plus what `also` names. */
const resetStores = async (also = []) => {
  const collections = await mongoose.connection.db.listCollections().toArray();
  for (const { name } of collections) {
    if (name !== 'users') {
      await mongoose.connection.db.collection(name).deleteMany({});
    }
  }
  await ban(bannedId);
  for (const key of also) {
    await ban(key);
  }
};

/** Sends one request from fresh stores; returns its answer and what the ban check did. */
const answer = async (send, { bans = true, also = [] } = {}) => {
  await resetStores(also);
  mockRecords.length = 0;
  unhandled.length = 0;
  process.env.BAN_VIOLATIONS = bans ? 'true' : 'false';
  try {
    const res = await send();
    return {
      status: res.status,
      body: res.text,
      /** Everything else a caller can read from the answer. */
      bytes: {
        status: res.status,
        body: res.text,
        contentType: res.headers['content-type'],
        contentLength: res.headers['content-length'],
        etag: res.headers.etag,
        setCookies: (res.headers['set-cookie'] ?? []).map((cookie) => cookie.split('=')[0]),
      },
      checks: [...mockRecords],
      unhandled: [...unhandled],
    };
  } finally {
    process.env.BAN_VIOLATIONS = 'true';
  }
};

/**
 * The ban-store reads of one check, by store and subject (the IP, or an account key), each with how
 * many of the check's reads were in flight when it started: reads made together count up from 0.
 */
const readKinds = (check) =>
  check.reads.map(
    ({ store, key, inFlight }) =>
      `${store}:${String(key).endsWith(ROW_IP) ? 'ip' : 'account'}@${inFlight}`,
  );

beforeAll(async () => {
  process.on('unhandledRejection', onUnhandled);
  mongoServer = await MongoMemoryServer.create({ instance: { args: ['--nounixsocket'] } });
  await mongoose.connect(mongoServer.getUri());
  ({ User } = require('~/db/models'));
  ({ getLogStores } = require('~/cache'));
  ({ keyvMongo } = require('@librechat/api'));
  const app = buildApp();
  // Inside an assigned range when MINDSTONE_SMOKE_PORT_BASE gives one (the base plus 26); else any free port.
  const portBase = Number(process.env.MINDSTONE_SMOKE_PORT_BASE);
  const port = Number.isInteger(portBase) && portBase > 0 ? portBase + 26 : 0;
  await new Promise((resolve, reject) => {
    server = app.listen(port, '127.0.0.1', (error) => (error ? reject(error) : resolve()));
  });
  base = `http://127.0.0.1:${server.address().port}`;
  accountId = await createUser(ACCOUNT);
  bannedId = await createUser(BANNED);
  await resetStores();
  const login = await request(base)
    .post('/api/auth/login')
    .set('User-Agent', BROWSER)
    .set('x-row-ip', ROW_IP)
    .send({ email: ACCOUNT, password: PASSWORD });
  accountToken = login.body?.token;
});

afterAll(async () => {
  process.off('unhandledRejection', onUnhandled);
  await new Promise((resolve) => server.close(resolve));
  await mongoose.disconnect();
  await mongoServer?.stop();
});

describe('the ban check names an account only by one string e-mail', () => {
  it('signs the account in for the rows that need a token', () => {
    expect(typeof accountToken).toBe('string');
  });

  describe('A a non-string e-mail names no account: no lookup by it, no 500, and the answer bans off gives', () => {
    for (const r of ROUTES) {
      for (const [label, value] of NON_STRINGS) {
        it(`A ${r.route} ${label}`, async () => {
          const on = await answer(() => post(r.path, value, r.extra));
          const off = await answer(() => post(r.path, value, r.extra), { bans: false });

          expect(on.checks).toHaveLength(1);
          expect(on.checks[0].lookups).toEqual([]);
          expect(on.status).not.toBe(500);
          expect(on.unhandled).toEqual([]);
          expect({ status: on.status, body: on.body }).toEqual({
            status: off.status,
            body: off.body,
          });
        });
      }
    }
  });

  describe('B a non-string e-mail still has its IP checked: a banned IP gets the ban answer', () => {
    for (const r of ROUTES) {
      for (const [label, value] of NON_STRINGS) {
        it(`B ${r.route} ${label}`, async () => {
          const on = await answer(() => post(r.path, value, r.extra), { also: [ROW_IP] });

          expect(on.checks[0].lookups).toEqual([]);
          expect(on.status).toBe(403);
          expect(JSON.parse(on.body)).toEqual({ message: BAN_MESSAGE });
        });
      }
    }
  });

  describe('C a one-string e-mail is still looked up: a banned account gets the ban answer', () => {
    for (const r of ADDRESS_ROUTES) {
      it(`C ${r.route}`, async () => {
        const on = await answer(() => post(r.path, { json: BANNED }, r.extra));

        expect(on.checks[0].lookups).toEqual([{ email: BANNED }]);
        expect(on.status).toBe(403);
        expect(JSON.parse(on.body)).toEqual({ message: BAN_MESSAGE });
      });
    }
  });

  describe("C a route that takes a token, not an address: a banned account's address gets an unknown address's answer (console #357)", () => {
    for (const r of TOKEN_ROUTES) {
      it(`C ${r.route}`, async () => {
        for (const { extra, unknown } of [{ extra: r.extra, unknown: r.unknown }, r.invalid]) {
          const banned = await answer(() => post(r.path, { json: BANNED }, extra));
          const nobody = await answer(() => post(r.path, { json: NOBODY }, extra));

          expect(banned.checks[0].lookups).toEqual([]);
          expect(banned.bytes).toEqual(nobody.bytes);
          expect({ status: banned.status, body: banned.body }).toEqual(unknown);
        }
      });
    }
  });

  describe('D an address with no account does the same ban-store reads as an address with one', () => {
    for (const r of ADDRESS_ROUTES) {
      it(`D ${r.route}`, async () => {
        const account = await answer(() => post(r.path, { json: ACCOUNT }, r.extra));
        const nobody = await answer(() => post(r.path, { json: NOBODY }, r.extra));
        const nonString = await answer(() => post(r.path, { json: [ACCOUNT] }, r.extra));

        expect(account.checks[0].lookups).toEqual([{ email: ACCOUNT }]);
        expect(nobody.checks[0].lookups).toEqual([{ email: NOBODY }]);
        expect(readKinds(account.checks[0])).toEqual([
          'cache:ip@0',
          'cache:account@1',
          'log:ip@0',
          'log:account@1',
        ]);
        expect(readKinds(nobody.checks[0])).toEqual(readKinds(account.checks[0]));
        expect(nonString.checks[0].lookups).toEqual([]);
        expect(readKinds(nonString.checks[0])).toEqual(['cache:ip@0', 'log:ip@0']);
      });
    }
  });

  describe('P what is read under the unused id bans no one: a ban stored under it leaves an unknown address as bans off', () => {
    for (const r of ADDRESS_ROUTES) {
      it(`P ${r.route}`, async () => {
        const { Keyv } = jest.requireActual('keyv');
        const cache = new Keyv({ store: keyvMongo, namespace: 'ban-cache-v2', ttl: 0 });
        const on = await answer(
          async () => {
            await cache.set(`user:${NO_ACCOUNT_ID}`, banRecord(), 3600000);
            expect(await cache.get(`user:${NO_ACCOUNT_ID}`)).toBeTruthy();
            return post(r.path, { json: NOBODY }, r.extra);
          },
          { also: [NO_ACCOUNT_ID] },
        );
        const off = await answer(() => post(r.path, { json: NOBODY }, r.extra), { bans: false });

        expect(on.checks[0].lookups).toEqual([{ email: NOBODY }]);
        expect(on.checks[0].reads.map(({ store, key }) => `${store}:${key}`)).toEqual(
          expect.arrayContaining([`cache:user:${NO_ACCOUNT_ID}`, `log:${NO_ACCOUNT_ID}`]),
        );
        expect({ status: on.status, body: on.body }).toEqual({
          status: off.status,
          body: off.body,
        });
      });
    }
  });

  describe('F a route that reads no body e-mail: every address gets the same lookups, reads and answer (console #357)', () => {
    for (const r of NO_ADDRESS) {
      it(`F ${r.route}`, async () => {
        const checks = [];
        for (const email of [ACCOUNT, NOBODY, BANNED]) {
          const on = await answer(() => post(r.path, { json: email }, r.extra));
          expect(on.checks).toHaveLength(1);
          checks.push({
            lookups: on.checks[0].lookups,
            reads: readKinds(on.checks[0]),
            status: on.status,
            body: on.body,
          });
        }
        const same = { lookups: [], reads: ['cache:ip@0', 'log:ip@0'], ...r.unknown };
        expect(checks).toEqual([same, same, same]);
      });
    }
  });

  describe('E a route that signs the caller in first never reads the body e-mail', () => {
    const path = '/api/permissions/agent/roles';
    for (const [label, value] of NON_STRINGS.filter(([, v]) => v.json !== undefined).concat([
      ['string, a banned account', { json: BANNED }],
    ])) {
      it(`E GET ${path} ${label}`, async () => {
        const on = await answer(() => getSignedIn(path, value));
        const off = await answer(() => getSignedIn(path, value), { bans: false });

        expect(on.checks).toHaveLength(1);
        expect(on.checks[0].lookups).toEqual([]);
        expect(on.status).toBe(200);
        expect({ status: on.status, body: on.body }).toEqual({
          status: off.status,
          body: off.body,
        });
      });
    }

    it(`E GET ${path} a banned signed-in account gets the ban answer`, async () => {
      const on = await answer(() => getSignedIn(path, { json: undefined }), { also: [accountId] });

      expect(on.status).toBe(403);
      expect(JSON.parse(on.body)).toEqual({ message: BAN_MESSAGE });
    });
  });

  describe('L each ban is cached only under its own key', () => {
    it("L1 a request naming a banned account's address does not lock out the next request from its IP", async () => {
      await resetStores();
      const ip = '203.0.113.21';
      const first = await post('/api/auth/requestPasswordReset', { json: BANNED }, {}, ip);
      const sameIpLogin = await post('/api/auth/login', { json: ACCOUNT }, { password: 'x' }, ip);
      const sameIpSignedIn = await getSignedIn('/api/permissions/agent/roles', {}, ip);
      const sameIpReset = await post('/api/auth/requestPasswordReset', { json: NOBODY }, {}, ip);

      expect(first.status).toBe(403);
      expect(sameIpLogin.status).not.toBe(403);
      expect(sameIpLogin.text).not.toContain(BAN_MESSAGE);
      expect(sameIpSignedIn.status).toBe(200);
      expect(sameIpReset.status).toBe(200);
      expect(sameIpReset.text).not.toContain(BAN_MESSAGE);
    });

    it("L2 a banned IP's ban does not follow its signed-in account to another IP", async () => {
      await resetStores(['203.0.113.22']);
      const fromBannedIp = await getSignedIn('/api/permissions/agent/roles', {}, '203.0.113.22');
      const fromOtherIp = await getSignedIn('/api/permissions/agent/roles', {}, '203.0.113.23');

      expect(fromBannedIp.status).toBe(403);
      expect(fromOtherIp.status).toBe(200);
    });

    it('L3 an entry left in the old cache namespace bans nothing', async () => {
      await resetStores();
      const ip = '203.0.113.24';
      const { Keyv } = jest.requireActual('keyv');
      const oldCache = new Keyv({ store: keyvMongo, namespace: ViolationTypes.BAN, ttl: 0 });
      // Under the MongoDB key shapes: as written before (raw), and the keys the check reads now, so
      // only the namespace keeps them out. Redis mode uses the same namespace constant.
      const keys = [ip, accountId, `ip:${ip}`, `user:${accountId}`];
      for (const key of keys) {
        await oldCache.set(key, banRecord(), 3600000);
      }
      for (const key of keys) {
        expect(await oldCache.get(key)).toBeTruthy();
      }

      const signedIn = await getSignedIn('/api/permissions/agent/roles', {}, ip);
      const reset = await post('/api/auth/requestPasswordReset', { json: NOBODY }, {}, ip);

      expect(signedIn.status).toBe(200);
      expect(reset.status).toBe(200);
    });
  });
});
