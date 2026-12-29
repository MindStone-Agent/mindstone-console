/**
 * Account bans read where tokens are minted (console #316): a banned account gets no session and no
 * token from any refresh or sign-in path.
 *
 * `getBanDeadline`, `isActiveBan` and `checkStoredAccountBan` are ported from upstream LibreChat
 * 36d52bb4a6266ec273c2fb6dc7aeaa380ca16349 (upstream PR 20264). `createRefreshUserLookup` is ported
 * from upstream LibreChat 98631343fd10fa704e7cd49cf523068f2f184dfc (upstream PR 20601).
 * `runBanCheck` is ported from upstream LibreChat ddbec7227ec0cec7d882fac80c70868938b01ab1
 * (upstream PR 21018); its sign-in gate, `passSignInBanCheck`, is in `oauth/callback.ts`.
 */
import { Keyv } from 'keyv';
import { logger } from '@librechat/data-schemas';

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

/**
 * The kind of a failed ban store read or write and its status, if it has one, without its message
 * (console #364, #378): what the store said stays out of the log.
 */
export function describeBanStoreError(error: unknown): { error_type: string; status?: number } {
  if (error instanceof BanStoreError) {
    return {
      error_type: error.errorType,
      ...(error.status !== undefined ? { status: error.status } : {}),
    };
  }
  let errorType: string = typeof error;
  if (error instanceof Error) {
    errorType = error.name;
  } else if (error === null) {
    errorType = 'null';
  }
  const details = error != null && typeof error === 'object' ? error : {};
  const status =
    (details as { status?: unknown }).status ?? (details as { statusCode?: unknown }).statusCode;
  return { error_type: errorType, ...(typeof status === 'number' ? { status } : {}) };
}

/**
 * A ban store error as it leaves the ban store (console #378): the store's error kind and status,
 * and nothing else. Its message is fixed and it carries no stack frames, cause or store details, so
 * a handler that logs or answers with the error passes on only its kind.
 */
export class BanStoreError extends Error {
  readonly errorType: string;
  readonly status?: number;
  constructor({ error_type, status }: { error_type: string; status?: number }) {
    super('The ban store could not be read or written');
    this.name = 'BanStoreError';
    this.errorType = error_type;
    if (status !== undefined) {
      this.status = status;
    }
    this.stack = `${this.name}: ${this.message}`;
  }
}

/** The options a ban store is built from: its store, namespace and default ttl. */
export interface BanStoreOptions {
  store: unknown;
  namespace: string;
  ttl?: number;
}

/**
 * Builds a ban store (console #378): a Keyv whose reads raise an error when the store can't be
 * read, so every ban read fails closed. The error leaves the store as a `BanStoreError`. A write
 * that fails raises one too, for its caller to log. A delete, including the one Keyv's read makes
 * for an expired record, is a write that fails quietly: it is logged by kind and status, and the
 * read goes on.
 */
export function createBanStore({ store, namespace, ttl }: BanStoreOptions): Keyv {
  const banStore = new Keyv({
    store: store as ConstructorParameters<typeof Keyv>[0],
    namespace,
    ttl,
    throwOnErrors: true,
  } as ConstructorParameters<typeof Keyv>[0]);
  const sanitized =
    <Args extends unknown[], Result>(call: (...args: Args) => Promise<Result>) =>
    async (...args: Args): Promise<Result> => {
      try {
        return await call(...args);
      } catch (error) {
        throw new BanStoreError(describeBanStoreError(error));
      }
    };
  const get = banStore.get.bind(banStore) as (...args: unknown[]) => Promise<unknown>;
  const set = banStore.set.bind(banStore) as (...args: unknown[]) => Promise<unknown>;
  const remove = banStore.delete.bind(banStore) as (...args: unknown[]) => Promise<boolean>;
  banStore.get = sanitized(get) as Keyv['get'];
  banStore.set = sanitized(set) as Keyv['set'];
  banStore.delete = (async (...args: unknown[]) => {
    try {
      return await remove(...args);
    } catch (error) {
      logger.warn('[BAN] Failed to remove an expired ban:', describeBanStoreError(error));
      return false;
    }
  }) as Keyv['delete'];
  /** Keyv emits a failed write's own error; it leaves the ban store with its kind and status only. */
  const emit = banStore.emit.bind(banStore);
  banStore.emit = ((event: string, ...args: unknown[]) =>
    event === 'error'
      ? emit('error', new BanStoreError(describeBanStoreError(args[0])))
      : emit(event, ...args)) as Keyv['emit'];
  return banStore;
}

/**
 * Runs the ban middleware outside a middleware chain and throws the error it hands to `next`.
 * The middleware defaults `next` to a no-op, so a bare call would read a check that could not
 * complete as a user without a ban. Callers still read `req.banned` and `res.headersSent`.
 */
export async function runBanCheck<Req, Res>(
  check: (req: Req, res: Res, next: (error?: unknown) => void) => Promise<unknown>,
  req: Req,
  res: Res,
): Promise<void> {
  let failure: unknown;
  await check(req, res, (error) => {
    failure = error;
  });
  if (failure) {
    throw failure;
  }
}
