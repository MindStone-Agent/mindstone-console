/**
 * MindStone Console #160: a disabled account at local sign-in, no self-sign-up, and changing your own
 * password (the only thing a temporary password allows).
 */
const bcrypt = require('bcryptjs');

let mockLocalVerify;
jest.mock('passport-local', () => ({
  Strategy: jest.fn((_opts, verify) => {
    mockLocalVerify = verify;
    return { name: 'local' };
  }),
}));

let mockLocalResult;
jest.mock('passport', () => ({
  authenticate: jest.fn((_strategy, callback) => () => callback(...mockLocalResult)),
}));

jest.mock('@librechat/data-schemas', () => ({
  logger: { info: jest.fn(), warn: jest.fn(), debug: jest.fn(), error: jest.fn() },
}));

jest.mock('@librechat/api', () => ({
  isEnabled: (value) => value === true || String(value).toLowerCase() === 'true',
  checkEmailConfig: () => false,
  comparePassword: jest.fn(async () => true),
  hasLocalPassword: jest.requireActual('../../../../../packages/api/src/auth/password')
    .hasLocalPassword,
}));

/** Console #316 and #357: sign-in and the minting door read the ban; no account here is banned. */
jest.mock('~/cache/accountBan', () => jest.fn().mockResolvedValue(false));
jest.mock('~/models', () => ({
  findUser: jest.fn(),
  updateUser: jest.fn(async () => ({})),
  getUserById: jest.fn(),
  deleteAllUserSessions: jest.fn(async () => ({})),
}));

jest.mock('~/server/services/AuthService', () => ({
  setAuthTokens: jest.fn(async () => 'fresh-token'),
}));

const db = require('~/models');
const { comparePassword } = require('@librechat/api');
const { SIGN_IN_REFUSED_MESSAGE } = require('../accountState');
const { setAuthTokens } = require('~/server/services/AuthService');
const localStrategy = require('~/strategies/localStrategy');
const requireLocalAuth = require('~/server/middleware/requireLocalAuth');
const validateRegistration = require('~/server/middleware/validateRegistration');
const { changePasswordController } = require('../changePassword');

const res = () => {
  const r = {};
  r.status = jest.fn(() => r);
  r.json = jest.fn(() => r);
  r.send = jest.fn(() => r);
  return r;
};

const signIn = (user, password = 'right-password') =>
  new Promise((resolve, reject) => {
    db.findUser.mockResolvedValue(user);
    const req = { body: { email: 'a@example.com', password }, ip: '127.0.0.1' };
    mockLocalVerify(req, 'a@example.com', password, (err, found, info) =>
      err ? reject(err) : resolve({ found, info }),
    );
  });

describe('local sign-in and a disabled account (console #160)', () => {
  beforeAll(() => localStrategy());
  beforeEach(() => jest.clearAllMocks());

  const account = (extra = {}) => ({
    _id: 'u1',
    email: 'a@example.com',
    password: 'hash',
    emailVerified: true,
    createdAt: new Date(),
    ...extra,
  });

  it('a disabled account with the right password is refused with the plain message, as a 403', async () => {
    const { found, info } = await signIn(account({ disabledAt: new Date() }));
    expect(found).toBe(false);
    expect(info).toEqual({
      message: 'This account is disabled. Ask your Admin to enable it.',
      code: 'account_disabled',
      status: 403,
    });
  });

  it("a wrong password gets sign-in's one refusal (#357), so a disabled account is not revealed", async () => {
    comparePassword.mockResolvedValueOnce(false);
    const { info } = await signIn(account({ disabledAt: new Date() }), 'wrong-password-1');
    expect(info).toEqual({ message: SIGN_IN_REFUSED_MESSAGE });
    expect(SIGN_IN_REFUSED_MESSAGE).toBe('Incorrect email or password.');
  });

  it('an enabled account signs in', async () => {
    const { found } = await signIn(account({ disabledAt: null }));
    expect(found).toMatchObject({ _id: 'u1' });
  });

  it('requireLocalAuth answers a disabled account 403 with its code, and other failures 404 as before', () => {
    const disabledRes = res();
    mockLocalResult = [null, false, { message: 'off', code: 'account_disabled', status: 403 }];
    requireLocalAuth({}, disabledRes, jest.fn());
    expect(disabledRes.status).toHaveBeenCalledWith(403);
    expect(disabledRes.send).toHaveBeenCalledWith(
      expect.objectContaining({ code: 'account_disabled' }),
    );
    const missingRes = res();
    mockLocalResult = [null, false, { message: SIGN_IN_REFUSED_MESSAGE }];
    requireLocalAuth({}, missingRes, jest.fn());
    expect(missingRes.status).toHaveBeenCalledWith(404);
  });
});

