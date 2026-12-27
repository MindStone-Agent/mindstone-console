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
  /** Receives each e-mail sent after the answer. It never rejects; tests wait on it to settle. */
  trackDelivery?: (delivery: Promise<void>) => void;
}

export interface PasswordResetRequestInput {
  user: PasswordResetRecipient | null;
  emailEnabled: boolean;
  clientUrl: string;
  appName: string;
}

/**
 * A reset link is only ever sent by e-mail: the answer is the same generic message for every
 * account, with or without e-mail, and never carries the link or its token, even when delivery
 * fails. The token is bound to the account's e-mail when it is issued. An account that signs in
 * elsewhere is sent no link: a password set here would not be used.
 *
 * With e-mail on, every request does the same work whether or not a link is issued: the two token
 * deletes and a token minted and hashed. Only an account that gets a link stores its token, and
 * the e-mail is sent after the answer, so the answer takes the same time for every account.
 */
export async function issuePasswordReset(
  deps: PasswordResetRequestDeps,
  { user, emailEnabled, clientUrl, appName }: PasswordResetRequestInput,
): Promise<{ message: string }> {
  if (!emailEnabled) {
    return { message: PASSWORD_RESET_REQUEST_MESSAGE };
  }

  const recipient = user && isLocalAccount(user) ? user : null;
  /** With no recipient the deletes name an id no account has, so they remove nothing. */
  const userId = recipient ? recipient._id : new Types.ObjectId();
  await Promise.all([
    deps.deleteTokens({ userId, type: 'password_reset' }),
    deps.deleteTokens({ userId, email: null, identifier: null, type: null }),
  ]);

  const [resetToken, hash] = await deps.createTokenHash();
  if (!recipient) {
    return { message: PASSWORD_RESET_REQUEST_MESSAGE };
  }

  await deps.createToken({
    userId: recipient._id,
    email: recipient.email.toLowerCase(),
    type: 'password_reset',
    token: hash,
    createdAt: Date.now(),
    expiresIn: 900,
  });

  const delivery = deliverResetLink(deps, recipient, {
    link: `${clientUrl}/reset-password?token=${resetToken}&userId=${recipient._id}`,
    hash,
    appName,
  });
  deps.trackDelivery?.(delivery);
  return { message: PASSWORD_RESET_REQUEST_MESSAGE };
}

/**
 * Sends the link. The send starts before the answer and is not awaited. A failed send is logged
 * without its content and deletes the token it carried. It never rejects.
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
