const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const { webcrypto } = require('node:crypto');
const {
  logger,
  hashToken,
  getTenantId,
  DEFAULT_SESSION_EXPIRY,
  DEFAULT_REFRESH_TOKEN_EXPIRY,
} = require('@librechat/data-schemas');
const { ErrorTypes, SystemRoles, errorsToString } = require('librechat-data-provider');
const {
  math,
  isEnabled,
  storeOpenIdSession,
  checkEmailConfig,
  setCloudFrontCookies,
  getCloudFrontConfig,
  parseCloudFrontCookieScope,
  CLOUDFRONT_SCOPE_COOKIE,
  isEmailDomainAllowed,
  shouldUseSecureCookie,
  setRefreshTokenCookie,
  setOpenIDMarkerCookies,
  clearCloudFrontCookies,
  normalizeExpiresIn,
  createOpenIDSessionIdentity,
  resolveAppConfigForUser,
  issuePasswordReset,
  commitPasswordReset,
  getSafeErrorMetadata,
} = require('@librechat/api');
const {
  findUser,
  findToken,
  createUser,
  updateUser,
  countUsers,
  getUserById,
  findSession,
  createToken,
  deleteTokens,
  deleteSession,
  createSession,
  upsertSession,
  generateToken,
  deleteUserById,
  rotateRefreshToken,
  deleteAllUserSessions,
  generateRefreshToken,
  findSessionByRotatedRefreshToken,
} = require('~/models');
const { registerSchema } = require('~/strategies/validators');
const {
  isDisabled,
  AccountDisabledError,
  AccountBannedError,
  isAccountBannedError,
} = require('~/server/services/MindStone/accountState');
const { PASSWORD_HASH_ROUNDS } = require('~/server/services/MindStone/passwordHash');
const accountIsBanned = require('~/cache/accountBan');
const { getAppConfig } = require('~/server/services/Config');
const { sendEmail } = require('~/server/utils');

const domains = {
  client: process.env.DOMAIN_CLIENT,
  server: process.env.DOMAIN_SERVER,
};

const AuthTokenTypes = Object.freeze({
  EMAIL_VERIFICATION: 'email_verification',
  PASSWORD_RESET: 'password_reset',
});

const latestAuthTokenOptions = Object.freeze({ sort: { createdAt: -1 } });
const genericVerificationMessage = 'Please check your email to verify your email address.';
const invalidEmailVerificationMessage = 'Invalid or expired email verification token';
const OPENID_SESSION_ID_TOKEN_EXPIRY_BUFFER_SECONDS = 30;

/**
 * The account's latest reset link: a typed one, else an untyped legacy one. Both reads run for
 * every submission, so a missing link costs the same reads as a found one. A reset link is
 * accepted only before it expires.
 */
const findPasswordResetToken = async (userId) => {
  const [typedToken, legacyToken] = await Promise.all([
    findToken({ userId, type: AuthTokenTypes.PASSWORD_RESET }, latestAuthTokenOptions),
    findToken({ userId, email: null, identifier: null, type: null }, latestAuthTokenOptions),
  ]);
  const resetToken = typedToken ?? legacyToken;
  if (!resetToken || !(new Date(resetToken.expiresAt).getTime() > Date.now())) {
    return null;
  }
  return resetToken;
};

/**
 * Reset work started after its answer and not yet settled: a request's lookup, store and e-mail,
 * and the notice after a reset. Each one settles without rejecting.
 */
const pendingResetEmails = new Set();

/** @param {Promise<void>} delivery */
const trackResetEmail = (delivery) => {
  pendingResetEmails.add(delivery);
  const done = () => pendingResetEmails.delete(delivery);
  delivery.then(done, done);
};

/**
 * Resolves once all the reset work started after an answer so far has settled. The answers never
 * wait for it; tests use this to see what that work left behind.
 * @returns {Promise<void>}
 */
const settlePasswordResetDeliveries = async () => {
  while (pendingResetEmails.size > 0) {
    await Promise.allSettled([...pendingResetEmails]);
  }
};

/**
 * The account's latest verification link: a typed one, else an untyped legacy one. A verification
 * link is accepted only before it expires, and an expired latest link is not passed over for an
 * older one.
 */
const findEmailVerificationToken = async (user) => {
  let verificationToken = await findToken(
    {
      userId: user._id,
      email: user.email,
      type: AuthTokenTypes.EMAIL_VERIFICATION,
    },
    latestAuthTokenOptions,
  );

  if (!verificationToken) {
    verificationToken = await findToken(
      {
        userId: user._id,
        email: user.email,
        identifier: null,
        type: null,
      },
      latestAuthTokenOptions,
    );
  }

  if (!verificationToken) {
    return null;
  }
  if (!(new Date(verificationToken.expiresAt).getTime() > Date.now())) {
    logger.warn('[verifyEmail] [Email verification link expired]');
    return null;
  }
  return verificationToken;
};

const deleteEmailVerificationTokens = (user) =>
  Promise.all([
    deleteTokens({
      userId: user._id,
      email: user.email,
      type: AuthTokenTypes.EMAIL_VERIFICATION,
    }),
    deleteTokens({
      userId: user._id,
      email: user.email,
      identifier: null,
      type: null,
    }),
  ]);

const getEmailVerificationTokenDeleteQuery = (emailVerificationToken) => {
  if (!emailVerificationToken.identifier && !emailVerificationToken.type) {
    return {
      token: emailVerificationToken.token,
      userId: emailVerificationToken.userId,
      email: emailVerificationToken.email,
      identifier: null,
      type: null,
    };
  }

  return {
    token: emailVerificationToken.token,
    type: AuthTokenTypes.EMAIL_VERIFICATION,
  };
};

