const accountIsBanned = require('~/cache/accountBan');

/**
 * MindStone Console #333: a banned account gets no provider token from the Console, cached or
 * fresh. Mounted straight after the sign-in check on the routes that hand out or exchange
 * provider tokens, and (since #345) on the agent API key route (#316), so the Console has one
 * account ban refusal. A banned account is answered as the sign-in check answers an account it can't
 * find (`401 {"message":"Unauthorized"}`), and the route never runs. That answer carries no cookie,
 * as the sign-in check's own refusal carries none, so a cookie set earlier on the response is
 * dropped. A ban store error goes to the error handler, as `checkBan` does.
 *
 * Loaded by path, not through `~/server/middleware`, so specs that mock that index keep working.
 */
const refuseBannedAccount = async (req, res, next) => {
  try {
    if (await accountIsBanned(req.user?.id ?? req.user?._id)) {
      res.removeHeader('Set-Cookie');
      return res.status(401).json({ message: 'Unauthorized' });
    }
    return next();
  } catch (error) {
    return next(error);
  }
};

module.exports = refuseBannedAccount;
