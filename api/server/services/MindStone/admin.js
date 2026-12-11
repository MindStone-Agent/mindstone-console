/**
 * Who counts as an Admin wherever the Console acts as one against the MindStone gateway (#391, C-1).
 *
 * The user's role must be the system Admin role. A capability alone is not enough: LibreChat lets an Admin give
 * `access:admin` (and `read:configs`, `manage:users` and the rest) to a custom role, and a user with that role
 * must not reach the gateway as its admin, nor see every user's data. The routes keep their capability checks
 * as well, so both must pass. Role names that match a system role in any case are reserved (LibreChat refuses
 * to create a custom role named "admin"), so the comparison is exact.
 */
const { SystemRoles } = require('librechat-data-provider');

/** True only for a user whose role is the system Admin role. */
function isMindStoneAdmin(user) {
  return user?.role === SystemRoles.ADMIN;
}

/**
 * Express middleware: refuses (403, with `body`) anyone who isn't an Admin by role. Put it after the route's
 * capability checks, never in place of them.
 */
function requireMindStoneAdmin(body) {
  return (req, res, next) => {
    if (!isMindStoneAdmin(req.user)) {
      return res.status(403).json(body);
    }
    next();
  };
}

module.exports = { isMindStoneAdmin, requireMindStoneAdmin };
