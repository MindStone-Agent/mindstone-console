/**
 * Console #357: sign-in's stand-in compare is made at the bcrypt cost stored passwords are hashed at,
 * read from the one shared setting, so changing the setting moves both. Here it is 5, not the default.
 */
jest.mock('~/server/services/MindStone/passwordHash', () => ({ PASSWORD_HASH_ROUNDS: 5 }));
jest.mock('~/server/services/Config', () => ({
  getAppConfig: jest.fn().mockResolvedValue({ fileStrategy: 'local', balance: { enabled: false } }),
}));

const mongoose = require('mongoose');
const bcrypt = require('bcryptjs');
const { MongoMemoryServer } = require('mongodb-memory-server');
const { SIGN_IN_REFUSED_MESSAGE } = require('~/server/services/MindStone/accountState');
const { registerUser } = require('~/server/services/AuthService');
const { User } = require('~/db/models');
const localLogin = require('./localStrategy');

const PASSWORD = 'correct horse battery staple 1';
const banViolations = process.env.BAN_VIOLATIONS;

function signIn(email) {
  return new Promise((resolve, reject) => {
    const strategy = localLogin();
    strategy.success = (user) => resolve({ email: user.email });
    strategy.fail = (info) => resolve({ message: info.message });
    strategy.error = reject;
    strategy.authenticate({ body: { email, password: PASSWORD }, ip: '127.0.0.1' });
  });
}

describe('the stand-in compare follows the shared rounds setting (console #357)', () => {
  let mongo;

  beforeAll(async () => {
    process.env.BAN_VIOLATIONS = 'false';
    mongo = await MongoMemoryServer.create();
    await mongoose.connect(mongo.getUri());
  });

  afterAll(async () => {
    process.env.BAN_VIOLATIONS = banViolations;
    await mongoose.disconnect();
    await mongo?.stop();
  });

  it('C2 with the cost set to 5, a fresh real hash and the stand-in are both made at 5', async () => {
    const registered = await registerUser({
      email: 'fresh@example.com',
      password: PASSWORD,
      confirm_password: PASSWORD,
      name: 'Fresh account',
      username: 'fresh',
    });
    expect(registered.status).toBe(200);
    const stored = await User.findOne({ email: 'fresh@example.com' }, '+password').lean();
    const realCost = bcrypt.getRounds(stored.password);
    expect(realCost).toBe(5);

    const compare = jest.spyOn(bcrypt, 'compare');
    try {
      expect(await signIn('nobody@example.com')).toEqual({ message: SIGN_IN_REFUSED_MESSAGE });
      expect(compare.mock.calls.map(([, hash]) => bcrypt.getRounds(hash))).toEqual([realCost]);
    } finally {
      compare.mockRestore();
    }
  });
});
