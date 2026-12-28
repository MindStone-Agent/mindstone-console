const { logger } = require('@librechat/data-schemas');
const {
  ACCOUNT_DISABLED_CODE,
  SIGN_IN_REFUSED_MESSAGE,
  isAccountBannedError,
} = require('~/server/services/MindStone/accountState');
const { generate2FATempToken } = require('~/server/services/twoFactorService');
const { setAuthTokens } = require('~/server/services/AuthService');
const accountIsBanned = require('~/cache/accountBan');

const loginController = async (req, res) => {
  try {
    if (!req.user) {
      return res.status(400).json({ message: 'Invalid credentials' });
    }

    if (req.user.twoFactorEnabled) {
      /**
       * MindStone Console #316: no temporary token for a banned account. It gets sign-in's one refusal
       * (#357), the answer an unknown address gets.
       */
      if (await accountIsBanned(req.user._id)) {
        return res.status(404).send({ message: SIGN_IN_REFUSED_MESSAGE });
      }
      const tempToken = generate2FATempToken(req.user._id);
      return res.status(200).json({ twoFAPending: true, tempToken });
    }

    const { password: _p, totpSecret: _t, __v, ...user } = req.user;
    user.id = user._id.toString();

    const token = await setAuthTokens(req.user._id, res, null, req);

    return res.status(200).send({ token, user });
  } catch (err) {
    /** MindStone Console #160: disabled while signing in. */
    if (err?.code === ACCOUNT_DISABLED_CODE) {
      return res.status(403).json({ message: err.message, code: err.code });
    }
    /** MindStone Console #316: banned while signing in gets sign-in's one refusal (#357). */
    if (isAccountBannedError(err)) {
      return res.status(404).send({ message: SIGN_IN_REFUSED_MESSAGE });
    }
    logger.error('[loginController]', err);
    return res.status(500).json({ message: 'Something went wrong' });
  }
};

module.exports = {
  loginController,
};
