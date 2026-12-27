/**
 * Account bans read where tokens are minted (console #316): a banned account gets no session and no
 * token from any refresh or sign-in path.
 *
 * `getBanDeadline`, `isActiveBan` and `checkStoredAccountBan` are ported from upstream LibreChat
 * 36d52bb4a6266ec273c2fb6dc7aeaa380ca16349 (upstream PR 20264). `createRefreshUserLookup` is ported
 * from upstream LibreChat 98631343fd10fa704e7cd49cf523068f2f184dfc (upstream PR 20601).
 */

/**
 * Thrown where a session or token would be minted for a banned account (console #316). Its caller
 * answers as it answers an account it can't find, so the refusal reads as missing. Never sent.
 */
export class AccountBannedError extends Error {
  readonly code = 'account_banned_internal';
  constructor() {
    super('Account is banned');
    this.name = 'AccountBannedError';
  }
}

/** An account id as stored: a string or anything with a string form (an ObjectId). */
export type BanAccountId = string | { toString(): string };

/** Missing records have no ban. Malformed stored expirations fail closed. */
export function getBanDeadline(record: unknown): number | undefined {
  if (record == null) return undefined;
  const value = typeof record === 'object' && 'expiresAt' in record ? record.expiresAt : undefined;
  const expiresAt = typeof value === 'number' || typeof value === 'string' ? Number(value) : NaN;
  return Number.isFinite(expiresAt) && expiresAt > 0 ? expiresAt : Infinity;
}

export function isActiveBan(record: unknown, now: number = Date.now()): boolean {
  return (getBanDeadline(record) ?? 0) > now;
}

export interface BanLookup {
  get: (id: string) => Promise<unknown>;
}

export async function checkStoredAccountBan(
  id: BanAccountId,
  getStore: () => BanLookup,
  enabled: boolean,
): Promise<boolean> {
  return enabled && isActiveBan(await getStore().get(id.toString()));
}

/**
 * Reads the user that a token refresh would sign in, and that user's account ban at the same
 * time. A banned account reads as missing, which every refresh path already refuses. The ban read
 * runs in parallel with the user read, so a refresh waits for no extra round trip.
 */
export function createRefreshUserLookup<User>(deps: {
  getUserById: (id: string, projection: string) => Promise<User | null>;
  isBanned: (id: string) => Promise<boolean>;
}): (id: string, projection: string) => Promise<User | null> {
  return async (id, projection) => {
    const [user, banned] = await Promise.all([deps.getUserById(id, projection), deps.isBanned(id)]);
    return banned ? null : user;
  };
}
