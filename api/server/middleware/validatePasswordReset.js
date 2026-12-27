const { logger } = require('@librechat/data-schemas');
const { isEnabled, checkEmailConfig } = require('@librechat/api');

/**
 * Both reset routes run only when password reset is switched on and e-mail is configured: a reset
 * link is only ever sent by e-mail. Otherwise every request gets the same refusal, before any
 * account is looked up.
 */
function validatePasswordReset(req, res, next) {
  if (isEnabled(process.env.ALLOW_PASSWORD_RESET) && checkEmailConfig()) {
    next();
  } else {
    logger.warn(`Password reset attempt while not allowed. IP: ${req.ip}`);
    res.status(403).send('Password reset is not allowed.');
  }
}

module.exports = validatePasswordReset;
