import {
  AccountBannedError,
  checkStoredAccountBan,
  createRefreshUserLookup,
  getBanDeadline,
  isActiveBan,
} from './ban';

/** Upstream LibreChat 98631343fd10fa704e7cd49cf523068f2f184dfc's cases, with the Console's error. */
describe('createRefreshUserLookup (console #316)', () => {
  const user = { _id: 'owner', email: 'owner@example.com' };
  const store = (record: unknown) => ({ get: jest.fn().mockResolvedValue(record) });
  const lookup = (record: unknown, enabled = true) => {
    const bans = store(record);
    const getUserById = jest.fn().mockResolvedValue(user);
    const read = createRefreshUserLookup({
      getUserById,
      isBanned: (id) => checkStoredAccountBan(id, () => bans, enabled),
    });
    return { read, bans, getUserById };
  };

  it('reads a banned account as missing', async () => {
    const { read } = lookup({ expiresAt: Date.now() + 60_000 });
    await expect(read('owner', 'email')).resolves.toBeNull();
  });

  it('returns an account without a ban', async () => {
    const { read, getUserById } = lookup(undefined);
    await expect(read('owner', 'email')).resolves.toBe(user);
    expect(getUserById).toHaveBeenCalledWith('owner', 'email');
  });

  it('returns an account whose ban has expired', async () => {
    const { read } = lookup({ expiresAt: Date.now() - 1 });
    await expect(read('owner', 'email')).resolves.toBe(user);
  });

  it('reads no ban when bans are turned off', async () => {
    const { read, bans } = lookup({ expiresAt: Date.now() + 60_000 }, false);
    await expect(read('owner', 'email')).resolves.toBe(user);
    expect(bans.get).not.toHaveBeenCalled();
  });

  it('reads the user and the ban at the same time', async () => {
    const order: string[] = [];
    let release = (): void => undefined;
    const held = new Promise<void>((resolve) => (release = resolve));
    const read = createRefreshUserLookup({
      getUserById: async () => {
        order.push('user');
        await held;
        return user;
      },
      isBanned: async () => {
        order.push('ban');
        return false;
      },
    });

    const pending = read('owner', 'email');
    expect(order).toEqual(['user', 'ban']);
    release();
    await expect(pending).resolves.toBe(user);
  });
});

describe('ban records (console #316)', () => {
  it('a record with no readable expiry is a ban that does not end (fails closed)', () => {
    expect(getBanDeadline({})).toBe(Infinity);
    expect(getBanDeadline({ expiresAt: 'soon' })).toBe(Infinity);
    expect(getBanDeadline({ expiresAt: 0 })).toBe(Infinity);
    expect(isActiveBan({ expiresAt: 'soon' })).toBe(true);
  });

  it('no record is no ban', () => {
    expect(getBanDeadline(undefined)).toBeUndefined();
    expect(isActiveBan(undefined)).toBe(false);
  });

  it('reads the stored record by the string form of the id', async () => {
    const get = jest.fn().mockResolvedValue(undefined);
    await checkStoredAccountBan({ toString: () => 'abc' }, () => ({ get }), true);
    expect(get).toHaveBeenCalledWith('abc');
  });

  it('the error carries the code the API tests for, and is never a message for the account', () => {
    const error = new AccountBannedError();
    expect(error.code).toBe('account_banned_internal');
    expect(error.name).toBe('AccountBannedError');
  });
});
