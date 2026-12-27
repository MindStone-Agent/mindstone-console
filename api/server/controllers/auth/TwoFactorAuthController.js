const jwt = require('jsonwebtoken');
const { logger } = require('@librechat/data-schemas');
const {
  ACCOUNT_DISABLED_CODE,
  isAccountBannedError,
} = require('~/server/services/MindStone/accountState');
const {
  acceptTOTP,
  getTOTPSecret,
  verifyBackupCode,
} = require('~/server/services/twoFactorService');
const { setAuthTokens } = require('~/server/services/AuthService');
const accountIsBanned = require('~/cache/accountBan');
const { getUserById } = require('~/models');

/**
 * Verifies the 2FA code during login using a temporary token.
 */
const verify2FAWithTempToken = async (req, res) => {
  try {
    const { tempToken, token, backupCode } = req.body;
    if (!tempToken) {
      return res.status(400).json({ message: 'Missing temporary token' });
    }

    let payload;
    try {
      payload = jwt.verify(tempToken, process.env.JWT_SECRET);
    } catch (err) {
      logger.error('Failed to verify temporary token:', err);
      return res.status(401).json({ message: 'Invalid or expired temporary token' });
    }

    /** MindStone Console #316: a banned account reads as missing, before a backup code is spent. */
    const [user, banned] = await Promise.all([
      getUserById(payload.userId, '+totpSecret +backupCodes'),
      accountIsBanned(payload.userId),
    ]);
    if (!user || banned || !user.twoFactorEnabled) {
      return res.status(400).json({ message: '2FA is not enabled for this user' });
    }

    /** A missing or unreadable secret refuses the code with the wrong-code answer. */
    const secret = await getTOTPSecret(user.totpSecret).catch(() => null);
    let isVerified = false;
    if (token) {
      /** A code is accepted once: a replay gets the wrong-code answer. */
      isVerified = await acceptTOTP({ user, secret, token });
    } else if (backupCode) {
      isVerified = await verifyBackupCode({ user, backupCode });
    }

    if (!isVerified) {
      return res.status(401).json({ message: 'Invalid 2FA code or backup code' });
    }

    const userData = user.toObject ? user.toObject() : { ...user };
    delete userData.__v;
    delete userData.password;
    delete userData.totpSecret;
    delete userData.backupCodes;
    userData.id = user._id.toString();

    const authToken = await setAuthTokens(user._id, res, null, req);
    return res.status(200).json({ token: authToken, user: userData });
  } catch (err) {
    /** MindStone Console #160: disabled while signing in. */
    if (err?.code === ACCOUNT_DISABLED_CODE) {
      return res.status(403).json({ message: err.message, code: err.code });
    }
    /** MindStone Console #316: banned while signing in reads as an account it can't find. */
    if (isAccountBannedError(err)) {
      return res.status(400).json({ message: '2FA is not enabled for this user' });
    }
    logger.error('[verify2FAWithTempToken]', err);
    return res.status(500).json({ message: 'Something went wrong' });
  }
};

module.exports = { verify2FAWithTempToken };