const getPasswordResetTokenDeleteQuery = (passwordResetToken) => {
  if (!passwordResetToken.email && !passwordResetToken.type) {
    return {
      token: passwordResetToken.token,
      email: null,
      identifier: null,
      type: null,
    };
  }

  return {
    token: passwordResetToken.token,
    type: AuthTokenTypes.PASSWORD_RESET,
  };
};

const isExpiredOpenIDIdToken = (idToken) => {
  if (!idToken) {
    return false;
  }

  const decoded = jwt.decode(idToken);
  if (!decoded || typeof decoded !== 'object' || typeof decoded.exp !== 'number') {
    return false;
  }

  return (
    decoded.exp <= Math.floor(Date.now() / 1000) + OPENID_SESSION_ID_TOKEN_EXPIRY_BUFFER_SECONDS
  );
};

const getUnexpiredOpenIDSessionIdToken = (idToken) => {
  if (!idToken) {
    return;
  }

  const decoded = jwt.decode(idToken);
  const now = Math.floor(Date.now() / 1000);
  if (
    decoded &&
    typeof decoded === 'object' &&
    decoded.exp > now + OPENID_SESSION_ID_TOKEN_EXPIRY_BUFFER_SECONDS
  ) {
    return idToken;
  }
};

const getOpenIDAppAuthToken = (tokenset, sessionIdToken) =>
  (isExpiredOpenIDIdToken(tokenset?.id_token) ? undefined : tokenset?.id_token) ||
  getUnexpiredOpenIDSessionIdToken(sessionIdToken) ||
  tokenset?.access_token;

const clearOpenIDAuthTokens = (req, res, userId, tenantId) => {
  if (req.session?.openidTokens) {
    delete req.session.openidTokens;
  }
  for (const name of [
    'refreshToken',
    'openid_access_token',
    'openid_id_token',
    'openid_user_id',
    'token_provider',
  ]) {
    res.clearCookie?.(name);
  }
  clearCloudFrontCookies(res, { userId, tenantId });
};

/**
 * Logout user
 *
 * @param {ServerRequest} req
 * @param {string} refreshToken
 * @returns
 */
const logoutUser = async (req, refreshToken) => {
  try {
    const userId = req.user._id;
    /** A tab that has not yet seen a rotation logs out with the token it replaced; that ends the
     * same session (#149). */
    const session =
      (await findSession({ userId: userId, refreshToken })) ??
      (await findSessionByRotatedRefreshToken({ userId: userId?.toString(), refreshToken }));

    if (session) {
      try {
        await deleteSession({ sessionId: session._id });
      } catch (deleteErr) {
        logger.error('[logoutUser] Failed to delete session.', deleteErr);
        return { status: 500, message: 'Failed to delete session.' };
      }
    }

    try {
      req.session.destroy();
    } catch (destroyErr) {
      logger.debug('[logoutUser] Failed to destroy session.', destroyErr);
    }

    return { status: 200, message: 'Logout successful' };
  } catch (err) {
    return { status: 500, message: err.message };
  }
};

/**
 * Creates Token and corresponding Hash for verification
 * @returns {[string, string]}
 */
const createTokenHash = () => {
  const token = Buffer.from(webcrypto.getRandomValues(new Uint8Array(32))).toString('hex');
  const hash = bcrypt.hashSync(token, 10);
  return [token, hash];
};

/**
 * A hash at a reset link's own cost that no submitted token matches (its secret is never kept). A
 * submission with no link is checked against it, so it does the same compare as one with a link.
 */
const UNMATCHED_RESET_TOKEN_HASH = bcrypt.hashSync(
  Buffer.from(webcrypto.getRandomValues(new Uint8Array(32))).toString('hex'),
  10,
);

/**
 * Send Verification Email
 * @param {Partial<IUser>} user
 * @returns {Promise<void>}
 */
const sendVerificationEmail = async (user) => {
  const [verifyToken, hash] = createTokenHash();
  const email = user.email.toLowerCase();

  const verificationLink = `${
    domains.client
  }/verify?token=${verifyToken}&email=${encodeURIComponent(email)}`;
  await sendEmail({
    email,
    subject: 'Verify your email',
    payload: {
      appName: process.env.APP_TITLE || 'LibreChat',
      name: user.name || user.username || email,
      verificationLink: verificationLink,
      year: new Date().getFullYear(),
    },
    template: 'verifyEmail.handlebars',
  });

  await createToken({
    userId: user._id,
    email,
    type: AuthTokenTypes.EMAIL_VERIFICATION,
    token: hash,
    createdAt: Date.now(),
    expiresIn: 900,
  });

  logger.info(`[sendVerificationEmail] Verification link issued. [Email: ${email}]`);
};

/**
 * Verify Email
 * @param {ServerRequest} req
 */
