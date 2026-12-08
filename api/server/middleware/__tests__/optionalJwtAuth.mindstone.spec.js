/** MindStone Console #160: optional auth treats an account with a temporary password as signed out. */
let mockUser;
jest.mock('passport', () => ({
  _strategy: jest.fn(() => undefined),
  authenticate: jest.fn((_strategy, _options, callback) => () => callback(null, mockUser)),
}));
jest.mock('@librechat/api', () => ({
  isEnabled: () => false,
  tenantContextMiddleware: (_req, _res, next) => next(),
}));

const optionalJwtAuth = require('../optionalJwtAuth');

const run = (user) => {
  mockUser = user;
  const req = { headers: {} };
  return new Promise((resolve) => optionalJwtAuth(req, {}, () => resolve(req.user)));
};

describe('optionalJwtAuth and a temporary password (console #160)', () => {
  it('an account with a temporary password is treated as signed out', async () => {
    expect(await run({ id: 'u1', mustChangePassword: true })).toBeUndefined();
  });

  it('any other signed-in account is signed in', async () => {
    expect(await run({ id: 'u2', mustChangePassword: false })).toMatchObject({ id: 'u2' });
  });
});
