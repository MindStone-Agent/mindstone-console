/**
 * A banned account gets no new CloudFront signed cookies (console #364). With CloudFront signed
 * cookies on, the sign-in check's cookie step reads the account's ban before it writes, and writes
 * nothing for a banned account, on every kind of signed-in route:
 * - a route with no ban read of its own (`/api/user`);
 * - a route behind `checkBan` (`/api/permissions`);
 * - a route behind #333's ban refusal (`/api/mcp`);
 * - the agent API key route, behind the same refusal since #345 (`/api/api-keys`);
 * - the cookie refresh route, which refuses a banned account as an account the sign-in check
 *   can't find (`/api/auth/cloudfront/refresh`).
 * An ordinary account still gets its cookies on each of them, and the ban is read only when a
 * cookie write is due. A ban read that raises an error writes no cookie and the request is still
 * answered.
 * A cookie set on the response before #333's refusal is dropped (C9, below the routers). A banned
 * request with no User-Agent gets no cookie either (C10).
 * Every ban refusal, account and IP, sends no CloudFront cookie (console #345): an account banned
 * after the cookie step read its ban (C11), an IP ban on a signed-in route (C12), and the password
 * change's two refusals of an account banned after the cookie step read its ban (C13, C14). Where the refusal
 * is the answer the sign-in check gives an account it can't find, its headers equal that answer's
 * (C3, C4, C5, C11).
 *
 * Runs the real routers, the real sign-in check (`requireJwtAuth` and its JWT strategy), the real
 * CloudFront signed-cookie step with a generated key, the real ban read, `checkBan` and ban store,
 * and the real models on an in-memory MongoDB. Stubbed: the app config, the role lookup (it grants
 * MCP servers and remote agents), and the MCP tools controller (it records each call).
 *
 * Its own file: CloudFront's configuration can't be unset once made, and every row here runs with
 * it on.
 */
const crypto = require('node:crypto');
const express = require('express');
const bcrypt = require('bcryptjs');
const passport = require('passport');
const request = require('supertest');
const mongoose = require('mongoose');
const cookieParser = require('cookie-parser');
const { MongoMemoryServer } = require('mongodb-memory-server');
const { ViolationTypes } = require('librechat-data-provider');

/** Calls that reach the MCP tools route's work, so a refused row can show it didn't run. */
const mockCalls = { tools: 0 };

jest.mock('~/server/services/Config', () => ({
  ...jest.requireActual('~/server/services/Config'),
  getAppConfig: jest.fn().mockResolvedValue({ fileStrategy: 'local', balance: { enabled: false } }),
}));

jest.mock('~/models', () => ({
  ...jest.requireActual('~/models'),
  getRoleByName: jest.fn().mockResolvedValue({
    permissions: {
      MCP_SERVERS: { USE: true },
      REMOTE_AGENTS: { USE: true, CREATE: true, SHARE: true },
    },
  }),
}));

jest.mock('~/server/controllers/mcp', () => ({
  ...jest.requireActual('~/server/controllers/mcp'),
  getMCPTools: jest.fn(async (_req, res) => {
    mockCalls.tools += 1;
    res.json({ tools: [] });
  }),
}));

const { logger } = require('@librechat/data-schemas');
const { initializeCloudFront, setCloudFrontCookies } = require('@librechat/api');
const { getLogStores } = require('~/cache');
const { jwtLogin } = require('~/strategies');
const { generateToken, listAgentApiKeys } = require('~/models');
const { User } = require('~/db/models');
const refuseBannedAccount = require('~/server/middleware/refuseBannedAccount');

const UNAUTHORIZED = JSON.stringify({ message: 'Unauthorized' });
const SCOPE_COOKIE = 'LibreChat-CloudFront-Scope';
const SIGNED_COOKIES = ['CloudFront-Key-Pair-Id', 'CloudFront-Policy', 'CloudFront-Signature'];
const cloudFrontEnv = {
  AWS_REGION: 'us-east-1',
  AWS_BUCKET_NAME: 'ban-bucket',
  CLOUDFRONT_KEY_PAIR_ID: 'K-BAN',
};