const verifyEmail = async (req) => {
  const { email, token } = req.body;

  if (typeof email !== 'string' || typeof token !== 'string' || !email || !token) {
    logger.warn('[verifyEmail] [Invalid email verification request]');
    return new Error(invalidEmailVerificationMessage);
  }

  let decodedEmail;
  try {
    decodedEmail = decodeURIComponent(email);
  } catch {
    logger.warn(`[verifyEmail] [Invalid email encoding] [Email: ${email}]`);
    return new Error(invalidEmailVerificationMessage);
  }

  const user = await findUser({ email: decodedEmail }, 'email _id emailVerified');

  if (!user) {
    logger.warn(`[verifyEmail] [User not found] [Email: ${decodedEmail}]`);
    return new Error(invalidEmailVerificationMessage);
  }

  const emailVerificationData = await findEmailVerificationToken(user);

  if (!emailVerificationData) {
    logger.warn(`[verifyEmail] [No email verification data found] [Email: ${decodedEmail}]`);
    return new Error(invalidEmailVerificationMessage);
  }

  if (!emailVerificationData.token) {
    logger.warn(
      `[verifyEmail] [Email verification token data is invalid] [Email: ${decodedEmail}]`,
    );
    return new Error(invalidEmailVerificationMessage);
  }

  const tokenUserId = emailVerificationData.userId?.toString();
  const userId = user._id?.toString();
  if (!tokenUserId || tokenUserId !== userId) {
    logger.warn(`[verifyEmail] [Email verification token user mismatch] [Email: ${decodedEmail}]`);
    return new Error(invalidEmailVerificationMessage);
  }

  const isValid = bcrypt.compareSync(token, emailVerificationData.token);

  if (!isValid) {
    logger.warn(
      `[verifyEmail] [Invalid or expired email verification token] [Email: ${decodedEmail}]`,
    );
    return new Error(invalidEmailVerificationMessage);
  }

  if (user.emailVerified) {
    await deleteTokens(getEmailVerificationTokenDeleteQuery(emailVerificationData));
    logger.info(`[verifyEmail] Email already verified [Email: ${decodedEmail}]`);
    return { message: 'Email verification was successful', status: 'success' };
  }

  const updatedUser = await updateUser(emailVerificationData.userId, { emailVerified: true });

  if (!updatedUser) {
    logger.warn(`[verifyEmail] [User update failed] [Email: ${decodedEmail}]`);
    return new Error(invalidEmailVerificationMessage);
  }

  await deleteTokens(getEmailVerificationTokenDeleteQuery(emailVerificationData));
  logger.info(`[verifyEmail] Email verification successful [Email: ${decodedEmail}]`);
  return { message: 'Email verification was successful', status: 'success' };
};

/**
 * Register a new user.
 * @param {IUser} user <email, password, name, username>
 * @param {Partial<IUser>} [additionalData={}] Trusted server-provided fields, such as CLI overrides.
 * @returns {Promise<{status: number, message: string, user?: IUser}>}
 */
const registerUser = async (user, additionalData = {}) => {
  const result = registerSchema.safeParse(user);
  if (!result.success) {
    const errorMessage = errorsToString(result.error.errors);
    logger.info(
      'Route: register - Validation Error',
      // Never the password or its confirmation (console #160).
      {
        name: 'Request params:',
        value: { email: user?.email, name: user?.name, username: user?.username },
      },
      { name: 'Validation error:', value: errorMessage },
    );

    return { status: 404, message: errorMessage };
  }

  const { email, password, name, username } = result.data;
  const { provider, ...trustedAdditionalData } = additionalData ?? {};

  let newUserId;
  try {
    const tenantId = getTenantId();
    const appConfig = await getAppConfig(tenantId ? { tenantId } : {});
    if (!isEmailDomainAllowed(email, appConfig?.registration?.allowedDomains)) {
      const errorMessage =
        'The email address provided cannot be used. Please use a different email address.';
      logger.error(`[registerUser] [Registration not allowed] [Email: ${user.email}]`);
      return { status: 403, message: errorMessage };
    }

    const existingUser = await findUser({ email }, 'email _id');

    if (existingUser) {
      // Never the request itself: it carries the password and its confirmation (console #160).
      logger.info(
        'Register User - Email in use',
        { name: 'Request params:', value: { email, name, username } },
        { name: 'Existing user:', value: existingUser },
      );

      // Sleep for 1 second
      await new Promise((resolve) => setTimeout(resolve, 1000));
      return { status: 200, message: genericVerificationMessage };
    }

    // Only the first user in the unscoped, single-tenant deployment bootstraps ADMIN.
    // Tenant administrators must be provisioned through a trusted administrative flow.
    const isFirstRegisteredUser = !tenantId && (await countUsers()) === 0;

    const salt = bcrypt.genSaltSync(PASSWORD_HASH_ROUNDS);
    const newUserData = {
      provider: provider ?? 'local',
      email,
      username,
      name,
      avatar: null,
      role: isFirstRegisteredUser ? SystemRoles.ADMIN : SystemRoles.USER,
      password: bcrypt.hashSync(password, salt),
      ...trustedAdditionalData,
    };

    const emailEnabled = checkEmailConfig();
    const disableTTL = isEnabled(process.env.ALLOW_UNVERIFIED_EMAIL_LOGIN);

    const newUser = await createUser(newUserData, appConfig.balance, disableTTL, true);
    newUserId = newUser._id;
    if (emailEnabled && !newUser.emailVerified) {
      await sendVerificationEmail({
        _id: newUserId,
        email,
        name,
      });
    } else {
      await updateUser(newUserId, { emailVerified: true });
    }

    /** `userCreated` separates this from the identical 200 returned when the email is
     * already in use, so a caller can act on an account having actually been created
     * without the response body revealing which of the two happened. */
    return { status: 200, message: genericVerificationMessage, userCreated: true };
  } catch (err) {
    logger.error('[registerUser] Error in registering user:', err);
    if (newUserId) {
      const result = await deleteUserById(newUserId);
      logger.warn(
        `[registerUser] [Email: ${email}] [Temporary User deleted: ${JSON.stringify(result)}]`,
      );
    }
    return { status: 500, message: 'Something went wrong' };
  }
};

