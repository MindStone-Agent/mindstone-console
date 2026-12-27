/**
 * Whether an account is banned now (console #316). Reads the ban store `banViolation` writes, by the
 * account's id; IP bans are read only by `checkBan`. Off when `BAN_VIOLATIONS` is off.
 * Ported from upstream LibreChat 36d52bb4a6266ec273c2fb6dc7aeaa380ca16349 (upstream PR 20264).
 */
const { isEnabled, checkStoredAccountBan } = require('@librechat/api');
const { ViolationTypes } = require('librechat-data-provider');

module.exports = (userId) =>
  checkStoredAccountBan(
    userId,
    () => require('~/cache').getLogStores(ViolationTypes.BAN),
    isEnabled(process.env.BAN_VIOLATIONS),
  );
