/**
 * MindStone-Agent #786: who may decide an approval. One function for both places that decide it, so they
 * can't drift apart:
 * - the Console's approve and reject routes (`POST /api/mindstone/admin/approvals/<id>/approve|reject`,
 *   routes/mindstone.js, through requireMayDecideApprovals);
 * - the Teams Admin list (teamsAdmins.js listTeamsAdmins), which lets a Teams approval card decide for
 *   exactly the same people.
 *
 * Yes only for an account that the Approvals page's own request would let through:
 * - not waiting to change a temporary password (requireJwtAuth refuses every admin request until then);
 * - not in the reserved system tenant, and with a tenant when TENANT_ISOLATION_STRICT is on
 *   (tenantContextMiddleware refuses both);
 * - with the Admin role (isMindStoneAdmin);
 * - holding `access:admin` in its own tenant and `manage:configs` as a platform account (`platformOnly`:
 *   an account in a tenant counts only with the capability granted to it directly, never by a role's).
 * The caller sets the tenant context, as a request of the account's own would.
 */
const { logger, SystemCapabilities, SYSTEM_TENANT_ID } = require('@librechat/data-schemas');
const { isMindStoneAdmin } = require('./admin');

/**
 * Whether `user` may decide approvals. Never throws for a no; a capability check that fails throws, and the
 * callers refuse on it.
 *
 * @param {{ id: string, role?: string, tenantId?: string, idOnTheSource?: string | null, mustChangePassword?: boolean }} user
 * @returns {Promise<boolean>}
 */
async function mayDecideApprovals(user) {
  if (!user?.id || !isMindStoneAdmin(user)) return false;
  if (user.mustChangePassword === true) return false;
  if (user.tenantId && user.tenantId === SYSTEM_TENANT_ID) return false;
  if (!user.tenantId && process.env.TENANT_ISOLATION_STRICT === 'true') return false;
  // Loaded on first use: this module is required by the list's sender, which the CLI scripts load too.
  const { hasCapability } = require('~/server/middleware/roles/capabilities');
  if ((await hasCapability(user, SystemCapabilities.ACCESS_ADMIN)) !== true) return false;
  return (
    (await hasCapability(user, SystemCapabilities.MANAGE_CONFIGS, { platformOnly: true })) === true
  );
}

/**
 * Express middleware: refuses (403, with `body`) anyone mayDecideApprovals says no to, and 500 when the
 * check can't be made. Called through module.exports, so it is the one exported function a test can watch.
 */
function requireMayDecideApprovals(body) {
  return async (req, res, next) => {
    let allowed;
    try {
      allowed = await module.exports.mayDecideApprovals(req.user);
    } catch (error) {
      logger.error('[mindstone] the approval decision check failed', error?.message ?? error);
      return res.status(500).json({ ok: false, error: 'The approval decision check failed.' });
    }
    if (!allowed) return res.status(403).json(body);
    next();
  };
}

module.exports = { mayDecideApprovals, requireMayDecideApprovals };