/**
 * The account a reset link goes to, or null. It runs only after the answer (see
 * `issuePasswordReset`). A tenant's own config is read for a tenant account, and its domain rule
 * blocks the link, not the work: a blocked account resolves to null, the same as no account.
 *
 * @param {string | null} address
 * @param {object} baseConfig
 * @param {string} ip
 */
const findResetRecipient = async (address, baseConfig, ip) => {
  if (address === null) {
    return null;
  }
  const user = await findUser({ email: address }, 'email _id role tenantId provider');
  let appConfig = baseConfig;
  if (user?.tenantId) {
    try {
      appConfig = await resolveAppConfigForUser(getAppConfig, user);
    } catch (err) {
      logger.error('[requestPasswordReset] Failed to resolve tenant config, using base:', err);
    }
  }
  if (!isEmailDomainAllowed(address, appConfig?.registration?.allowedDomains)) {
    logger.warn(
      `[requestPasswordReset] Tenant config blocked domain [Email: ${address}] [IP: ${ip}]`,
    );
    return null;
  }
  return user;
};

/**
 * Request password reset.
 *
 * The answer depends only on the request's own input. The memory-cached base config's domain
 * check (zero DB queries) answers HTTP 400 for a globally denied domain; this reveals that the
 * domain is blocked, but not whether an account exists. Every other request gets the generic
 * message after the same work, and everything that depends on the account (the lookup, the
 * tenant's config and domain rule, the token deletes, the store and the e-mail) runs after it.
 *
 * @param {ServerRequest} req
 */
const requestPasswordReset = async (req) => {
  const { email } = req.body;
  /**
   * An e-mail in a request is one string; an array or an object would name other accounts. Any
   * other value names no account: it gets the unknown-address answer, after the same work.
   */
  const address = typeof email === 'string' ? email : null;

  const baseConfig = await getAppConfig({ baseOnly: true });
  if (
    address !== null &&
    !isEmailDomainAllowed(address, baseConfig?.registration?.allowedDomains)
  ) {
    logger.warn(
      `[requestPasswordReset] Blocked - email domain not allowed [Email: ${address}] [IP: ${req.ip}]`,
    );
    const error = new Error(ErrorTypes.AUTH_FAILED);
    error.code = ErrorTypes.AUTH_FAILED;
    error.message = 'Email domain not allowed';
    return error;
  }

  return issuePasswordReset(
    { deleteTokens, createToken, createTokenHash, sendEmail, trackDelivery: trackResetEmail },
    {
      findAccount: () => findResetRecipient(address, baseConfig, req.ip),
      emailEnabled: checkEmailConfig(),
      clientUrl: domains.client,
      appName: process.env.APP_TITLE || 'LibreChat',
    },
  );
};

/**
 * Tells the account its password was reset. The send starts before the answer and is not awaited;
 * a failed send is logged without its content. It never rejects.
 */
const sendPasswordChangedNotice = async (user) => {
  try {
    await sendEmail({
      email: user.email,
      subject: 'Password Reset Successfully',
      payload: {
        appName: process.env.APP_TITLE || 'LibreChat',
        name: user.name || user.username || user.email,
        year: new Date().getFullYear(),
      },
      template: 'passwordReset.handlebars',
    });
  } catch (error) {
    logger.error('[resetPassword] Password changed notice failed', getSafeErrorMetadata(error));
  }
};

/** A user id in a request is one 24-hex string; an array or an object would match other accounts. */
const OBJECT_ID_STRING = /^[a-f\d]{24}$/i;

/**
 * Reset Password. The link must belong to the account it names: its token stores the e-mail the
 * account had when it was issued, the account signs in with a password stored here, and nothing
 * has changed the account's e-mail or password since. The write is conditioned on what was read,
 * so a change committed in between makes it refuse. Every refusal gets the same answer.
 *
 * @param {string} userId
 * @param {string} token
 * @param {string} password
 * @returns {Promise<Error | { message: string }>}
 */
const resetPassword = async (userId, token, password) => {
  if (
    typeof userId !== 'string' ||
    !OBJECT_ID_STRING.test(userId) ||
    typeof token !== 'string' ||
    typeof password !== 'string'
  ) {
    return new Error('Invalid or expired password reset token');
  }
  const outcome = await commitPasswordReset(
    {
      findResetToken: findPasswordResetToken,
      getUserById,
      compareToken: (candidate, storedHash) => bcrypt.compareSync(candidate, storedHash),
      unmatchedTokenHash: UNMATCHED_RESET_TOKEN_HASH,
      hashPassword: (newPassword) => bcrypt.hashSync(newPassword, PASSWORD_HASH_ROUNDS),
      /** MindStone Console #160: a password the person chose themselves clears a temporary one. */
      updateUser: (id, update, expectedState) =>
        updateUser(id, { ...update, mustChangePassword: false }, expectedState),
    },
    { userId, token, password },
  );

  if (!outcome.ok) {
    return new Error('Invalid or expired password reset token');
  }

  const { user, resetToken } = outcome;
  /** MindStone Console #160: every session from before the reset ends, as an Admin's reset does. */
  await deleteAllUserSessions({ userId });

  if (checkEmailConfig()) {
    trackResetEmail(sendPasswordChangedNotice(user));
  }

  await deleteTokens(getPasswordResetTokenDeleteQuery(resetToken));
  logger.info(`[resetPassword] Password reset successful. [User ID: ${userId}]`);
  return { message: 'Password reset was successful' };
};

