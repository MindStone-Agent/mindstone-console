const bcrypt = require('bcryptjs');
const { randomBytes } = require('node:crypto');
const { logger } = require('@librechat/data-schemas');
const { errorsToString } = require('librechat-data-provider');
const { Strategy: PassportLocalStrategy } = require('passport-local');
const {
  isEnabled,
  checkEmailConfig,
  comparePassword,
  hasLocalPassword,
} = require('@librechat/api');
const { findUser, updateUser } = require('~/models');
const {
  isDisabled,
  ACCOUNT_DISABLED_CODE,
  ACCOUNT_DISABLED_MESSAGE,
  SIGN_IN_REFUSED_MESSAGE,
} = require('~/server/services/MindStone/accountState');
const { PASSWORD_HASH_ROUNDS } = require('~/server/services/MindStone/passwordHash');
const accountIsBanned = require('~/cache/accountBan');
const { loginSchema } = require('./validators');

// Unix timestamp for 2024-06-07 15:20:18 Eastern Time
const verificationEnabledTimestamp = 1717788018;

let standInHash;
/**
 * Console #357: a hash of a random value, at the cost stored passwords are hashed at, made once per
 * process on first use. A sign-in refused before any stored hash is compared compares the password
 * with it first, so it does the work a wrong password does.
 */
function getStandInHash() {
  standInHash ??= bcrypt
    .hash(randomBytes(32).toString('base64'), PASSWORD_HASH_ROUNDS)
    .catch((error) => {
      standInHash = undefined;
      throw error;
    });
  return standInHash;
}

async function validateLoginRequest(req) {
  const { error } = loginSchema.safeParse(req.body);
  return error ? errorsToString(error.errors) : null;
}

async function passportLogin(req, email, password, done) {
  try {
    const validationError = await validateLoginRequest(req);
    if (validationError) {
      logError('Passport Local Strategy - Validation Error', { email: req.body?.email });
      logger.error(`[Login] [Login failed] [Username: ${email}] [Request-IP: ${req.ip}]`);
      return done(null, false, { message: validationError });
    }

    /**
     * Console #357: a wrong password, an address with no account, an account without a password
     * here and a banned account all get SIGN_IN_REFUSED_MESSAGE, after one password compare.
     */
    const user = await findUser({ email: email.trim() }, '+password');
    if (!user) {
      await bcrypt.compare(password, await getStandInHash());
      logError('Passport Local Strategy - User Not Found', { email });
      logger.error(`[Login] [Login failed] [Username: ${email}] [Request-IP: ${req.ip}]`);
      return done(null, false, { message: SIGN_IN_REFUSED_MESSAGE });
    }

    /** A password signs in only an account that signs in with a password stored here. */
    if (!hasLocalPassword(user)) {
      await bcrypt.compare(password, await getStandInHash());
      logError('Passport Local Strategy - User has no local password', { email });
      logger.error(`[Login] [Login failed] [Username: ${email}] [Request-IP: ${req.ip}]`);
      return done(null, false, { message: SIGN_IN_REFUSED_MESSAGE });
    }

    const isMatch = await comparePassword(user, password, { compare: bcrypt.compare });
    if (!isMatch) {
      logError('Passport Local Strategy - Password does not match', { isMatch });
      logger.error(`[Login] [Login failed] [Username: ${email}] [Request-IP: ${req.ip}]`);
      return done(null, false, { message: SIGN_IN_REFUSED_MESSAGE });
    }

    /**
     * Console #357: the account's ban is read only once its password matches, so the ban check before
     * it reads no address (ported from the sign-in half of upstream LibreChat
     * 36d52bb4a6266ec273c2fb6dc7aeaa380ca16349). A banned account gets the same refusal.
     */
    if (await accountIsBanned(user._id)) {
      logError('Passport Local Strategy - Account banned', { email });
      logger.error(`[Login] [Login failed] [Username: ${email}] [Request-IP: ${req.ip}]`);
      return done(null, false, { message: SIGN_IN_REFUSED_MESSAGE });
    }

    /** MindStone Console #160: checked after the password, so it tells nobody else the account exists. */
    if (isDisabled(user)) {
      logError('Passport Local Strategy - Account disabled', { email });
      logger.error(`[Login] [Login failed] [Username: ${email}] [Request-IP: ${req.ip}]`);
      return done(null, false, {
        message: ACCOUNT_DISABLED_MESSAGE,
        code: ACCOUNT_DISABLED_CODE,
        status: 403,
      });
    }

    const emailEnabled = checkEmailConfig();
    const userCreatedAtTimestamp = Math.floor(new Date(user.createdAt).getTime() / 1000);

    if (
      !emailEnabled &&
      !user.emailVerified &&
      userCreatedAtTimestamp < verificationEnabledTimestamp
    ) {
      await updateUser(user._id, { emailVerified: true });
      user.emailVerified = true;
    }

    const unverifiedAllowed = isEnabled(process.env.ALLOW_UNVERIFIED_EMAIL_LOGIN);
    if (user.expiresAt && unverifiedAllowed) {
      await updateUser(user._id, {});
    }

    if (!user.emailVerified && !unverifiedAllowed) {
      logError('Passport Local Strategy - Email not verified', { email });
      logger.error(`[Login] [Login failed] [Username: ${email}] [Request-IP: ${req.ip}]`);
      return done(null, user, { message: 'Email not verified.' });
    }

    logger.info(`[Login] [Login successful] [Username: ${email}] [Request-IP: ${req.ip}]`);
    return done(null, user);
  } catch (err) {
    return done(err);
  }
}

function logError(title, parameters) {
  const entries = Object.entries(parameters).map(([name, value]) => ({ name, value }));
  logger.error(title, { parameters: entries });
}

module.exports = () =>
  new PassportLocalStrategy(
    {
      usernameField: 'email',
      passwordField: 'password',
      session: false,
      passReqToCallback: true,
    },
    passportLogin,
  );
