/**
 * MindStone Console #160: a signed-in person changes their own password. It is the only thing a
 * temporary password allows (with who-am-I, sign-out, refresh and config), and any local account can
 * use it. The current password is always required, so a stolen session can't take the account over.
 * Changing it clears the temporary-password flag and ends every other session; the response carries a
 * fresh token for this one.
 */
const bcrypt = require('bcryptjs');
const { logger } = require('@librechat/data-schemas');
const { passwordSchema } = require('~/strategies/validators');
const { setAuthTokens } = require('~/server/services/AuthService');
const accountIsBanned = require('~/cache/accountBan');
const { isAccountBannedError } = require('./accountState');
const { PASSWORD_HASH_ROUNDS } = require('./passwordHash');
const { revokeSessions } = require('./users');
const db = require('~/models');

const ACCOUNT_NOT_FOUND = 'Account not found.';

/**
 * Console #345: a ban refusal carries no CloudFront cookie, so a cookie the sign-in check set
 * earlier on the response is dropped.
 */
const answerAccountNotFound = (res) => {
  res.removeHeader('Set-Cookie');
  return res.status(404).json({ message: ACCOUNT_NOT_FOUND });
};

const NOT_LOCAL = 'This account signs in with an identity provider, so it has no password here.';

async function changePasswordController(req, res) {
  try {
    const { currentPassword, newPassword } = req.body ?? {};
    if (typeof currentPassword !== 'string' || currentPassword.length === 0) {
      return res.status(400).json({ message: 'Enter your current password.' });
    }
    const parsed = passwordSchema.safeParse(newPassword);
    if (!parsed.success) {
      return res
        .status(400)
        .json({ message: parsed.error.issues[0]?.message ?? 'Invalid password.' });
    }
    const userId = req.user.id ?? req.user._id;
    /** MindStone Console #316: a banned account reads as missing, before anything is written. */
    const [user, banned] = await Promise.all([
      db.getUserById(userId, '+password'),
      accountIsBanned(userId),
    ]);
    if (!user || banned) {
      return answerAccountNotFound(res);
    }
    if (!user.password) {
      return res.status(400).json({ message: NOT_LOCAL });
    }
    if (!(await bcrypt.compare(currentPassword, user.password))) {
      return res.status(403).json({ message: 'Your current password is not correct.' });
    }
    if (await bcrypt.compare(newPassword, user.password)) {
      return res.status(400).json({ message: 'Choose a new password, not the current one.' });
    }
    const hash = await bcrypt.hash(newPassword, await bcrypt.genSalt(PASSWORD_HASH_ROUNDS));
    await db.updateUser(user._id, {
      password: hash,
      mustChangePassword: false,
      credentialsChangedAt: new Date(),
    });
    await revokeSessions(user._id);
    const token = await setAuthTokens(user._id, res, null, req);
    logger.info(`[mindstone-users] Password changed by ${user.email}`);
    return res.status(200).json({ token, mustChangePassword: false });
  } catch (error) {
    /** Banned between the read above and the new session: no session is made (setAuthTokens). */
    if (isAccountBannedError(error)) {
      return answerAccountNotFound(res);
    }
    logger.error('[mindstone-users] Password change failed', error?.message);
    return res.status(500).json({ message: "The password wasn't changed. Try again." });
  }
}

module.exports = { changePasswordController };