let mongoServer;
let app;
let low;
let banReads;

const banStore = () => getLogStores(ViolationTypes.BAN);

const ban = (userId) =>
  banStore().set(String(userId), {
    type: 'concurrent',
    violation_count: 20,
    duration: 60 * 60 * 1000,
    expiresAt: Date.now() + 60 * 60 * 1000,
  });

const account = async (email) => {
  const user = await User.create({
    email,
    name: email,
    username: email.split('@')[0],
    provider: 'local',
    emailVerified: true,
    role: 'USER',
  });
  return { user, userId: user._id.toString(), token: await generateToken(user) };
};

/** An account whose token outlives it: the sign-in check can't find it. */
const deletedAccount = async (email) => {
  const gone = await account(email);
  await User.deleteOne({ _id: gone.user._id });
  return gone;
};

/** The five signed-in routes, one of each kind. */
const ROUTES = {
  user: (r) => r.get('/api/user'),
  permissions: (r) => r.get('/api/permissions/agent/roles'),
  mcp: (r) => r.get('/api/mcp/tools'),
  apiKeys: (r) => r.post('/api/api-keys').send({ name: 'row key' }),
  refresh: (r) => r.post('/api/auth/cloudfront/refresh'),
};

/**
 * `/api/permissions` bans a client with no browser user agent (its `uaParser`), so rows send the
 * one `auth.checkBan.oneString.test.js` sends. C10 sends none.
 */
const BROWSER =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

const call = (route, token, cookie, { userAgent = BROWSER } = {}) => {
  let req = ROUTES[route](request(app)).set('Authorization', `Bearer ${token}`);
  if (userAgent) {
    req = req.set('User-Agent', userAgent);
  }
  return cookie ? req.set('Cookie', cookie) : req;
};

/** The names of the cookies a response sets with a value (a cleared cookie has none). */
const cookiesSet = (res) =>
  (res.headers['set-cookie'] ?? [])
    .map((cookie) => cookie.split(';')[0])
    .filter((pair) => pair.split('=')[1])
    .map((pair) => pair.split('=')[0]);

/** The scope cookie a response sets, as a request's `Cookie` header sends it back. */
const scopeCookieOf = (res) =>
  (res.headers['set-cookie'] ?? [])
    .map((cookie) => cookie.split(';')[0])
    .find((pair) => pair.startsWith(`${SCOPE_COOKIE}=`) && pair.length > SCOPE_COOKIE.length + 1);

const answer = (res) => ({
  status: res.status,
  body: res.text,
  contentType: res.headers['content-type'],
});

/** Every header but `Date`, which is the clock. */
const headersOf = (res) => {
  const { date: _date, ...headers } = res.headers;
  return headers;
};

beforeAll(async () => {
  mongoServer = await MongoMemoryServer.create({ instance: { args: ['--nounixsocket'] } });
  await mongoose.connect(mongoServer.getUri());
  const { privateKey } = crypto.generateKeyPairSync('rsa', {
    modulusLength: 2048,
    publicKeyEncoding: { type: 'spki', format: 'pem' },
    privateKeyEncoding: { type: 'pkcs1', format: 'pem' },
  });
  Object.assign(process.env, cloudFrontEnv, { CLOUDFRONT_PRIVATE_KEY: privateKey });
  const cloudFrontOn = initializeCloudFront({
    domain: 'https://cdn.example.com',
    imageSigning: 'cookies',
    cookieDomain: '.example.com',
  });
  if (!cloudFrontOn) {
    throw new Error('CloudFront signed cookies could not be turned on');
  }
  passport.use(jwtLogin());
  app = express();
  app.use(express.json());
  app.use(cookieParser());
  /** The ban check assigns req.ip, a getter in Express 5. */
  app.use((req, _res, next) => {
    Object.defineProperty(req, 'ip', { value: req.ip, writable: true, configurable: true });
    next();
  });
  app.use(passport.initialize());
  app.use('/api/auth', require('~/server/routes/auth'));
  /** Ahead of `/api/user`, as the server mounts it. */
  app.use('/api/user/password', require('~/server/routes/mindstonePassword'));
  app.use('/api/user', require('~/server/routes/user'));
  app.use('/api/permissions', require('~/server/routes/accessPermissions'));
  app.use('/api/mcp', require('~/server/routes/mcp'));
  app.use('/api/api-keys', require('~/server/routes/apiKeys'));

  /** Below the routers: CloudFront cookies set on the response, then #333's ban refusal. */
  low = express();
  low.use((req, res, next) => {
    req.user = { id: req.headers['x-row-user'] };
    if (!setCloudFrontCookies(res, { userId: req.user.id })) {
      return next(new Error('no CloudFront cookie was set'));
    }
    return next();
  });
  low.get('/', refuseBannedAccount, (_req, res) => res.json({ ok: true }));
});