/**
 * Reads the previously issued CloudFront cookie scope used for stale cookie cleanup.
 * @param {ServerRequest | null} [req=null]
 * @returns {import('@librechat/api').CloudFrontCookieScope | null}
 */
const getPreviousCloudFrontScope = (req) =>
  parseCloudFrontCookieScope(req?.cookies?.[CLOUDFRONT_SCOPE_COOKIE]);

const normalizeCloudFrontScopeValue = (value) => (value == null ? undefined : String(value));

const getCloudFrontScopeValue = (optionsValue, userValue, requestValue) =>
  normalizeCloudFrontScopeValue(optionsValue ?? userValue ?? requestValue);

const getCloudFrontAuthCookieSkipReason = (scope) => {
  const config = getCloudFrontConfig();
  if (!config || config.imageSigning !== 'cookies' || !config.privateKey || !config.keyPairId) {
    return 'cloudfront_disabled';
  }
  if (!config.cookieDomain) {
    return 'missing_cookie_domain';
  }
  if (!scope.userId) {
    return 'missing_user_id';
  }
  return null;
};

const shouldLogCloudFrontAuthCookieSkip = (reason) => reason !== 'cloudfront_disabled';

/**
 * Refreshes CloudFront signed cookies for authenticated image/avatar access.
 * @param {ServerRequest | null} req
 * @param {ServerResponse} res
 * @param {Partial<IUser> | null} user
 * @param {import('@librechat/api').CloudFrontCookieScope & { orgId?: string }} [options={}]
 * @returns {boolean}
 */
const setCloudFrontAuthCookies = (req, res, user, options = {}) => {
  const storageRegion = getCloudFrontScopeValue(
    options.storageRegion,
    user?.storageRegion,
    req?.user?.storageRegion,
  );
  const scope = {
    userId: getCloudFrontScopeValue(
      options.userId,
      user?._id ?? user?.id,
      req?.user?._id ?? req?.user?.id,
    ),
    tenantId: getCloudFrontScopeValue(
      options.tenantId ?? options.orgId,
      user?.tenantId ?? user?.orgId,
      req?.user?.tenantId ?? req?.user?.orgId,
    ),
    ...(storageRegion ? { storageRegion } : {}),
  };
  const skipReason = getCloudFrontAuthCookieSkipReason(scope);
  if (skipReason) {
    if (shouldLogCloudFrontAuthCookieSkip(skipReason)) {
      logger.debug('[setCloudFrontAuthCookies] CloudFront auth cookies skipped', {
        attempted: false,
        set: false,
        reason: skipReason,
        has_user_id: Boolean(scope.userId),
        has_tenant_scope: Boolean(scope.tenantId),
        has_storage_region: Boolean(scope.storageRegion),
        has_previous_scope: Boolean(getPreviousCloudFrontScope(req)?.userId),
      });
    }
    return false;
  }

  const previousScope = getPreviousCloudFrontScope(req);
  const cookiesSet = setCloudFrontCookies(res, scope, previousScope);
  logger.debug('[setCloudFrontAuthCookies] CloudFront auth cookies refreshed', {
    attempted: true,
    set: cookiesSet,
    reason: cookiesSet ? undefined : 'set_failed',
    has_user_id: true,
    has_tenant_scope: Boolean(scope.tenantId),
    has_storage_region: Boolean(scope.storageRegion),
    has_previous_scope: Boolean(previousScope?.userId),
  });
  return cookiesSet;
};

/** Default grace for a refresh token a rotation just replaced, and the most it may be set to. */
const DEFAULT_REFRESH_TOKEN_GRACE_MS = 10 * 1000;
const MAX_REFRESH_TOKEN_GRACE_MS = 60 * 1000;

/**
 * How long a replaced refresh token stays usable (REFRESH_TOKEN_GRACE_MS), in milliseconds:
 * default 10 s, capped at 60 s; 0 or a negative value turns grace (and reuse detection) off.
 * The races it covers (a page-boot refresh and an explicit one, two tabs) resolve in well under a
 * second; 10 s leaves room for a slow response on a loaded server or a poor connection.
 *
 * What it costs: within the window, whoever holds the replaced token and sends the same User-Agent
 * gets access tokens (each valid for SESSION_EXPIRY, 15 minutes by default). The User-Agent check
 * stops accidental cross-client use and naive replays only; an attacker chooses their own
 * User-Agent, so it is not protection against a thief. A grace answer never issues a refresh
 * token, so it cannot extend the session. Logout ends the session, not access tokens already
 * issued; that has always been so here.
 */
const resolveRefreshTokenGraceMs = () => {
  const configured = math(process.env.REFRESH_TOKEN_GRACE_MS, DEFAULT_REFRESH_TOKEN_GRACE_MS);
  if (!Number.isFinite(configured)) {
    return DEFAULT_REFRESH_TOKEN_GRACE_MS;
  }
  if (configured <= 0) {
    return 0;
  }
  return Math.min(configured, MAX_REFRESH_TOKEN_GRACE_MS);
};

const setLocalRefreshCookies = (res, refreshToken, refreshTokenExpires) => {
  res.cookie('refreshToken', refreshToken, {
    expires: new Date(refreshTokenExpires),
    httpOnly: true,
    secure: shouldUseSecureCookie(),
    sameSite: 'strict',
  });
  res.cookie('token_provider', 'librechat', {
    expires: new Date(refreshTokenExpires),
    httpOnly: true,
    secure: shouldUseSecureCookie(),
    sameSite: 'strict',
  });
};