describe('no self-sign-up (console #160)', () => {
  const env = { ...process.env };
  afterEach(() => {
    process.env = { ...env };
  });

  const register = (req = {}) => {
    const r = res();
    const next = jest.fn();
    validateRegistration(req, r, next);
    return { status: r.status.mock.calls[0]?.[0], next: next.mock.calls.length };
  };

  it('refuses in production even with ALLOW_REGISTRATION=true, and refuses an invite too', () => {
    process.env.NODE_ENV = 'production';
    process.env.ALLOW_REGISTRATION = 'true';
    expect(register()).toEqual({ status: 403, next: 0 });
    expect(register({ invite: { email: 'x@example.com' } })).toEqual({ status: 403, next: 0 });
  });

  it('refuses on the test server unless ALLOW_REGISTRATION is on', () => {
    process.env.NODE_ENV = 'CI';
    process.env.ALLOW_REGISTRATION = 'false';
    expect(register()).toEqual({ status: 403, next: 0 });
  });

  it('only the e2e test server (NODE_ENV=CI with ALLOW_REGISTRATION) still takes the register API', () => {
    process.env.NODE_ENV = 'CI';
    process.env.ALLOW_REGISTRATION = 'true';
    expect(register()).toEqual({ status: undefined, next: 1 });
  });
});

describe('changing your own password (console #160)', () => {
  let stored;
  beforeAll(async () => {
    stored = await bcrypt.hash('Temp-pass-1234', 4);
  });
  beforeEach(() => {
    jest.clearAllMocks();
    db.getUserById.mockResolvedValue({ _id: 'u1', email: 'a@example.com', password: stored });
  });

  const change = async (body) => {
    const r = res();
    await changePasswordController({ user: { id: 'u1' }, body }, r);
    return { status: r.status.mock.calls[0]?.[0], body: r.json.mock.calls[0]?.[0] };
  };

  it('with the right current password: saves the new one, clears the flag, ends other sessions, returns a fresh token', async () => {
    const result = await change({
      currentPassword: 'Temp-pass-1234',
      newPassword: 'Brand-new-5678',
    });
    expect(result).toEqual({
      status: 200,
      body: { token: 'fresh-token', mustChangePassword: false },
    });
    const [, update] = db.updateUser.mock.calls[0];
    expect(update.mustChangePassword).toBe(false);
    expect(await bcrypt.compare('Brand-new-5678', update.password)).toBe(true);
    expect(db.deleteAllUserSessions).toHaveBeenCalledWith({ userId: 'u1' });
    expect(db.deleteAllUserSessions.mock.invocationCallOrder[0]).toBeLessThan(
      setAuthTokens.mock.invocationCallOrder[0],
    );
  });

  it('refuses a wrong current password, a missing one, a short new one, and the same one again', async () => {
    expect((await change({ currentPassword: 'nope', newPassword: 'Brand-new-5678' })).status).toBe(
      403,
    );
    expect((await change({ newPassword: 'Brand-new-5678' })).status).toBe(400);
    expect((await change({ currentPassword: 'Temp-pass-1234', newPassword: 'short' })).status).toBe(
      400,
    );
    expect(
      (await change({ currentPassword: 'Temp-pass-1234', newPassword: 'Temp-pass-1234' })).status,
    ).toBe(400);
    expect(db.updateUser).not.toHaveBeenCalled();
    expect(db.deleteAllUserSessions).not.toHaveBeenCalled();
  });

  it('an account that signs in with an identity provider has no password to change', async () => {
    db.getUserById.mockResolvedValue({ _id: 'u1', email: 'a@example.com' });
    const result = await change({ currentPassword: 'x', newPassword: 'Brand-new-5678' });
    expect(result.status).toBe(400);
    expect(db.updateUser).not.toHaveBeenCalled();
  });
});