afterAll(async () => {
  for (const key of [...Object.keys(cloudFrontEnv), 'CLOUDFRONT_PRIVATE_KEY']) {
    delete process.env[key];
  }
  await mongoose.disconnect();
  await mongoServer?.stop();
});

beforeEach(async () => {
  process.env.BAN_VIOLATIONS = 'true';
  mockCalls.tools = 0;
  const names = (await mongoose.connection.db.listCollections().toArray()).map((c) => c.name);
  await Promise.all(names.map((name) => mongoose.connection.db.collection(name).deleteMany({})));
  banReads = jest.spyOn(banStore(), 'get');
});

afterEach(() => {
  banReads.mockRestore();
});

describe('a banned account gets no new CloudFront signed cookies (console #364)', () => {
  it('C1: a route with no ban read of its own answers as today, with no cookie', async () => {
    const banned = await account('c1-banned@example.com');
    await ban(banned.userId);
    const res = await call('user', banned.token);
    expect(res.status).toBe(200);
    expect(res.body.email).toBe('c1-banned@example.com');
    expect(res.headers['set-cookie']).toBeUndefined();
  });

  it("C2: a route behind checkBan answers with checkBan's 403, with no cookie", async () => {
    const banned = await account('c2-banned@example.com');
    await ban(banned.userId);
    const res = await call('permissions', banned.token);
    expect(res.status).toBe(403);
    expect(res.body.message).toMatch(/temporarily banned/);
    expect(res.headers['set-cookie']).toBeUndefined();
  });

  it("C3: a route behind #333's refusal answers as an account the sign-in can't find, headers included", async () => {
    const banned = await account('c3-banned@example.com');
    await ban(banned.userId);
    const gone = await deletedAccount('c3-gone@example.com');
    const refused = await call('mcp', banned.token);
    const unknown = await call('mcp', gone.token);
    expect(answer(unknown)).toEqual({
      status: 401,
      body: UNAUTHORIZED,
      contentType: 'application/json; charset=utf-8',
    });
    expect(unknown.headers['set-cookie']).toBeUndefined();
    expect(answer(refused)).toEqual(answer(unknown));
    expect(headersOf(refused)).toEqual(headersOf(unknown));
    expect(mockCalls.tools).toBe(0);
  });

  it("C4: the agent API key route's refusal answers as an account the sign-in can't find, headers included, with no cookie and no key", async () => {
    const banned = await account('c4-banned@example.com');
    await ban(banned.userId);
    const gone = await deletedAccount('c4-gone@example.com');
    const unknown = await call('apiKeys', gone.token);
    expect(answer(unknown)).toEqual({
      status: 401,
      body: UNAUTHORIZED,
      contentType: 'application/json; charset=utf-8',
    });
    const res = await call('apiKeys', banned.token);
    expect(res.status).toBe(401);
    expect(res.text).toBe(UNAUTHORIZED);
    expect(res.headers['set-cookie']).toBeUndefined();
    expect(answer(res)).toEqual(answer(unknown));
    expect(headersOf(res)).toEqual(headersOf(unknown));
    expect(await listAgentApiKeys(banned.userId)).toEqual([]);
  });

  it("C5: the cookie refresh route answers as an account the sign-in can't find, with or without a fresh scope cookie", async () => {
    const banned = await account('c5-banned@example.com');
    const fresh = scopeCookieOf(await call('user', banned.token));
    expect(fresh).toEqual(expect.any(String));
    await ban(banned.userId);
    const gone = await deletedAccount('c5-gone@example.com');
    const unknown = await call('refresh', gone.token);
    expect(answer(unknown)).toEqual({
      status: 401,
      body: UNAUTHORIZED,
      contentType: 'application/json; charset=utf-8',
    });
    expect(unknown.headers['set-cookie']).toBeUndefined();
    for (const cookie of [undefined, fresh]) {
      const refused = await call('refresh', banned.token, cookie);
      expect(answer(refused)).toEqual(answer(unknown));
      expect(headersOf(refused)).toEqual(headersOf(unknown));
    }
  });

  it("C10: with no User-Agent, a banned account gets no cookie on any route, and checkBan's 403 where it runs", async () => {
    const banned = await account('c10-banned@example.com');
    await ban(banned.userId);
    const expected = { user: 200, permissions: 403, mcp: 401, apiKeys: 401, refresh: 401 };
    for (const [route, status] of Object.entries(expected)) {
      const res = await call(route, banned.token, undefined, { userAgent: null });
      expect({ route, userAgent: res.req.getHeader('user-agent') }).toEqual({
        route,
        userAgent: undefined,
      });
      expect({ route, status: res.status }).toEqual({ route, status });
      expect({ route, setCookie: res.headers['set-cookie'] }).toEqual({
        route,
        setCookie: undefined,
      });
      if (route === 'permissions') {
        expect(res.body.message).toMatch(/temporarily banned/);
      }
    }
    expect(mockCalls.tools).toBe(0);
    expect(await listAgentApiKeys(banned.userId)).toEqual([]);
  });
});

