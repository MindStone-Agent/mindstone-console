/**
 * MindStone Console #160: what a disabled account and a temporary password mean at sign-in and on
 * every request. One place, so sign-in, refresh, the per-request token check and the API all refuse
 * the same way with the same words.
 */
/** Shown when a disabled account tries to sign in, or its session makes a request. */
const ACCOUNT_DISABLED_MESSAGE = 'This account is disabled. Ask your Admin to enable it.';
/** Equal to ErrorTypes.ACCOUNT_DISABLED, which the client reads (accountState.spec.js holds them equal). */
const ACCOUNT_DISABLED_CODE = 'account_disabled';

/**
 * Console #357: the one answer local sign-in and the admin panel's sign-in give a wrong password, an
 * address with no account, an account without a password here, and a banned account, so the answer
 * doesn't tell a caller which addresses have an account. Sent with a 404.
 */
const SIGN_IN_REFUSED_MESSAGE = 'Incorrect email or password.';

/** Sent with a 403 while the password is a temporary one: change it first. */
/** Equal to ErrorTypes.PASSWORD_CHANGE_REQUIRED (accountState.spec.js holds them equal). */
const PASSWORD_CHANGE_REQUIRED_CODE = 'password_change_required';
const PASSWORD_CHANGE_REQUIRED_MESSAGE = 'Change your temporary password to continue.';

/** Thrown where tokens would be issued for a disabled account. */
class AccountDisabledError extends Error {
  constructor() {
    super(ACCOUNT_DISABLED_MESSAGE);
    this.name = 'AccountDisabledError';
    this.code = ACCOUNT_DISABLED_CODE;
  }
}

/**
 * Thrown where a session or token would be minted for a banned account (console #316); its caller
 * answers as it answers an account it can't find. Never sent. `@librechat/api`'s OpenID doors throw
 * their own error with the same code, so callers test the code, not the class.
 */
const ACCOUNT_BANNED_CODE = 'account_banned_internal';
class AccountBannedError extends Error {
  constructor() {
    super('Account is banned');
    this.name = 'AccountBannedError';
    this.code = ACCOUNT_BANNED_CODE;
  }
}
const isAccountBannedError = (error) => error?.code === ACCOUNT_BANNED_CODE;

const isDisabled = (user) => user?.disabledAt != null;

/**
 * API paths a person with a temporary password may still use: who they are, changing the password,
 * signing out, refreshing their session, and the app's startup config. Matched on the path without
 * its query string.
 */
const PASSWORD_CHANGE_ALLOWED = [
  /^\/api\/user\/?$/,
  /^\/api\/user\/password\/?$/,
  /^\/api\/auth\/logout\/?$/,
  /^\/api\/auth\/refresh\/?$/,
  /^\/api\/config\/?$/,
];

const mayUseWithTemporaryPassword = (path) =>
  PASSWORD_CHANGE_ALLOWED.some((pattern) => pattern.test(String(path).split('?')[0]));

module.exports = {
  ACCOUNT_DISABLED_MESSAGE,
  ACCOUNT_DISABLED_CODE,
  SIGN_IN_REFUSED_MESSAGE,
  PASSWORD_CHANGE_REQUIRED_CODE,
  PASSWORD_CHANGE_REQUIRED_MESSAGE,
  AccountDisabledError,
  ACCOUNT_BANNED_CODE,
  AccountBannedError,
  isAccountBannedError,
  isDisabled,
  mayUseWithTemporaryPassword,
};
