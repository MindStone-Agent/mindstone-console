/**
 * Agent API keys and the account's ban (console #316): a banned account makes no key, and a key
 * made before the ban stops working. A disabled owner's key keeps #160's refusal. An ordinary
 * account makes a key and uses it.
 *
 * Runs the real key router (`/api/api-keys`) and the real agent API router (`/api/agents/v1`),
 * with the real sign-in check (`requireJwtAuth` and its strategy), the real key check, and the real
 * models and ban store on an in-memory MongoDB. The role lookup is a stand-in that grants remote
 * agents, and the app config is the default one.
 */
const express = require('express');
const passport = require('passport');
const request = require('supertest');
const mongoose = require('mongoose');
const { MongoMemoryServer } = require('mongodb-memory-server');
const { ViolationTypes } = require('librechat-data-provider');

jest.mock('~/server/services/Config', () => ({
  ...jest.requireActual('~/server/services/Config'),
  getAppConfig: jest.fn().mockResolvedValue({ fileStrategy: 'local', balance: { enabled: false } }),
}));

jest.mock('~/models', () => ({
  ...jest.requireActual('~/models'),
  getRoleByName: jest.fn().mockResolvedValue({
    permissions: { REMOTE_AGENTS: { USE: true, CREATE: true, SHARE: true } },
  }),
}));

const { getLogStores } = require('~/cache');
const { jwtLogin } = require('~/strategies');
const { generateToken, listAgentApiKeys } = require('~/models');
const { User } = require('~/db/models');

let mongoServer;
let app;

const ban = (userId) =>
  getLogStores(ViolationTypes.BAN).set(String(userId), {
    type: 'concurrent',
    violation_count: 20,
    duration: 60 * 60 * 1000,
    expiresAt: Date.now() + 60 * 60 * 1000,
  });

const createUser = async (email, extra = {}) => {
  const user = await User.create({
    email,
    name: email,
    username: email.split('@')[0],
    provider: 'local',
    emailVerified: true,
    role: 'ADMIN',
    ...extra,
  });
  return { user, userId: user._id.toString(), token: await generateToken(user) };
};

const makeKey = (token) =>
  request(app)
    .post('/api/api-keys')
    .set('Authorization', `Bearer ${token}`)
    .send({ name: 'row key' });

const useKey = (key) =>
  request(app).get('/api/agents/v1/models').set('Authorization', `Bearer ${key}`);

const answer = (res) => ({ status: res.status, body: res.text });

beforeAll(async () => {
  mongoServer = await MongoMemoryServer.create({ instance: { args: ['--nounixsocket'] } });
  await mongoose.connect(mongoServer.getUri());
  passport.use(jwtLogin());
  app = express();
  app.use(express.json());
  app.use(passport.initialize());
  app.use('/api/api-keys', require('~/server/routes/apiKeys'));
  app.use('/api/agents/v1', require('~/server/routes/agents/openai'));
  /** Last, as production mounts it (`server/index.js`). */
  app.use(require('@librechat/api').ErrorController);
});

afterAll(async () => {
  await mongoose.disconnect();
  await mongoServer?.stop();
});

beforeEach(async () => {
  process.env.BAN_VIOLATIONS = 'true';
  const names = (await mongoose.connection.db.listCollections().toArray()).map((c) => c.name);
  await Promise.all(names.map((name) => mongoose.connection.db.collection(name).deleteMany({})));
});

describe('agent API keys and the ban (console #316)', () => {
  it('K0: an ordinary account makes a key, and the key works', async () => {
    const { token } = await createUser('keys-ok@example.com');
    const made = await makeKey(token);
    expect(made.status).toBe(201);
    expect(made.body.key).toEqual(expect.any(String));
    const used = await useKey(made.body.key);
    expect(used.status).toBe(200);
  });

  it("K1: a banned account makes no key, and is answered as an account the sign-in can't find", async () => {
    const { userId, token } = await createUser('keys-banned@example.com');
    await ban(userId);
    const refused = await makeKey(token);
    expect(await listAgentApiKeys(userId)).toEqual([]);

    const gone = await createUser('keys-gone@example.com');
    await User.deleteOne({ _id: gone.user._id });
    const unknown = await makeKey(gone.token);
    expect(answer(unknown)).toEqual({
      status: 401,
      body: JSON.stringify({ message: 'Unauthorized' }),
    });
    expect(answer(refused)).toEqual(answer(unknown));
  });

  it('K3: a key made before the ban stops working, answered as an invalid key', async () => {
    const { userId, token } = await createUser('keys-later@example.com');
    const made = await makeKey(token);
    expect(made.status).toBe(201);
    expect((await useKey(made.body.key)).status).toBe(200);

    await ban(userId);
    const refused = await useKey(made.body.key);
    const invalid = await useKey(`${made.body.key.slice(0, -4)}zzzz`);
    expect(invalid.status).toBe(401);
    expect(answer(refused)).toEqual(answer(invalid));
  });

  it("K-SD1: the account's ban can't be read from the store: no key is made (console #378)", async () => {
    const { breakBanStore, mendBanStore, storeDetailsLogged } = require('~/test/banStoreDown');
    const { logger } = require('@librechat/data-schemas');
    const { userId, token } = await createUser('keys-down@example.com');
    breakBanStore();
    const refused = await makeKey(token);
    mendBanStore();
    expect(answer(refused)).toEqual({ status: 500, body: 'An unknown error occurred.' });
    expect(await listAgentApiKeys(userId)).toEqual([]);
    expect(storeDetailsLogged(logger)).toEqual([]);
  });

  it("K-SD2: the owner's ban can't be read from the store: an existing key is refused (console #378)", async () => {
    const { breakBanStore, mendBanStore, storeDetailsLogged } = require('~/test/banStoreDown');
    const { logger } = require('@librechat/data-schemas');
    const { token } = await createUser('keys-down-later@example.com');
    const made = await makeKey(token);
    expect(made.status).toBe(201);
    breakBanStore();
    const refused = await useKey(made.body.key);
    mendBanStore();
    /** The key check's answer to an error, not its invalid-key answer (Q7). */
    expect(answer(refused)).toEqual({
      status: 500,
      body: JSON.stringify({
        error: {
          message: 'Internal server error during authentication',
          type: 'server_error',
          code: 'internal_error',
        },
      }),
    });
    /** The key check logs the error it caught: the store's kind only. */
    expect(storeDetailsLogged(logger)).toEqual([]);
  });

  it("K4: a disabled owner's existing key is refused with #160's answer", async () => {
    const { user, token } = await createUser('keys-disabled@example.com');
    const made = await makeKey(token);
    expect(made.status).toBe(201);
    await User.updateOne({ _id: user._id }, { disabledAt: new Date() });
    const refused = await useKey(made.body.key);
    expect(refused.status).toBe(403);
    expect(refused.body).toEqual({
      error: {
        message: 'This account is disabled. Ask your Admin to enable it.',
        type: 'invalid_request_error',
        code: 'account_disabled',
      },
    });
  });
});
