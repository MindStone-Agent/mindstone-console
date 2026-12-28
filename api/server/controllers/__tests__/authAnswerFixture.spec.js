/**
 * The client's auth answer fixture (`client/src/hooks/__tests__/fixtures/authAnswers.json`) against the real
 * controllers (console #268): the sign-in, refresh and logout answers are sent by the real controllers for a real
 * user, and each answer's fields, and its user's, must be the fixture's. The client specs that mock these answers
 * build them from the fixture, so a change to what a controller sends fails here until the fixture is copied again.
 *
 * To copy it again: run this spec with AUTH_ANSWER_FIXTURE_PRINT=1 and take the printed answers, with each token
 * replaced by "<token>".
 */
const path = require('path');
const express = require('express');
const passport = require('passport');
const mongoose = require('mongoose');
const request = require('supertest');
const { MongoMemoryServer } = require('mongodb-memory-server');

jest.mock('~/server/services/Config', () => ({
  getAppConfig: jest.fn().mockResolvedValue({ fileStrategy: 'local', balance: { enabled: false } }),
}));

const { refreshController } = require('~/server/controllers/AuthController');
const { loginController } = require('~/server/controllers/auth/LoginController');
const { logoutController } = require('~/server/controllers/auth/LogoutController');
const { getUserController } = require('~/server/controllers/UserController');
const jwtLogin = require('~/strategies/jwtStrategy');
const { findUser } = require('~/models');
const { User, Session } = require('~/db/models');

const FIXTURE = require(
  path.resolve(__dirname, '../../../../client/src/hooks/__tests__/fixtures/authAnswers.json'),
);
const EMAIL = 'fixture.user@example.com';

let mongoServer;
let server;

const buildApp = () => {
  const app = express();
  app.use(express.json());
  passport.use(jwtLogin());
  app.use(passport.initialize());
  /** The local strategy's own lookup, as it hands the user to the sign-in controller. */
  app.post('/api/auth/login', async (req, res, next) => {
    req.user = await findUser({ email: EMAIL }, '+password');
    next();
  });
  app.post('/api/auth/login', loginController);
  app.post('/api/auth/refresh', refreshController);
  app.post(
    '/api/auth/logout',
    (req, _res, next) => {
      req.user = { _id: req.body.userId, id: req.body.userId, provider: 'local' };
      req.session = { destroy: () => undefined };
      next();
    },
    logoutController,
  );
  app.get(
    '/api/user',
    passport.authenticate('jwt', { session: false }),
    (req, _res, next) => {
      req.config = { fileStrategy: 'local' };
      next();
    },
    getUserController,
  );
  return app;
};

const refreshCookie = (res) => {
  const header = (res.headers['set-cookie'] ?? []).find((cookie) =>
    cookie.startsWith('refreshToken='),
  );
  return decodeURIComponent(header.split(';')[0].slice('refreshToken='.length));
};

/** The answer as the browser receives it: its JSON text, parsed. */
const asReceived = (body) => JSON.parse(JSON.stringify(body));
const keys = (value) => Object.keys(value ?? {}).sort();
/** Each answer is read in `beforeAll`, so a request that fails stops the suite with what it got. */
const answered = (res, name) => {
  if (res.status !== 200) {
    throw new Error(`the ${name} request answered ${res.status}`);
  }
};

describe('the client auth answer fixture matches the real controllers (console #268)', () => {
  const answers = {};

  beforeAll(async () => {
    mongoServer = await MongoMemoryServer.create();
    await mongoose.connect(mongoServer.getUri());
    process.env.JWT_SECRET = 'fixture-test-secret';
    process.env.JWT_REFRESH_SECRET = 'fixture-test-refresh-secret';
    process.env.NODE_ENV = 'test';
    server = buildApp().listen(0);
    await Session.deleteMany({});
    await User.deleteMany({});
    const user = await User.create({
      email: EMAIL,
      name: 'Fixture User',
      username: 'fixture.user',
      provider: 'local',
      emailVerified: true,
      role: 'USER',
    });
    const userId = user._id.toString();

    const login = await request(server).post('/api/auth/login').send({});
    answered(login, 'login');
    answers.login = asReceived(login.body);

    const refresh = await request(server)
      .post('/api/auth/refresh')
      .set('Cookie', `refreshToken=${refreshCookie(login)}; token_provider=librechat`)
      .send({});
    answered(refresh, 'refresh');
    answers.refresh = asReceived(refresh.body);

    const me = await request(server)
      .get('/api/user')
      .set('Authorization', `Bearer ${answers.login.token}`);
    answered(me, 'me');
    answers.user = asReceived(me.body);

    const logout = await request(server).post('/api/auth/logout').send({ userId });
    answered(logout, 'logout');
    answers.logout = asReceived(logout.body);

    if (process.env.AUTH_ANSWER_FIXTURE_PRINT === '1') {
      process.stdout.write(`${JSON.stringify(answers, null, 2)}\n`);
    }
  });

  afterAll(async () => {
    await new Promise((resolve) => server.close(resolve));
    await mongoose.disconnect();
    await mongoServer.stop();
  });

  it.each(['login', 'refresh', 'logout'])(
    "the %s answer's fields, and its user's, are the fixture's",
    (name) => {
      expect(keys(FIXTURE[name])).toEqual(keys(answers[name]));
      expect(keys(FIXTURE[name].user)).toEqual(keys(answers[name].user));
    },
  );

  it("the account's id: the refresh answer's user has `_id` and no `id`; the sign-in answer's has both", () => {
    expect(typeof answers.refresh.user._id).toBe('string');
    expect(answers.refresh.user).not.toHaveProperty('id');
    expect(FIXTURE.refresh.user).not.toHaveProperty('id');
    expect(answers.login.user.id).toBe(answers.login.user._id);
    expect(answers.refresh.user._id).toBe(answers.login.user._id);
  });

  it('the signed-in user read (/api/user) carries `id`, the same as its `_id`', () => {
    expect(answers.user.id).toBe(answers.login.user._id);
    expect(answers.user._id).toBe(answers.login.user._id);
  });
});
