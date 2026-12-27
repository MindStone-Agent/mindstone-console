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
 */
export async function issuePasswordReset(
  deps: PasswordResetRequestDeps,
  { user, emailEnabled, clientUrl, appName }: PasswordResetRequestInput,
): Promise<{ message: string }> {
  if (!emailEnabled || !user || !isLocalAccount(user)) {
    return { message: PASSWORD_RESET_REQUEST_MESSAGE };
  }

  await Promise.all([
    deps.deleteTokens({ userId: user._id, type: 'password_reset' }),
    deps.deleteTokens({ userId: user._id, email: null, identifier: null, type: null }),
  ]);

  const [resetToken, hash] = await deps.createTokenHash();
  await deps.createToken({
    userId: user._id,
    email: user.email.toLowerCase(),
    type: 'password_reset',
    token: hash,
    createdAt: Date.now(),
    expiresIn: 900,
  });

  try {
    await deps.sendEmail({
      email: user.email,
      subject: 'Password Reset Request',
      payload: {
        appName,
        name: user.name || user.username || user.email,
        link: `${clientUrl}/reset-password?token=${resetToken}&userId=${user._id}`,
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
    return { message: PASSWORD_RESET_REQUEST_MESSAGE };
  }

  logger.info(`[requestPasswordReset] Link emailed. [User ID: ${user._id}]`);
  return { message: PASSWORD_RESET_REQUEST_MESSAGE };
}