/**
 * Refreshes a local (non-OpenID) session from a verified refresh token (#149).
 *
 * The session's current token rotates atomically; the response carries the new refresh cookie.
 * A token the session replaced within the grace window, presented with the User-Agent of the
 * request that rotated it, gets an access token and NO refresh cookie, so the browser keeps the
 * cookie the winning refresh set. The User-Agent match keeps a different client from using the
 * grace by accident; it is not protection against a thief, who controls the User-Agent.
 *
 * Reuse detection: a replaced token presented after its window, or inside it with a different
 * User-Agent, is treated as a stolen or replayed token and the whole session is revoked. A
 * legitimate race never reaches that: both requests come from one browser within the window.
 * The session remembers its last few replaced tokens (see rotateRefreshToken), so reuse is
 * detected until five more rotations have happened; an older token is refused as not found.
 *
 * Everything refused is refused with a reason, never the token. A logged-out or revoked session
 * has no document, so nothing it held gets grace.
 *
 * @param {object} params
 * @param {string} params.userId - the verified token's user id
 * @param {string} params.refreshToken - the presented refresh token
 * @param {{ sessionId?: string }} params.payload - the verified token's claims
 * @param {ServerRequest} params.req
 * @param {ServerResponse} params.res
 * @returns {Promise<
 *   | { token: string, grace: boolean, sessionId: string }
 *   | { refused: string, revoked?: boolean }
 * >}
 */
const refreshLocalSession = async ({ userId, refreshToken, payload, req, res }) => {
  const userAgent = req?.headers?.['user-agent'] || '';
  const graceMs = resolveRefreshTokenGraceMs();
  const issueAccessToken = async () => {
    const user = await getUserById(userId);
    const sessionExpiry = math(process.env.SESSION_EXPIRY, DEFAULT_SESSION_EXPIRY);
    const token = await generateToken(user, sessionExpiry);
    setCloudFrontAuthCookies(req, res, user, { userId: user?._id ?? userId });
    return token;
  };

  const session = await findSession({ userId, refreshToken }, { lean: false });
  if (session) {
    const rotated = await rotateRefreshToken(session, refreshToken, { graceMs, userAgent });
    if (rotated) {
      setLocalRefreshCookies(res, rotated, session.expiration.getTime());
      return { token: await issueAccessToken(), grace: false, sessionId: session._id.toString() };
    }
    /** Another refresh rotated this token between our read and our write: judged below. */
  }

  const replaced = await findSessionByRotatedRefreshToken({ userId, refreshToken });
  if (!replaced) {
    return { refused: 'not found' };
  }
  /** Belt and braces: the hash already binds the token, and the token names its session. */
  if (payload?.sessionId == null || String(payload.sessionId) !== replaced._id.toString()) {
    return { refused: 'session mismatch' };
  }
  const revoke = async (reason) => {
    await deleteSession({ sessionId: replaced._id });
    return { refused: reason, revoked: true };
  };
  const presentedHash = await hashToken(refreshToken);
  const entry = (replaced.rotatedRefreshTokens ?? []).find((item) => item.hash === presentedHash);
  if (!entry || entry.graceUntil.getTime() <= Date.now()) {
    return revoke('reused after the grace window');
  }
  if (!userAgent || !entry.userAgentHash || entry.userAgentHash !== (await hashToken(userAgent))) {
    return revoke('replaced token from a different user agent');
  }
  return { token: await issueAccessToken(), grace: true, sessionId: replaced._id.toString() };
};

/**
 * Set Auth Tokens
 * @param {String | ObjectId} userId
 * @param {ServerResponse} res
 * @param {ISession | null} [_session=null]
 * @param {ServerRequest | null} [req=null]
 * @returns
 */
const setAuthTokens = async (userId, res, _session = null, req = null) => {
  try {
    let session = _session;
    let refreshToken;
    let refreshTokenExpires;
    const expiresIn = math(process.env.REFRESH_TOKEN_EXPIRY, DEFAULT_REFRESH_TOKEN_EXPIRY);

    /** MindStone Console #160 and #316: read first, so a disabled or banned account never gets a
     *  session. This is the door every local session goes through; a disabled account keeps its
     *  own refusal, a banned one is refused as missing by the caller. */
    const [user, banned] = await Promise.all([getUserById(userId), accountIsBanned(userId)]);
    if (isDisabled(user)) {
      throw new AccountDisabledError();
    }
    if (banned) {
      throw new AccountBannedError();
    }

    if (session && session._id && session.expiration != null) {
      refreshTokenExpires = session.expiration.getTime();
      refreshToken = await generateRefreshToken(session);
    } else {
      const result = await createSession(userId, { expiresIn });
      session = result.session;
      refreshToken = result.refreshToken;
      refreshTokenExpires = session.expiration.getTime();
      /** A new session is a sign-in; the Users page shows when it last happened. Not awaited:
       *  the stamp is display-only, so it never delays or fails the sign-in or a page load's
       *  refresh (console #165). It runs only once the session exists. */
      updateUser(userId, { lastLoginAt: new Date() }).catch((error) => {
        logger.error('[setAuthTokens] Could not record the sign-in time:', error);
      });
    }

    const sessionExpiry = math(process.env.SESSION_EXPIRY, DEFAULT_SESSION_EXPIRY);
    const token = await generateToken(user, sessionExpiry);

    setLocalRefreshCookies(res, refreshToken, refreshTokenExpires);
    setCloudFrontAuthCookies(req, res, user, { userId: user?._id ?? userId });

    return token;
  } catch (error) {
    if (!(error instanceof AccountDisabledError) && !isAccountBannedError(error)) {
      logger.error('[setAuthTokens] Error in setting authentication tokens:', error);
    }
    throw error;
  }
};

