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
 * refreshTeamsLinkRole tells the gateway an account's new role after an Admin changes it. The link's role
 * picks its default agent, and it gates approval cards in Teams too (MindStone-Agent #786): a Teams sender
 * decides an approval card only while their link's role is admin AND they are on the Console's signed
 * Admin list (teamsAdmins.js). So a role change away from Admin must be confirmed, by the same rule as a
 * revoke, or the link revoked (routes/mindstoneUsers.js PATCH).
 */
const { logger } = require('@librechat/data-schemas');
const { gatewayBase, gatewayRequest } = require('./gateway');

const TIMEOUT_MS = 15_000;

/** Whether this process can reach a gateway (its address and both credentials are set). */
function teamsGatewayConfigured() {
  return Boolean(
    gatewayBase() && process.env.MINDSTONE_GATEWAY_TOKEN && process.env.MINDSTONE_ADMIN_TOKEN,
  );
}

/**
 * Whether the gateway confirmed a revoke or a role refresh: a 200, or its JSON 404 (no link, or a gateway
 * from before #491). A 404 that isn't JSON is likely a gateway URL pointing at another server.
 */
function confirmedByGateway(response) {
  if (response.status === 200) return true;
  return response.status === 404 && /json/i.test(response.headers.get('content-type') ?? '');
}

/**
 * @param {{ targetId: string, targetRole?: string, admin?: { id: string, role: string } }} input
 * @returns {Promise<boolean>}
 */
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
    if (confirmedByGateway(response)) return true;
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

/**
 * After a role change: the gateway keeps the link's role at the role the Console signs (GET refreshes it).
 * True only when the gateway confirmed it, as for a revoke.
 */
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
    if (confirmedByGateway(response)) return true;
    logger.warn(
      `[mindstone] Teams link: the gateway answered ${response.status} to the role refresh`,
    );
    return false;
  } catch (error) {
    logger.warn(
      '[mindstone] Teams link: the role refresh could not reach the gateway',
      error?.message ?? error,
    );
    return false;
  }
}

module.exports = { revokeTeamsLink, refreshTeamsLinkRole, teamsGatewayConfigured };
