/**
 * The local (non-OpenID) refresh route against a real MongoDB: refresh-token rotation, the short
 * grace window for the token a rotation just replaced, and the refusals that stay refusals (#149).
 *
 * The refresh token is a JWT whose `iat` and `exp` have one-second resolution, so two rotations in
 * the same wall-clock second sign the same token and a race between them is invisible. The suite
 * steps the clock one second on every signature (`stepClockOnSign`) so each rotation produces a
 * distinct token, as it does in production whenever the two requests straddle a second boundary.
 */
const express = require('express');
const jwt = require('jsonwebtoken');
const mongoose = require('mongoose');
const request = require('supertest');
const { MongoMemoryServer } = require('mongodb-memory-server');
const { logger } = require('@librechat/data-schemas');

jest.mock('~/server/services/Config', () => ({
  getAppConfig: jest.fn().mockResolvedValue({ fileStrategy: 'local', balance: { enabled: false } }),
}));

const { refreshController } = require('~/server/controllers/AuthController');
const { logoutController } = require('~/server/controllers/auth/LogoutController');
const { setAuthTokens } = require('~/server/services/AuthService');
const { User, Session } = require('~/db/models');

const BROWSER_UA = 'Mozilla/5.0 (Macintosh) TestBrowser/1.0';
const OTHER_UA = 'curl/8.0';

let mongoServer;
/** One listening server for the suite: an ephemeral server per request drops sockets under load. */
let server;
let clockSkewMs = 0;
const realDateNow = Date.now;

const buildApp = () => {
  const app = express();
  app.use(express.json());
  /** Stands in for the login controller: it issues tokens exactly as sign-in does. */
  app.post('/test/sign-in/:userId', async (req, res) => {
    const token = await setAuthTokens(req.params.userId, res, null, req);
    res.status(200).send({ token });
  });
  app.post('/api/auth/refresh', refreshController);
  /** requireJwtAuth is not under test; it resolves the user before the logout controller. */
  app.post(
    '/api/auth/logout/:userId',
    (req, _res, next) => {
      req.user = { _id: req.params.userId, id: req.params.userId, provider: 'local' };
      req.session = { destroy: () => undefined };
      next();
    },
    logoutController,
  );
  return app;
};

/** The value of one Set-Cookie, or undefined when the response did not set it. */
const setCookieValue = (res, name) => {
  const header = res.headers['set-cookie'] ?? [];
  const match = header.find((cookie) => cookie.startsWith(`${name}=`));
  if (!match) {
    return undefined;
  }
  return decodeURIComponent(match.split(';')[0].slice(name.length + 1));
};

const cookieHeader = (refreshToken) => `refreshToken=${refreshToken}; token_provider=librechat`;

const refresh = (app, refreshToken, userAgent = BROWSER_UA) =>
  request(app)
    .post('/api/auth/refresh')
    .set('Cookie', cookieHeader(refreshToken))
    .set('User-Agent', userAgent)
    .send({});

const signIn = async (app, userId, userAgent = BROWSER_UA) => {
  const res = await request(app)
    .post(`/test/sign-in/${userId}`)
    .set('User-Agent', userAgent)
    .send({});
  expect(res.status).toBe(200);
  const refreshToken = setCookieValue(res, 'refreshToken');
  expect(refreshToken).toBeTruthy();
  return refreshToken;
};

const createUser = async (email) => {
  const user = await User.create({
    email,
    name: email,
    username: email.split('@')[0],
    provider: 'local',
    emailVerified: true,
    role: 'USER',
  });
  return user._id.toString();
};

/** Every string any logger call received, flattened, to check no token leaked into the logs. */
const loggedText = () =>
  ['warn', 'info', 'error', 'debug']
    .flatMap((level) => logger[level].mock.calls)
    .map((args) =>
      JSON.stringify(args, (_key, value) => (value instanceof Error ? value.message : value)),
    )
    .join('\n');

/** Refusals that revoked the session (reuse detection). A legitimate race must never add one. */
const revocationsLogged = () =>
  logger.warn.mock.calls.filter(([, meta]) => meta?.sessionRevoked === true).length;

