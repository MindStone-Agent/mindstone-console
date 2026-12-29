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
 * JSON 404). Anything else is false, the admin API's own 404 included, and the caller treats the change as
 * not finished.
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

/**
 * How long a person's own Teams link route (routes/mindstoneTeams.js: the link code, the link's agent,
 * reading and removing it) waits on the gateway. A link code request that passed the ban check can reach
 * the gateway up to this long after it, so a ban's revoke queue keeps each record past it
 * (teamsLinkRevokes.js SETTLE_MS).
 */
const LINK_ROUTE_TIMEOUT_MS = 15_000;

/** Whether this process can reach a gateway (its address and both credentials are set). */
function teamsGatewayConfigured() {
  return Boolean(
    gatewayBase() && process.env.MINDSTONE_GATEWAY_TOKEN && process.env.MINDSTONE_ADMIN_TOKEN,
  );
}

/**
 * The error a gateway answers, in a JSON 404, when its admin API isn't enabled (MindStone-Agent
 * admin-api.ts, the same text since #38). That gate answers before any route, so it says nothing about a
 * link.
 */
const ADMIN_API_NOT_ENABLED = 'the admin API is not enabled on this gateway';

/**
 * Whether the gateway confirmed a revoke or a role refresh: a 200, or its JSON 404 (no link, or a gateway
 * from before #491). A 404 that isn't JSON is likely a gateway URL pointing at another server, and the
 * admin API's own 404 (a gateway without its admin API enabled) didn't reach the link, so neither counts.
 * A JSON 404 whose body can't be read counts as not confirmed: it could be either.
 */
async function confirmedByGateway(response) {
  if (response.status === 200) return true;
  if (response.status !== 404 || !/json/i.test(response.headers.get('content-type') ?? '')) {
    return false;
  }
  let text;
  try {
    text = await response.text();
  } catch {
    return false;
  }
  let body;
  try {
    body = JSON.parse(text);
  } catch {
    return true;
  }
  return body?.error !== ADMIN_API_NOT_ENABLED;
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
    if (await confirmedByGateway(response)) return true;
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
    if (await confirmedByGateway(response)) return true;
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

module.exports = {
  LINK_ROUTE_TIMEOUT_MS,
  revokeTeamsLink,
  refreshTeamsLinkRole,
  teamsGatewayConfigured,
};
