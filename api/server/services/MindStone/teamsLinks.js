/**
 * MindStone Console: ending an account's Teams link on the gateway (MindStone-Agent #491).
 *
 * A Teams account linked to a Console account sends its 1:1 messages to that account's own agent. When
 * the account is disabled or deleted, the gateway must stop doing that on the next message, and only
 * the Console knows the account changed, so it tells the gateway here.
 *
 * An Admin's change (Disable, Stop running work, Delete on the Users page) uses the Admin's own revoke
 * (DELETE /admin/teams/links/<id>, audited on the gateway as teams_link_revoked by that Admin). A person
 * deleting their own account unlinks as themselves (DELETE /user/teams/link). Either way the answer is
 * true only when the gateway confirmed it (200: the link is gone, or there was none; the gateway serves
 * both routes with Users' agents off too), or the gateway is from before #491 and has no Teams links (its
 * JSON 404). Anything else is false, and the caller treats the change as not finished.
 *
 * refreshTeamsLinkRole tells the gateway an account's new role after an Admin changes it, so the link's
 * default agent follows (best effort: the role only picks a default, never access).
 */
const { logger } = require('@librechat/data-schemas');
const { gatewayBase, gatewayRequest } = require('./gateway');

const TIMEOUT_MS = 15_000;

/**
 * @param {{ targetId: string, targetRole?: string, admin?: { id: string, role: string } }} input
 * @returns {Promise<boolean>}
 */
/** Whether this process can reach a gateway (its address and both credentials are set). */
function teamsGatewayConfigured() {
  return Boolean(
    gatewayBase() && process.env.MINDSTONE_GATEWAY_TOKEN && process.env.MINDSTONE_ADMIN_TOKEN,
  );
}

async function revokeTeamsLink({ targetId, targetRole, admin }) {
  // No gateway configured: the Console has no gateway that could hold a link.
  if (!teamsGatewayConfigured()) {
    return true;
  }
  const id = String(targetId);
  try {
    const response = admin
      ? await gatewayRequest({
          path: `/admin/teams/links/${encodeURIComponent(id)}`,
          method: 'DELETE',
          identity: { userId: String(admin.id), role: String(admin.role ?? '') },
          admin: true,
          signal: AbortSignal.timeout(TIMEOUT_MS),
        })
      : await gatewayRequest({
          path: '/user/teams/link',
          method: 'DELETE',
          identity: { userId: id, role: String(targetRole ?? '') },
          admin: true,
          signal: AbortSignal.timeout(TIMEOUT_MS),
        });
    if (response.status === 200) return true;
    // The gateway's 404 is JSON. Anything else is likely a gateway URL pointing at another server.
    if (response.status === 404 && /json/i.test(response.headers.get('content-type') ?? ''))
      return true;
    logger.error(`[mindstone] Teams link: the gateway answered ${response.status} to the revoke`);
    return false;
  } catch (error) {
    logger.error(
      '[mindstone] Teams link: the gateway could not be reached for the revoke',
      error?.message ?? error,
    );
    return false;
  }
}

/** After a role change: the gateway keeps the link's role at the role the Console signs (GET refreshes it). */
async function refreshTeamsLinkRole({ targetId, role }) {
  if (!teamsGatewayConfigured()) return true;
  try {
    const response = await gatewayRequest({
      path: '/user/teams/link',
      method: 'GET',
      identity: { userId: String(targetId), role: String(role ?? '') },
      admin: true,
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    return response.status === 200 || response.status === 404;
  } catch (error) {
    logger.warn(
      '[mindstone] Teams link: the role refresh could not reach the gateway',
      error?.message ?? error,
    );
    return false;
  }
}

module.exports = { revokeTeamsLink, refreshTeamsLinkRole, teamsGatewayConfigured };
