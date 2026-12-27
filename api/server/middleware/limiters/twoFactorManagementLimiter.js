const { limiterCache, createTwoFactorManagementLimiter } = require('@librechat/api');
const { getAppConfig } = require('~/server/services/Config');

/**
 * One budget per user for every signed-in check of a two-factor code: the `/api/auth/2fa/*`
 * management routes and deleting one's own account. Shared, so spreading guesses across routes
 * gains nothing. Required directly by the routes that use it, so they share this one instance.
 */
const twoFactorManagementLimiter = createTwoFactorManagementLimiter({
  getAppConfig: () => getAppConfig({ baseOnly: true }),
  store: limiterCache('two_factor_management_user_limiter'),
});

module.exports = twoFactorManagementLimiter;
