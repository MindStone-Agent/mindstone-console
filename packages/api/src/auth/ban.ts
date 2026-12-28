/**
 * Account bans read where tokens are minted (console #316): a banned account gets no session and no
 * token from any refresh or sign-in path.
 *
 * `getBanDeadline`, `isActiveBan` and `checkStoredAccountBan` are ported from upstream LibreChat
 * 36d52bb4a6266ec273c2fb6dc7aeaa380ca16349 (upstream PR 20264). `createRefreshUserLookup` is ported
 * from upstream LibreChat 98631343fd10fa704e7cd49cf523068f2f184dfc (upstream PR 20601).
 * `runBanCheck` and `passSignInBanCheck` are ported from upstream LibreChat
 * ddbec7227ec0cec7d882fac80c70868938b01ab1 (upstream PR 21018).
 */
import { logger } from '@librechat/data-schemas';
import { ErrorTypes } from 'librechat-data-provider';
import type { Response } from 'express';
import { redirectToAuthFailure } from '~/oauth/callback';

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

/**
 * Ban gate for a sign-in callback (console #376). Returns whether the sign-in may continue: `check`
 * has already answered a banned user, and a check that cannot complete goes to the login error
 * page. The failure is logged by its kind and status only.
 */
export async function passSignInBanCheck<Req extends { banned?: boolean }, Res extends Response>(
  check: (req: Req, res: Res, next: (error?: unknown) => void) => Promise<unknown>,
  req: Req,
  res: Res,
  clientDomain?: string,
): Promise<boolean> {
  try {
    await runBanCheck(check, req, res);
  } catch (error) {
    logger.error('[passSignInBanCheck] Ban check failed to complete', describeBanStoreError(error));
    if (!res.headersSent) {
      redirectToAuthFailure(res, { clientDomain, authFailedError: ErrorTypes.AUTH_FAILED });
    }
    return false;
  }
  return !req.banned;
}