describe('every ban refusal sends no CloudFront cookie, with CloudFront signed cookies on (console #345)', () => {
  it("C11: banned between the cookie step's ban read and the route's, each refusal sends no cookie, with a deleted account's headers where it gives a deleted account's answer", async () => {
    /** The routes whose refusal is the answer the sign-in check gives an account it can't find. */
    const unknownAnswer = ['apiKeys', 'mcp', 'refresh'];
    for (const route of [...unknownAnswer, 'permissions']) {
      const gone = await deletedAccount(`c11-${route}-gone@example.com`);
      const unknown = await call(route, gone.token);
      const banned = await account(`c11-${route}-banned@example.com`);
      await ban(banned.userId);
      /** The same setup on a route with no ban read of its own: the cookie step does write. */
      banReads.mockClear();
      banReads.mockResolvedValueOnce(undefined);
      const written = await call('user', banned.token);
      expect({ route, written: written.status }).toEqual({ route, written: 200 });
      expect(cookiesSet(written)).toEqual(
        expect.arrayContaining([...SIGNED_COOKIES, SCOPE_COOKIE]),
      );
      banReads.mockClear();
      /** Only the cookie step's read misses the ban: it lands just after that read. */
      banReads.mockResolvedValueOnce(undefined);
      const refused = await call(route, banned.token);
      expect({ route, firstRead: banReads.mock.calls[0] }).toEqual({
        route,
        firstRead: [banned.userId],
      });
      /** The route read the ban again, after the cookie step. */
      expect({ route, readAgain: banReads.mock.calls.length > 1 }).toEqual({
        route,
        readAgain: true,
      });
      expect({ route, setCookie: refused.headers['set-cookie'] }).toEqual({
        route,
        setCookie: undefined,
      });
      if (unknownAnswer.includes(route)) {
        expect({ route, answer: answer(refused) }).toEqual({ route, answer: answer(unknown) });
        expect({ route, headers: headersOf(refused) }).toEqual({
          route,
          headers: headersOf(unknown),
        });
      } else {
        expect({ route, status: refused.status }).toEqual({ route, status: 403 });
        expect(refused.body.message).toMatch(/temporarily banned/);
      }
      expect(await listAgentApiKeys(banned.userId)).toEqual([]);
    }
    expect(mockCalls.tools).toBe(0);
  });

  it("C12: an IP ban on a signed-in route sends checkBan's 403 with no cookie", async () => {
    const ordinary = await account('c12-ok@example.com');
    banReads.mockClear();
    const before = await call('permissions', ordinary.token);
    expect(before.status).toBe(200);
    expect(cookiesSet(before)).toEqual(expect.arrayContaining([...SIGNED_COOKIES, SCOPE_COOKIE]));
    /** The address `checkBan` reads: every ban read but the account's. */
    const addresses = [
      ...new Set(banReads.mock.calls.map(([key]) => key).filter((key) => key !== ordinary.userId)),
    ];
    expect(addresses).toHaveLength(1);
    await ban(addresses[0]);

    banReads.mockClear();
    const refused = await call('permissions', ordinary.token);
    expect(banReads.mock.calls[0]).toEqual([ordinary.userId]);
    expect(refused.status).toBe(403);
    expect(refused.body.message).toMatch(/temporarily banned/);
    expect(refused.headers['set-cookie']).toBeUndefined();
  });

  it("C13: the password change's ban refusal, banned after the cookie step's ban read, sends its 404 with no cookie", async () => {
    const banned = await account('c13-banned@example.com');
    await ban(banned.userId);
    banReads.mockClear();
    /** Only the cookie step's read misses the ban: it lands just after that read. */
    banReads.mockResolvedValueOnce(undefined);
    const refused = await request(app)
      .post('/api/user/password')
      .set('Authorization', `Bearer ${banned.token}`)
      .set('User-Agent', BROWSER)
      .send({ currentPassword: 'not-checked-1', newPassword: 'A-new-Passw0rd-for-c13!' });
    expect(banReads.mock.calls[0]).toEqual([banned.userId]);
    /** The password change read the ban again, after the cookie step. */
    expect(banReads.mock.calls.length).toBeGreaterThan(1);
    expect(refused.status).toBe(404);
    expect(refused.body).toEqual({ message: 'Account not found.' });
    expect(refused.headers['set-cookie']).toBeUndefined();
  });

  it("C14: the password change's second ban refusal, banned after its own ban read, refuses the new session with its 404 and no cookie", async () => {
    const user = await User.create({
      email: 'c14-banned@example.com',
      name: 'c14-banned@example.com',
      username: 'c14-banned',
      provider: 'local',
      emailVerified: true,
      role: 'USER',
      password: await bcrypt.hash('Current-Passw0rd-c14!', 4),
    });
    const token = await generateToken(user);
    await ban(user._id.toString());
    banReads.mockClear();
    /** The cookie step's read and the password change's read miss the ban; the new session's read sees it. */
    banReads.mockResolvedValueOnce(undefined).mockResolvedValueOnce(undefined);
    const refused = await request(app)
      .post('/api/user/password')
      .set('Authorization', `Bearer ${token}`)
      .set('User-Agent', BROWSER)
      .send({ currentPassword: 'Current-Passw0rd-c14!', newPassword: 'A-new-Passw0rd-for-c14!' });
    expect(banReads.mock.calls.length).toBeGreaterThan(2);
    expect(refused.status).toBe(404);
    expect(refused.body).toEqual({ message: 'Account not found.' });
    expect(refused.headers['set-cookie']).toBeUndefined();
  });
});

