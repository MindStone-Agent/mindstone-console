const { isEnabled } = require('@librechat/api');

/**
 * MindStone Console #160: no self-sign-up. Admins create accounts on the Users page (or with
 * `npm run create-user`), so the register API refuses in every deployment, invites included, whatever
 * ALLOW_REGISTRATION says. The one exception is the e2e test server (NODE_ENV=CI with
 * ALLOW_REGISTRATION), whose setup creates its users through this API; production runs NODE_ENV=production.
 */
function validateRegistration(req, res, next) {
  if (process.env.NODE_ENV === 'CI' && isEnabled(process.env.ALLOW_REGISTRATION)) {
    return next();
  }
  return res.status(403).json({
    message: 'Accounts are created by an Admin. Ask your Admin for one.',
  });
}

module.exports = validateRegistration;
