import type { Response } from 'express';
import {
  AccountBannedError,
  BanStoreError,
  checkStoredAccountBan,
  createBanStore,
  createRefreshUserLookup,
  describeBanStoreError,
  getBanDeadline,
  isActiveBan,
  runBanCheck,
} from './ban';
import { passSignInBanCheck } from '~/oauth/callback';

/** Upstream LibreChat ddbec7227ec0cec7d882fac80c70868938b01ab1's helpers (console #376). */
describe('runBanCheck and passSignInBanCheck (console #376)', () => {
  type Req = { banned?: boolean };
  const buildRes = () =>
    ({ headersSent: false, redirect: jest.fn() }) as unknown as Response & {
      redirect: jest.Mock;
    };
  const failing = async (_req: Req, _res: unknown, next: (error?: unknown) => void) =>
    next(new Error('store unavailable'));
  const passing = async (_req: Req, _res: unknown, next: (error?: unknown) => void) => next();

  it('runBanCheck throws the error the check hands to next', async () => {
    await expect(runBanCheck(failing, {}, buildRes())).rejects.toThrow('store unavailable');
    await expect(runBanCheck(passing, {}, buildRes())).resolves.toBeUndefined();
  });

  it('a check that cannot complete sends the sign-in to the login error page and stops it', async () => {
    const res = buildRes();
    await expect(passSignInBanCheck(failing, {}, res, 'http://client.example')).resolves.toBe(
      false,
    );
    expect(res.redirect).toHaveBeenCalledWith(
      'http://client.example/login?redirect=false&error=auth_failed',
    );
  });

  it('a passing check lets the sign-in go on; a banned request does not', async () => {
    const res = buildRes();
    await expect(passSignInBanCheck(passing, {}, res, 'http://client.example')).resolves.toBe(true);
    const banned = async (req: Req) => {
      req.banned = true;
    };
    await expect(passSignInBanCheck(banned, {}, res, 'http://client.example')).resolves.toBe(false);
    expect(res.redirect).not.toHaveBeenCalled();
  });

  it('a ban store raises an error with the store error kind only, and a failed delete answers false', async () => {
    const failing = Object.assign(new Error('connect ECONNREFUSED 127.0.0.1:27999'), {
      name: 'MongoNetworkError',
    });
    const store = {
      get: jest.fn().mockRejectedValue(failing),
      set: jest.fn().mockRejectedValue(failing),
      delete: jest.fn().mockRejectedValue(failing),
      clear: jest.fn(),
      on: jest.fn(),
    };
    const bans = createBanStore({ store, namespace: 'BANS' });
    const read = await bans.get('abc').catch((error: unknown) => error);
    expect(read).toBeInstanceOf(BanStoreError);
    expect(describeBanStoreError(read)).toEqual({ error_type: 'MongoNetworkError' });
    expect(String((read as Error).stack)).not.toContain('27999');
    expect((read as Error).message).not.toContain('27999');
    await expect(bans.set('abc', 1)).rejects.toBeInstanceOf(BanStoreError);
    await expect(bans.delete('abc')).resolves.toBe(false);
  });

  it('the error event of a ban store carries the store error kind only', async () => {
    const failing = Object.assign(new Error('connect ECONNREFUSED 127.0.0.1:27999'), {
      name: 'MongoNetworkError',
    });
    const store = {
      get: jest.fn().mockRejectedValue(failing),
      set: jest.fn().mockRejectedValue(failing),
      delete: jest.fn().mockRejectedValue(failing),
      clear: jest.fn(),
      on: jest.fn(),
    };
    const bans = createBanStore({ store, namespace: 'BANS' });
    const seen: unknown[] = [];
    bans.on('error', (error: unknown) => seen.push(error));
    await expect(bans.set('abc', 1)).rejects.toBeInstanceOf(BanStoreError);
    await expect(bans.delete('abc')).resolves.toBe(false);
    expect(seen.length).toBeGreaterThan(0);
    for (const error of seen) {
      expect(error).toBeInstanceOf(BanStoreError);
      expect(String((error as Error).stack)).not.toContain('27999');
      expect((error as Error).message).not.toContain('27999');
      expect(describeBanStoreError(error)).toEqual({ error_type: 'MongoNetworkError' });
    }
  });

  it('a store error is described by its kind and status only', () => {
    const error = Object.assign(new Error('what the store said'), { status: 503 });
    expect(describeBanStoreError(error)).toEqual({ error_type: 'Error', status: 503 });
    expect(describeBanStoreError(null)).toEqual({ error_type: 'null' });
  });
});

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
