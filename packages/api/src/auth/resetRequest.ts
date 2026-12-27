import { Types } from 'mongoose';
import { logger } from '@librechat/data-schemas';
import { getSafeErrorMetadata } from '../utils/errors';
import { isLocalAccount } from './password';

/** An account id as the models hand it over: an ObjectId or its string. */
type UserDocumentId = string | { toString(): string };

export const PASSWORD_RESET_REQUEST_MESSAGE: string =
  'If an account with that email exists, a password reset link has been sent to it.';

interface PasswordResetRecipient {
  _id: UserDocumentId;
  email: string;
  name?: string;
  username?: string;
  provider?: string | null;
}

interface ResetTokenQuery {
  userId: UserDocumentId;
  type: 'password_reset' | null;
  token?: string;
  email?: null;
  identifier?: null;
}

export interface PasswordResetRequestDeps {
  deleteTokens: (query: ResetTokenQuery) => Promise<{ deletedCount?: number }>;
  createToken: (data: {
    userId: UserDocumentId;
    email: string;
    type: 'password_reset';
    token: string;
    createdAt: number;
    expiresIn: number;
  }) => Promise<object>;
  createTokenHash: () => [string, string] | Promise<[string, string]>;
  sendEmail: (data: {
    email: string;
    subject: string;
    payload: { appName: string; name: string; link: string; year: number };
    template: string;
  }) => Promise<object | void>;
  /**
   * Receives the work each request does after its answer (the lookup, the deletes, the store and
   * the send). It never rejects; tests wait on it to settle.
   */
  trackDelivery?: (delivery: Promise<void>) => void;
}

export interface PasswordResetRequestInput {
  /**
   * Finds the account the request names, or null. It runs only after the answer, so the answer
   * never waits on whether the account exists.
   */
  findAccount: () => Promise<PasswordResetRecipient | null>;
  emailEnabled: boolean;
  clientUrl: string;
  appName: string;
}

/** Resolves on the next turn of the event loop: after the caller has written the answer. */
const afterAnswer = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));

/**
 * A reset link is only ever sent by e-mail: the answer is the same generic message for every
 * account, with or without e-mail, and never carries the link or its token, even when delivery
 * fails. The token is bound to the account's e-mail when it is issued. An account that signs in
 * elsewhere is sent no link: a password set here would not be used.
 *
 * With e-mail on, the answer depends only on the request's own input: before it, every request
 * mints a token and hashes it at a link's cost, and nothing else. Everything that depends on the
 * account starts after the answer: the lookup, the two token deletes (on an id no account has
 * when there is no recipient), the store and the send.
 */
export async function issuePasswordReset(
  deps: PasswordResetRequestDeps,
  { findAccount, emailEnabled, clientUrl, appName }: PasswordResetRequestInput,
): Promise<{ message: string }> {
  if (!emailEnabled) {
    return { message: PASSWORD_RESET_REQUEST_MESSAGE };
  }

  const [resetToken, hash] = await deps.createTokenHash();
  const stored = storeResetLink(deps, findAccount, hash);
  const delivery = sendStoredLink(deps, stored, {
    resetToken,
    hash,
    clientUrl,
    appName,
  });
  deps.trackDelivery?.(delivery);
  return { message: PASSWORD_RESET_REQUEST_MESSAGE };
}

/**
 * After the answer: finds the account, replaces its reset links with the new one, and resolves to
 * the account the link goes to, or null. A request with no recipient runs the same deletes on an
 * id no account has, so they remove nothing. A failed lookup, delete or store is logged without
 * its content and issues no link. It never rejects.
 */
async function storeResetLink(
  deps: PasswordResetRequestDeps,
  findAccount: PasswordResetRequestInput['findAccount'],
  hash: string,
): Promise<PasswordResetRecipient | null> {
  await afterAnswer();
  try {
    const user = await findAccount();
    const recipient = user && isLocalAccount(user) ? user : null;
    const userId = recipient ? recipient._id : new Types.ObjectId();
    await Promise.all([
      deps.deleteTokens({ userId, type: 'password_reset' }),
      deps.deleteTokens({ userId, email: null, identifier: null, type: null }),
    ]);
    if (!recipient) {
      return null;
    }
    await deps.createToken({
      userId: recipient._id,
      email: recipient.email.toLowerCase(),
      type: 'password_reset',
      token: hash,
      createdAt: Date.now(),
      expiresIn: 900,
    });
    return recipient;
  } catch (error) {
    logger.error('[requestPasswordReset] Reset link not issued', getSafeErrorMetadata(error));
    return null;
  }
}

/** Sends the stored link, when there is one. It never rejects. */
async function sendStoredLink(
  deps: PasswordResetRequestDeps,
  stored: Promise<PasswordResetRecipient | null>,
  {
    resetToken,
    hash,
    clientUrl,
    appName,
  }: { resetToken: string; hash: string; clientUrl: string; appName: string },
): Promise<void> {
  const recipient = await stored;
  if (!recipient) {
    return;
  }
  await deliverResetLink(deps, recipient, {
    link: `${clientUrl}/reset-password?token=${resetToken}&userId=${recipient._id}`,
    hash,
    appName,
  });
}

/**
 * Sends the link, after the answer. A failed send is logged without its content and deletes the
 * token it carried. It never rejects.
 */
async function deliverResetLink(
  deps: PasswordResetRequestDeps,
  user: PasswordResetRecipient,
  { link, hash, appName }: { link: string; hash: string; appName: string },
): Promise<void> {
  try {
    await deps.sendEmail({
      email: user.email,
      subject: 'Password Reset Request',
      payload: {
        appName,
        name: user.name || user.username || user.email,
        link,
        year: new Date().getFullYear(),
      },
      template: 'requestPasswordReset.handlebars',
    });
  } catch (error) {
    logger.error('[requestPasswordReset] Email delivery failed', getSafeErrorMetadata(error));
    try {
      // Do not revoke a concurrent request's token when this delivery fails.
      await deps.deleteTokens({ userId: user._id, type: 'password_reset', token: hash });
    } catch (cleanupError) {
      logger.error(
        '[requestPasswordReset] Undelivered token cleanup failed',
        getSafeErrorMetadata(cleanupError),
      );
    }
    return;
  }

  logger.info(`[requestPasswordReset] Link emailed. [User ID: ${user._id}]`);
}
