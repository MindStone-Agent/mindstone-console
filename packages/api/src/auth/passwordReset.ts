import { isLocalAccount } from './password';

/** A stored reset token, in the typed shape or the untyped legacy one. */
export interface PasswordResetToken {
  token: string;
  email?: string | null;
  type?: string | null;
  /** When the link was issued. */
  createdAt?: Date | string | number | null;
}

/** The parts of an account a reset reads. */
export interface PasswordResetAccount {
  _id?: unknown;
  email: string;
  name?: string;
  username?: string;
  provider?: string | null;
  /** Set by every password write; a link issued before it is spent. */
  credentialsChangedAt?: Date | string | null;
}

/** What a reset writes: the new password and the time it changed. */
export interface PasswordResetUpdate {
  password: string;
  credentialsChangedAt: Date;
}

/** What the account must still be at the write. */
export interface PasswordResetExpectedState {
  email: string;
  credentialsChangedAt: Date | string | null;
}

export interface PasswordResetCommitDeps {
  findResetToken: (userId: string) => Promise<PasswordResetToken | null>;
  getUserById: (userId: string, select: string) => Promise<PasswordResetAccount | null>;
  compareToken: (candidate: string, storedHash: string) => boolean | Promise<boolean>;
  hashPassword: (password: string) => string | Promise<string>;
  /** Resolves to null when the account no longer matches `expectedState`. */
  updateUser: (
    userId: string,
    update: PasswordResetUpdate,
    expectedState: PasswordResetExpectedState,
  ) => Promise<PasswordResetAccount | null>;
  /**
   * A hash at a link's own cost that no submitted token matches. It is compared when no link is
   * found, so every submission does the same compare.
   */
  unmatchedTokenHash: string;
  now?: () => Date;
}

export interface PasswordResetInput {
  userId: string;
  token: string;
  password: string;
}

export type PasswordResetOutcome =
  | { ok: true; user: PasswordResetAccount; resetToken: PasswordResetToken }
  | { ok: false };

export const PASSWORD_RESET_ACCOUNT_FIELDS: string =
  'email _id name username provider credentialsChangedAt';

/**
 * A link is bound to the e-mail the account had when the link was issued. A link that stores no
 * e-mail can't be attributed to the account's current address, so it is never accepted.
 */
export function resetTokenBindsToAccount(
  resetToken: PasswordResetToken,
  user: PasswordResetAccount | null,
): boolean {
  if (!user || typeof user.email !== 'string') {
    return false;
  }
  if (typeof resetToken.email !== 'string' || resetToken.email === '') {
    return false;
  }
  return resetToken.email.toLowerCase() === user.email.toLowerCase();
}

/**
 * Whether the link was issued no later than the account's last credential change, which spent it.
 * A link that can't be dated is spent once the account has any credential change recorded.
 */
export function isResetTokenSpent(
  resetToken: PasswordResetToken,
  user: PasswordResetAccount | null,
): boolean {
  if (user?.credentialsChangedAt == null) {
    return false;
  }
  const changedMs = new Date(user.credentialsChangedAt).getTime();
  const issuedMs = resetToken.createdAt == null ? NaN : new Date(resetToken.createdAt).getTime();
  if (Number.isNaN(issuedMs)) {
    return !Number.isNaN(changedMs);
  }
  return !Number.isNaN(changedMs) && issuedMs <= changedMs;
}

/**
 * Validates a reset link against the account it names and commits the new password. The write
 * goes only to that account, and only while its e-mail and its last credential change are still
 * what was read, so a change committed in between (or a second redemption) makes it refuse.
 * Every refusal is the same `{ ok: false }`, and every submission does the same token compare,
 * whether or not a link was found.
 */
export async function commitPasswordReset(
  deps: PasswordResetCommitDeps,
  input: PasswordResetInput,
): Promise<PasswordResetOutcome> {
  const [resetToken, account] = await Promise.all([
    deps.findResetToken(input.userId),
    deps.getUserById(input.userId, PASSWORD_RESET_ACCOUNT_FIELDS),
  ]);

  const matched = await deps.compareToken(
    input.token,
    resetToken?.token ?? deps.unmatchedTokenHash,
  );
  if (!resetToken || !matched) {
    return { ok: false };
  }
  if (!account || !resetTokenBindsToAccount(resetToken, account)) {
    return { ok: false };
  }
  if (!isLocalAccount(account) || isResetTokenSpent(resetToken, account)) {
    return { ok: false };
  }

  const user = await deps.updateUser(
    input.userId,
    {
      password: await deps.hashPassword(input.password),
      credentialsChangedAt: deps.now?.() ?? new Date(),
    },
    { email: account.email, credentialsChangedAt: account.credentialsChangedAt ?? null },
  );
  if (!user) {
    return { ok: false };
  }
  return { ok: true, user, resetToken };
}