describe('an ordinary account and the cost of the ban read (console #364)', () => {
  it('C6: an ordinary account gets its cookies on every kind of signed-in route', async () => {
    const ordinary = await account('c6-ok@example.com');
    const expected = { user: 200, permissions: 200, mcp: 200, apiKeys: 201, refresh: 200 };
    for (const [route, status] of Object.entries(expected)) {
      const res = await call(route, ordinary.token);
      expect({ route, status: res.status }).toEqual({ route, status });
      expect(cookiesSet(res)).toEqual(expect.arrayContaining([...SIGNED_COOKIES, SCOPE_COOKIE]));
      if (route === 'refresh') {
        expect(res.body).toEqual({ ok: true, expiresInSec: 1800, refreshAfterSec: 1500 });
      }
    }
    expect(mockCalls.tools).toBe(1);
  });

  it('C7: the ban is read only when a cookie write is due', async () => {
    const ordinary = await account('c7-ok@example.com');
    const fresh = scopeCookieOf(await call('user', ordinary.token));
    expect(fresh).toEqual(expect.any(String));

    banReads.mockClear();
    const withFresh = await call('user', ordinary.token, fresh);
    expect(withFresh.status).toBe(200);
    expect(withFresh.headers['set-cookie']).toBeUndefined();
    expect(banReads).not.toHaveBeenCalled();

    const due = await call('user', ordinary.token);
    expect(due.status).toBe(200);
    expect(cookiesSet(due)).toEqual(expect.arrayContaining([...SIGNED_COOKIES, SCOPE_COOKIE]));
    expect(banReads).toHaveBeenCalledTimes(1);
    expect(banReads).toHaveBeenCalledWith(ordinary.userId);
  });

  it('C8-SD: the ban store itself failing, the cookie step writes no cookie, and the request is answered (console #378)', async () => {
    const {
      breakBanStore,
      mendBanStore,
      banLogRecordOf,
      storeDetailsLogged,
    } = require('~/test/banStoreDown');
    const ordinary = await account('c8-down@example.com');
    breakBanStore({ keys: banLogRecordOf(ordinary.userId) });
    const res = await call('user', ordinary.token);
    mendBanStore();
    expect(res.status).toBe(200);
    expect(res.body.email).toBe('c8-down@example.com');
    expect(res.headers['set-cookie']).toBeUndefined();
    expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining('ban could not be read'), {
      error_type: 'MongoNetworkError',
    });
    expect(storeDetailsLogged(logger)).toEqual([]);
  });

  it('C8: when the ban read raises an error, no cookie is written, the failure is logged by kind and status only, and the request is answered', async () => {
    const ordinary = await account('c8-ok@example.com');
    const failure = Object.assign(new Error('ban store down at mongodb://store.example'), {
      status: 503,
    });
    banReads.mockRejectedValue(failure);
    const res = await call('user', ordinary.token);
    expect(res.status).toBe(200);
    expect(res.body.email).toBe('c8-ok@example.com');
    expect(res.headers['set-cookie']).toBeUndefined();
    expect(banReads).toHaveBeenCalledTimes(1);
    expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining('ban could not be read'), {
      error_type: 'Error',
      status: 503,
    });
    /** Every level's calls, nested values and error messages included: the error is not logged. */
    const levels = ['error', 'warn', 'info', 'debug'];
    expect(levels.filter((level) => !jest.isMockFunction(logger[level]))).toEqual([]);
    const leaks = (value, seen = new Set()) => {
      if (value === failure) return true;
      if (typeof value === 'string') return value.includes('ban store down');
      if (value && typeof value === 'object' && !seen.has(value)) {
        seen.add(value);
        return Object.values(value).some((v) => leaks(v, seen)) || leaks(value.message, seen);
      }
      return false;
    };
    const logged = levels.flatMap((level) => logger[level].mock.calls);
    expect(logged.flat().some((value) => leaks(value))).toBe(false);
  });
});

describe("#333's refusal drops a cookie set before it (console #333, #364)", () => {
  it('C9: a CloudFront cookie set on the response before the route ban read is dropped for a banned account', async () => {
    const ordinary = await account('c9-ok@example.com');
    const kept = await request(low).get('/').set('x-row-user', ordinary.userId);
    expect(kept.status).toBe(200);
    expect(cookiesSet(kept)).toEqual(expect.arrayContaining([...SIGNED_COOKIES, SCOPE_COOKIE]));

    const banned = await account('c9-banned@example.com');
    await ban(banned.userId);
    const refused = await request(low).get('/').set('x-row-user', banned.userId);
    expect(refused.status).toBe(401);
    expect(refused.text).toBe(UNAUTHORIZED);
    expect(refused.headers['set-cookie']).toBeUndefined();
  });
});