/** The session's stored list of replaced tokens. */
const rotatedEntries = async (uid) =>
  (await Session.findOne({ user: uid }).lean())?.rotatedRefreshTokens ?? [];

describe('refreshController – local refresh-token rotation (#149)', () => {
  let app;
  let userId;

  beforeAll(async () => {
    mongoServer = await MongoMemoryServer.create();
    await mongoose.connect(mongoServer.getUri());
    server = buildApp().listen(0);
    process.env.JWT_REFRESH_SECRET = 'rotation-test-refresh-secret';
    process.env.JWT_SECRET = 'rotation-test-secret';
  });

  afterAll(async () => {
    await new Promise((resolve) => server.close(resolve));
    await mongoose.disconnect();
    await mongoServer.stop();
  });

  beforeEach(async () => {
    process.env.NODE_ENV = 'test';
    delete process.env.REFRESH_TOKEN_GRACE_MS;
    clockSkewMs = 0;
    jest.spyOn(Date, 'now').mockImplementation(() => realDateNow() + clockSkewMs);
    const realSign = jwt.sign.bind(jwt);
    jest.spyOn(jwt, 'sign').mockImplementation((...args) => {
      clockSkewMs += 1000;
      return realSign(...args);
    });
    for (const level of ['warn', 'info', 'error', 'debug']) {
      jest.spyOn(logger, level).mockImplementation(() => undefined);
    }
    await Session.deleteMany({});
    await User.deleteMany({});
    app = server;
    userId = await createUser('admin@example.com');
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('rotates the refresh token on every refresh', async () => {
    const t0 = await signIn(app, userId);
    const first = await refresh(app, t0);
    expect(first.status).toBe(200);
    expect(first.body.token).toBeTruthy();
    const t1 = setCookieValue(first, 'refreshToken');
    expect(t1).toBeTruthy();
    expect(t1).not.toBe(t0);

    const second = await refresh(app, t1);
    expect(second.status).toBe(200);
    expect(setCookieValue(second, 'refreshToken')).not.toBe(t1);
  });

  it('a refresh that arrives with the token another refresh just rotated still gets an access token, and the session survives', async () => {
    const t0 = await signIn(app, userId);
    const winner = await refresh(app, t0);
    expect(winner.status).toBe(200);
    const t1 = setCookieValue(winner, 'refreshToken');

    const late = await refresh(app, t0);
    expect(late.status).toBe(200);
    expect(late.body.token).toBeTruthy();
    /** The late answer must not overwrite the browser's current cookie with anything. */
    expect(setCookieValue(late, 'refreshToken')).toBeUndefined();

    const next = await refresh(app, t1);
    expect(next.status).toBe(200);
    expect(next.body.token).toBeTruthy();

    expect(revocationsLogged()).toBe(0);
    expect(await Session.countDocuments({ user: userId })).toBe(1);
    const graceLog = logger.info.mock.calls.find(([message]) =>
      String(message).includes('inside the grace window'),
    );
    expect(graceLog?.[1]).toEqual({
      userId,
      sessionId: (await Session.findOne({ user: userId }))._id.toString(),
    });
    expect(loggedText()).not.toContain(t0);
  });

  it("the client's plain and retry refreshes overlapping (same browser) both get a token and revoke nothing", async () => {
    for (let round = 0; round < 10; round++) {
      await Session.deleteMany({});
      const t0 = await signIn(app, userId);
      const [plain, retry] = await Promise.all([
        refresh(app, t0),
        request(app)
          .post('/api/auth/refresh?retry=true')
          .set('Cookie', cookieHeader(t0))
          .set('User-Agent', BROWSER_UA)
          .send({}),
      ]);
      expect(plain.body.token).toBeTruthy();
      expect(retry.body.token).toBeTruthy();
      const cookie =
        setCookieValue(plain, 'refreshToken') ?? setCookieValue(retry, 'refreshToken') ?? t0;
      expect((await refresh(app, cookie)).body.token).toBeTruthy();
      expect(await Session.countDocuments({ user: userId })).toBe(1);
    }
    expect(revocationsLogged()).toBe(0);
  });

  it('two concurrent refreshes with the same cookie both succeed, and whichever cookie the browser keeps still refreshes', async () => {
    for (let round = 0; round < 10; round++) {
      await Session.deleteMany({});
      const t0 = await signIn(app, userId);
      const [a, b] = await Promise.all([refresh(app, t0), refresh(app, t0)]);
      expect([a.status, b.status]).toEqual([200, 200]);
      expect(a.body.token).toBeTruthy();
      expect(b.body.token).toBeTruthy();

      /** The browser keeps the last Set-Cookie it received, in either order; both orders must work. */
      const kept = [setCookieValue(a, 'refreshToken'), setCookieValue(b, 'refreshToken')].map(
        (cookie) => cookie ?? t0,
      );
      for (const cookie of kept) {
        const after = await refresh(app, cookie);
        expect(after.status).toBe(200);
        expect(after.body.token).toBeTruthy();
      }
      expect(await Session.countDocuments({ user: userId })).toBe(1);
    }
    expect(revocationsLogged()).toBe(0);
  });

  it('the journey shape: sign in, then a page-boot refresh and an explicit refresh with the same cookie, repeated', async () => {
    /**
     * J15 opens the SPA (whose boot refreshes) and at once refreshes through page.evaluate(fetch).
     * Either request can reach the server first, and either response can be the last Set-Cookie
     * the browser applies. Each round plays one ordering: the explicit request overlapping the
     * boot refresh, or reaching the server after the boot rotated (sent before its cookie landed);
     * the browser then keeps the boot's cookie or the explicit's, whichever arrived last.
     */
    const orderings = [
      { explicitLate: false, keep: 'boot' },
      { explicitLate: false, keep: 'explicit' },
      { explicitLate: true, keep: 'boot' },
      { explicitLate: true, keep: 'explicit' },
    ];
    for (let round = 0; round < 20; round++) {
      const { explicitLate, keep } = orderings[round % orderings.length];
      const t0 = await signIn(app, userId);
      let boot;
      let explicit;
      if (explicitLate) {
        boot = await refresh(app, t0);
        explicit = await refresh(app, t0);
      } else {
        [boot, explicit] = await Promise.all([refresh(app, t0), refresh(app, t0)]);
      }
      expect(boot.body.token).toBeTruthy();
      expect(explicit.body.token).toBeTruthy();

      const bootCookie = setCookieValue(boot, 'refreshToken');
      const explicitCookie = setCookieValue(explicit, 'refreshToken');
      const browserCookie =
        (keep === 'boot' ? (bootCookie ?? explicitCookie) : (explicitCookie ?? bootCookie)) ?? t0;
      const following = await refresh(app, browserCookie);
      expect(following.body.token).toBeTruthy();
    }
    expect(revocationsLogged()).toBe(0);
    expect(await Session.countDocuments({ user: userId })).toBe(20);
  });

  it('a replaced token reused after the grace window is refused, revokes the session, and is logged without the token', async () => {
    const t0 = await signIn(app, userId);
    const winner = await refresh(app, t0);
    expect(winner.status).toBe(200);
    const t1 = setCookieValue(winner, 'refreshToken');

    clockSkewMs += 11_000;
    const late = await refresh(app, t0);
    expect(late.status).toBe(401);
    expect(late.body.token).toBeUndefined();
    expect(setCookieValue(late, 'refreshToken')).toBeUndefined();

    const text = loggedText();
    expect(text).toContain('reused after the grace window');
    expect(text).not.toContain(t0);
    expect(text).not.toContain(t1);

    /** Reuse after the window is treated as theft: the whole session is revoked. */
    expect(revocationsLogged()).toBe(1);
    expect(await Session.countDocuments({ user: userId })).toBe(0);
    const current = await refresh(app, t1);
    expect(current.status).toBe(401);
    expect(current.body.token).toBeUndefined();
  });

  it('a replaced token from a different user agent, even inside the window, is refused and revokes the session', async () => {
    const t0 = await signIn(app, userId);
    const winner = await refresh(app, t0);
    expect(winner.status).toBe(200);
    const t1 = setCookieValue(winner, 'refreshToken');

    const other = await refresh(app, t0, OTHER_UA);
    expect(other.status).toBe(401);
    expect(other.body.token).toBeUndefined();
    const text = loggedText();
    expect(text).toContain('different user agent');
    expect(text).not.toContain(t0);
    expect(revocationsLogged()).toBe(1);
    expect(await Session.countDocuments({ user: userId })).toBe(0);
    expect((await refresh(app, t1)).status).toBe(401);
  });

  it('a replaced token with no user agent is refused and revokes the session', async () => {
    const t0 = await signIn(app, userId);
    expect((await refresh(app, t0)).status).toBe(200);
    const res = await request(app)
      .post('/api/auth/refresh')
      .set('Cookie', cookieHeader(t0))
      .set('User-Agent', '')
      .send({});
    expect(res.status).toBe(401);
    expect(res.body.token).toBeUndefined();
    expect(revocationsLogged()).toBe(1);
    expect(await Session.countDocuments({ user: userId })).toBe(0);
  });

  it('logout inside the window ends the session: neither the current nor the replaced token refreshes', async () => {
    const t0 = await signIn(app, userId);
    const winner = await refresh(app, t0);
    const t1 = setCookieValue(winner, 'refreshToken');

    const out = await request(app)
      .post(`/api/auth/logout/${userId}`)
      .set('Cookie', cookieHeader(t1))
      .set('User-Agent', BROWSER_UA)
      .send({});
    expect(out.status).toBe(200);

    expect((await refresh(app, t1)).body.token).toBeUndefined();
    expect((await refresh(app, t0)).body.token).toBeUndefined();
    expect(await Session.countDocuments({ user: userId })).toBe(0);
  });

  it('logout with the replaced token (a tab that has not seen the rotation yet) still ends the session', async () => {
    const t0 = await signIn(app, userId);
    const winner = await refresh(app, t0);
    const t1 = setCookieValue(winner, 'refreshToken');

    const out = await request(app)
      .post(`/api/auth/logout/${userId}`)
      .set('Cookie', cookieHeader(t0))
      .set('User-Agent', BROWSER_UA)
      .send({});
    expect(out.status).toBe(200);

    expect((await refresh(app, t1)).body.token).toBeUndefined();
    expect((await refresh(app, t0)).body.token).toBeUndefined();
    expect(await Session.countDocuments({ user: userId })).toBe(0);
  });

  it('revoking every session (password reset) inside the window refuses the replaced token', async () => {
    const t0 = await signIn(app, userId);
    const winner = await refresh(app, t0);
    const t1 = setCookieValue(winner, 'refreshToken');

    await Session.deleteMany({ user: userId });

    expect((await refresh(app, t0)).body.token).toBeUndefined();
    expect((await refresh(app, t1)).body.token).toBeUndefined();
  });

  it("another user's sign-in does not affect the first user's session", async () => {
    const t0 = await signIn(app, userId);
    const otherId = await createUser('second@example.com');
    const otherToken = await signIn(app, otherId, OTHER_UA);
    expect((await refresh(app, otherToken, OTHER_UA)).status).toBe(200);

    const res = await refresh(app, t0);
    expect(res.status).toBe(200);
    expect(res.body.token).toBeTruthy();
    expect(await Session.countDocuments({ user: userId })).toBe(1);
  });

  it("a user's replaced token does not refresh as another user", async () => {
    const t0 = await signIn(app, userId);
    expect((await refresh(app, t0)).status).toBe(200);
    const otherId = await createUser('second@example.com');
    await signIn(app, otherId);

    /** Same token, but a forged claim for the other user: the signature check refuses it. */
    const forged = jwt.decode(t0);
    const tampered = jwt.sign({ ...forged, id: otherId }, 'not-the-secret');
    expect((await refresh(app, tampered)).body.token).toBeUndefined();
  });

  it('a token for a session that never existed is refused and logged as not found', async () => {
    const stray = jwt.sign(
      { id: userId, sessionId: new mongoose.Types.ObjectId().toString() },
      process.env.JWT_REFRESH_SECRET,
      { expiresIn: 3600 },
    );
    const res = await refresh(app, stray);
    expect(res.status).toBe(401);
    const text = loggedText();
    expect(text).toContain('not found');
    expect(text).not.toContain(stray);
  });

  it('a database error during rotation is logged by name and code only, never the token hash', async () => {
    const t0 = await signIn(app, userId);
    const { hashToken } = require('@librechat/data-schemas');
    const presentedHash = await hashToken(t0);
    const dbError = Object.assign(
      new Error(`E11000 duplicate key error dup key: { refreshTokenHash: "${presentedHash}" }`),
      { name: 'MongoServerError', code: 11000 },
    );
    jest.spyOn(mongoose.models.Session, 'findOneAndUpdate').mockImplementation(() => ({
      exec: () => Promise.reject(dbError),
    }));

    const res = await refresh(app, t0);
    expect(res.status).toBe(403);
    const text = loggedText();
    expect(text).toContain('MongoServerError');
    expect(text).not.toContain(presentedHash);
    expect(text).not.toContain(t0);
  });

  it('REFRESH_TOKEN_GRACE_MS=0 means no grace and no reuse detection', async () => {
    process.env.REFRESH_TOKEN_GRACE_MS = '0';
    const t0 = await signIn(app, userId);
    expect((await refresh(app, t0)).status).toBe(200);
    expect(await rotatedEntries(userId)).toHaveLength(0);
    expect((await refresh(app, t0)).status).toBe(401);
    expect(revocationsLogged()).toBe(0);
    expect(loggedText()).toContain('not found');
  });

  it('a negative REFRESH_TOKEN_GRACE_MS fails closed: grace is off, not the default', async () => {
    process.env.REFRESH_TOKEN_GRACE_MS = '-1';
    const t0 = await signIn(app, userId);
    expect((await refresh(app, t0)).status).toBe(200);
    expect(await rotatedEntries(userId)).toHaveLength(0);
    expect((await refresh(app, t0)).status).toBe(401);
  });

  it('caps a larger REFRESH_TOKEN_GRACE_MS at 60 seconds: grace at about 58 s, refused past 60 s', async () => {
    process.env.REFRESH_TOKEN_GRACE_MS = String(10 * 60 * 1000);
    const t0 = await signIn(app, userId);
    /** No signature runs before the rotation reads the clock, so this is the rotation time (± ms). */
    const rotatedAt = Date.now();
    expect((await refresh(app, t0)).status).toBe(200);
    const [entry] = await rotatedEntries(userId);
    const window = entry.graceUntil.getTime() - rotatedAt;
    expect(window).toBeGreaterThanOrEqual(60_000);
    expect(window).toBeLessThan(60_000 + 1_000);

    /** The clock moves one second per signature; aim at 58 s after the rotation. */
    clockSkewMs += rotatedAt + 58_000 - Date.now();
    const inside = await refresh(app, t0);
    expect(inside.status).toBe(200);
    expect(inside.body.token).toBeTruthy();

    clockSkewMs += rotatedAt + 62_000 - Date.now();
    expect((await refresh(app, t0)).status).toBe(401);
  });

  it('keeps replaced tokens past their window up to five, dropping the oldest', async () => {
    const tokens = [await signIn(app, userId)];
    const rotate = async () => {
      const res = await refresh(app, tokens[tokens.length - 1]);
      expect(res.status).toBe(200);
      tokens.push(setCookieValue(res, 'refreshToken'));
    };
    for (let i = 0; i < 6; i++) {
      await rotate();
    }
    /** Every window has passed; one more rotation must not prune the expired entries. */
    clockSkewMs += 120_000;
    await rotate();
    const entries = await rotatedEntries(userId);
    expect(entries).toHaveLength(5);
    expect(entries.filter((entry) => entry.graceUntil.getTime() < Date.now())).toHaveLength(4);

    /** t0 and t1 fell off the list: refused as not found, nothing revoked. */
    expect((await refresh(app, tokens[1])).status).toBe(401);
    expect(loggedText()).toContain('not found');
    expect(revocationsLogged()).toBe(0);
    expect(await Session.countDocuments({ user: userId })).toBe(1);

    /** t2 is past its window but still listed: its reuse is recognised and revokes the session. */
    expect((await refresh(app, tokens[2])).status).toBe(401);
    expect(revocationsLogged()).toBe(1);
    expect(await Session.countDocuments({ user: userId })).toBe(0);
  });
});