const resolveOpenIDAuthTokenOptions = (optionsOrUserId, existingRefreshToken, tenantId) => {
  if (optionsOrUserId != null && typeof optionsOrUserId === 'object') {
    if (
      'userId' in optionsOrUserId ||
      'existingRefreshToken' in optionsOrUserId ||
      'tenantId' in optionsOrUserId ||
      'openidSubject' in optionsOrUserId ||
      'openidIssuer' in optionsOrUserId
    ) {
      return optionsOrUserId;
    }
    return {};
  }

  return { userId: optionsOrUserId, existingRefreshToken, tenantId };
};

const getOpenIDTokenClaims = (tokenset) => {
  if (typeof tokenset?.claims === 'function') {
    try {
      const claims = tokenset.claims();
      return claims && typeof claims === 'object' ? claims : {};
    } catch (error) {
      logger.debug('[setOpenIDAuthTokens] Unable to read tokenset claims', error?.message);
    }
  }

  if (typeof tokenset?.id_token !== 'string') {
    return {};
  }

  const decoded = jwt.decode(tokenset.id_token);
  return decoded && typeof decoded === 'object' ? decoded : {};
};

const getStringClaim = (claims, claim) => {
  const value = claims?.[claim];
  return typeof value === 'string' && value ? value : undefined;
};

const applyOpenIDSessionIdentity = (sessionOpenidTokens, identity) => {
  if (identity.appUserId) {
    sessionOpenidTokens.appUserId = identity.appUserId;
  }
  if (identity.openidSubject) {
    sessionOpenidTokens.openidSubject = identity.openidSubject;
  }
  if (identity.tenantId) {
    sessionOpenidTokens.tenantId = identity.tenantId;
  }
  if (identity.openidIssuer) {
    sessionOpenidTokens.openidIssuer = identity.openidIssuer;
  }
};

/**
 * @function setOpenIDAuthTokens
 * Set OpenID Authentication Tokens
 * Stores tokens server-side in express-session to avoid large cookie sizes
 * that can exceed HTTP/2 header limits (especially for users with many group memberships).
 *
 * @param {import('openid-client').TokenEndpointResponse & import('openid-client').TokenEndpointResponseHelpers} tokenset
 * - The tokenset object containing access and refresh tokens
 * @param {Object} req - request object (for session access)
 * @param {Object} res - response object
 * @param {Object} [options] - Optional token/cookie context
 * @param {string} [options.userId] - Optional MongoDB user ID for image path validation
 * @param {string} [options.existingRefreshToken] - Optional existing refresh token to preserve
 * @param {string} [options.tenantId] - Optional tenant identifier for CloudFront cookie scoping
 * @param {string} [options.openidSubject] - Optional OpenID subject bound to the session tokens
 * @param {string} [options.openidIssuer] - Optional OpenID issuer bound to the session tokens
 * @returns {String} - id_token (preferred) or access_token as the app auth token
 */
const setOpenIDAuthTokens = (
  tokenset,
  req,
  res,
  optionsOrUserId = null,
  existingRefreshTokenArg,
  tenantIdArg,
) => {
  try {
    const { userId, existingRefreshToken, tenantId, openidSubject, openidIssuer } =
      resolveOpenIDAuthTokenOptions(optionsOrUserId, existingRefreshTokenArg, tenantIdArg);

    if (!tokenset) {
      logger.error('[setOpenIDAuthTokens] No tokenset found in request');
      return;
    }
    const expiryInMilliseconds = math(
      process.env.REFRESH_TOKEN_EXPIRY,
      DEFAULT_REFRESH_TOKEN_EXPIRY,
    );
    const expirationDate = new Date(Date.now() + expiryInMilliseconds);
    if (!tokenset.access_token) {
      logger.error('[setOpenIDAuthTokens] No access token found in tokenset');
      return;
    }

    const refreshToken = tokenset.refresh_token || existingRefreshToken;

    if (!refreshToken) {
      logger.error('[setOpenIDAuthTokens] No refresh token available');
      return;
    }

    /**
     * Use id_token as the app authentication token (Bearer token for JWKS validation).
     * The id_token is always a standard JWT signed by the IdP's JWKS keys with the app's
     * client_id as audience. The access_token may be opaque or intended for a different
     * audience (e.g., Microsoft Graph API), which fails JWKS validation.
     * Falls back to access_token for providers where id_token is not available.
     */
    const sessionIdToken = req.session?.openidTokens?.idToken;
    /**
     * An inline refresh carries the previous id_token forward when the IdP omits one on
     * rotation, so `tokenset.id_token` is not necessarily freshly issued. Skip it only when it
     * is provably expired; an id_token whose expiry cannot be read stays preferred, since
     * access_token may be opaque or scoped to another audience and fail JWKS validation.
     */
    const appAuthToken = getOpenIDAppAuthToken(tokenset, sessionIdToken);
    const logoutIdToken = tokenset.id_token || sessionIdToken;
    const claims = getOpenIDTokenClaims(tokenset);
    const sessionIdentity = createOpenIDSessionIdentity({
      user: req?.user,
      userId,
      openidSubject: openidSubject ?? getStringClaim(claims, 'sub'),
      tenantId,
      openidIssuer: openidIssuer ?? getStringClaim(claims, 'iss'),
    });

    /**
     * Always set refresh token cookie so it survives express session expiry.
     * The session cookie maxAge (SESSION_EXPIRY, default 15 min) is typically shorter
     * than the OIDC token lifetime (~1 hour). Without this cookie fallback, the refresh
     * token stored only in the session is lost when the session expires, causing the user
     * to be signed out on the next token refresh attempt.
     * The refresh token is small (opaque string) so it doesn't hit the HTTP/2 header
     * size limits that motivated session storage for the larger access_token/id_token.
     */
    setRefreshTokenCookie(res, refreshToken, expirationDate);

    /** Store tokens server-side in session to avoid large cookies */
    if (req.session) {
      const sessionOpenidTokens = {
        accessToken: tokenset.access_token,
        idToken: logoutIdToken,
        refreshToken: refreshToken,
        browserRefreshToken: refreshToken,
        expiresAt: expirationDate.getTime(),
        lastRefreshedAt: Date.now(),
      };
      applyOpenIDSessionIdentity(sessionOpenidTokens, sessionIdentity);
      /**
       * Capture the access-token's own expiry (unix seconds) when the IdP
       * advertises one. Lets downstream consumers — notably the OBO inline-
       * refresh path in `OpenIDSessionRefresh.js` — reuse opaque (non-JWT)
       * access tokens without burning an IdP refresh on the first tool call.
       * Without this, the very first OBO call after login or SPA refresh would
       * always trigger a redundant inline refresh whenever the IdP issues
       * opaque access tokens (e.g. Microsoft Graph audiences).
       */
      const accessTokenExpiresIn = normalizeExpiresIn(tokenset.expires_in);
      if (accessTokenExpiresIn != null) {
        sessionOpenidTokens.accessTokenExpiresAt =
          Math.floor(Date.now() / 1000) + accessTokenExpiresIn;
      }
      req.session.openidTokens = sessionOpenidTokens;
    } else {
      logger.warn('[setOpenIDAuthTokens] No session available, falling back to cookies');
      res.cookie('openid_access_token', tokenset.access_token, {
        expires: expirationDate,
        httpOnly: true,
        secure: shouldUseSecureCookie(),
        sameSite: 'strict',
      });
      if (tokenset.id_token) {
        res.cookie('openid_id_token', tokenset.id_token, {
          expires: expirationDate,
          httpOnly: true,
          secure: shouldUseSecureCookie(),
          sameSite: 'strict',
        });
      }
    }

    setOpenIDMarkerCookies(res, {
      userId,
      expires: expirationDate,
      refreshExpiryMs: expiryInMilliseconds,
      refreshToken,
    });

    setCloudFrontAuthCookies(req, res, req.user, { userId, tenantId });

    return appAuthToken;
  } catch (error) {
    logger.error('[setOpenIDAuthTokens] Error in setting authentication tokens:', error);
    throw error;
  }
};

/** Stores OpenID refresh-token state independently of the shorter Express session. */
const storeOpenIDSession = async (userId, refreshToken, tenantId, previousRefreshToken) => {
  return storeOpenIdSession(
    { userId, refreshToken, tenantId, previousRefreshToken },
    { upsertSession, deleteSession },
  );
};

/**
 * Resend Verification Email
 * @param {Object} req
 * @param {Object} req.body
 * @param {String} req.body.email
 * @returns {Promise<{status: number, message: string}>}
 */
const resendVerificationEmail = async (req) => {
  try {
    const { email } = req.body;
    const user = await findUser({ email }, 'email _id name');

    if (!user) {
      logger.warn(`[resendVerificationEmail] [No user found] [Email: ${email}]`);
      return { status: 200, message: genericVerificationMessage };
    }

    await deleteEmailVerificationTokens(user);

    const [verifyToken, hash] = createTokenHash();

    const verificationLink = `${
      domains.client
    }/verify?token=${verifyToken}&email=${encodeURIComponent(user.email)}`;

    await sendEmail({
      email: user.email,
      subject: 'Verify your email',
      payload: {
        appName: process.env.APP_TITLE || 'LibreChat',
        name: user.name || user.username || user.email,
        verificationLink: verificationLink,
        year: new Date().getFullYear(),
      },
      template: 'verifyEmail.handlebars',
    });

    await createToken({
      userId: user._id,
      email: user.email,
      type: AuthTokenTypes.EMAIL_VERIFICATION,
      token: hash,
      createdAt: Date.now(),
      expiresIn: 900,
    });

    logger.info(`[resendVerificationEmail] Verification link issued. [Email: ${user.email}]`);

    return {
      status: 200,
      message: genericVerificationMessage,
    };
  } catch (error) {
    logger.error(`[resendVerificationEmail] Error resending verification email: ${error.message}`);
    return {
      status: 200,
      message: genericVerificationMessage,
    };
  }
};

module.exports = {
  logoutUser,
  refreshLocalSession,
  resolveRefreshTokenGraceMs,
  verifyEmail,
  registerUser,
  setAuthTokens,
  resetPassword,
  clearOpenIDAuthTokens,
  getOpenIDAppAuthToken,
  setOpenIDAuthTokens,
  storeOpenIDSession,
  setCloudFrontAuthCookies,
  requestPasswordReset,
  resendVerificationEmail,
  settlePasswordResetDeliveries,
};
