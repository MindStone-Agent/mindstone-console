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
 * true only when the gateway confirmed it, and false otherwise: the caller then treats the change as not
 * finished. A 200 confirms it (the link is gone, or there was none; the gateway serves both routes with
 * Users' agents off too). Any other answer is decided by which gateway gave it (confirmedByGateway).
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
 * The first MindStone-Agent version whose /admin and /user error answers carry a machine `code`
 * (MindStone-Agent #845). Named as the minimum in MINDSTONE.md.
 */
const MIN_GATEWAY_WITH_CODES = '0.3.24-beta';

/** How long the gateway's GET /health may take when an answer needs it. */
const HEALTH_TIMEOUT_MS = 5_000;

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
 * A MindStone-Agent version (`0.3.24-beta`): its three numbers and its pre-release parts, or null. Build metadata
 * (`+abc123`) is allowed and, as SemVer says, doesn't change the version's rank.
 */
function parseGatewayVersion(text) {
  // SemVer's own form: numbers without leading zeros, and pre-release parts that are not empty (a numeric part
  // without leading zeros either).
  const NUMBER = '(0|[1-9]\\d{0,8})';
  const PART = '(?:0|[1-9]\\d{0,8}|\\d*[A-Za-z-][0-9A-Za-z-]*)';
  const match = new RegExp(
    `^${NUMBER}\\.${NUMBER}\\.${NUMBER}(?:-(${PART}(?:\\.${PART}){0,15}))?(?:\\+[0-9A-Za-z-]+(?:\\.[0-9A-Za-z-]+){0,15})?$`,
  ).exec(typeof text === 'string' && text.length <= 128 ? text : '');
  if (!match) {
    return null;
  }
  return {
    numbers: [Number(match[1]), Number(match[2]), Number(match[3])],
    pre: match[4] === undefined ? [] : match[4].split('.'),
  };
}

/** Whether version `a` is at or above version `b`, by SemVer precedence (a release is above its pre-releases). */
function versionAtLeast(a, b) {
  for (let i = 0; i < 3; i += 1) {
    if (a.numbers[i] !== b.numbers[i]) {
      return a.numbers[i] > b.numbers[i];
    }
  }
  if (a.pre.length === 0 || b.pre.length === 0) {
    return a.pre.length === 0;
  }
  for (let i = 0; i < Math.max(a.pre.length, b.pre.length); i += 1) {
    if (a.pre[i] === undefined || b.pre[i] === undefined) {
      return b.pre[i] === undefined;
    }
    if (a.pre[i] === b.pre[i]) {
      continue;
    }
    const an = /^\d+$/.test(a.pre[i]);
    const bn = /^\d+$/.test(b.pre[i]);
    if (an && bn) {
      return Number(a.pre[i]) > Number(b.pre[i]);
    }
    if (an !== bn) {
      return bn;
    }
    return a.pre[i] > b.pre[i];
  }
  return true;
}

/**
 * Which gateway answered, from its GET /health (no credentials sent; redirects never followed): 'coded'
 * for the MindStone-Agent gateway at or above MIN_GATEWAY_WITH_CODES, 'older' for one below it (or one
 * whose version can't be read), and 'unknown' when /health doesn't answer, or answers as something else
 * (a proxy or another server at the gateway's address). Read for each answer that isn't a 200, so a
 * gateway upgraded or downgraded between two answers is judged by what it is now.
 */
async function gatewayKind() {
  let body;
  try {
    const response = await fetch(`${gatewayBase()}/health`, {
      redirect: 'error',
      signal: AbortSignal.timeout(HEALTH_TIMEOUT_MS),
    });
    if (response.status !== 200) {
      await response.body?.cancel().catch(() => undefined);
      return 'unknown';
    }
    body = JSON.parse(await response.text());
  } catch {
    return 'unknown';
  }
  if (body?.service !== 'mindstone-agent-gateway') {
    return 'unknown';
  }
  const version = parseGatewayVersion(body.version);
  const minimum = parseGatewayVersion(MIN_GATEWAY_WITH_CODES);
  return version && versionAtLeast(version, minimum) ? 'coded' : 'older';
}

/**
 * The rule for a gateway older than MIN_GATEWAY_WITH_CODES, whose answers carry no code: a JSON 404
 * confirms (no link, or a gateway from before #491, which has no Teams links), except the admin API's own
 * 404 (a gateway without its admin API enabled), which didn't reach the link. A 404 that isn't JSON is
 * likely a gateway URL pointing at another server, and a JSON 404 whose body can't be read could be
 * either, so neither confirms.
 */
async function confirmedByOlderGateway(response) {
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
  // An older gateway's 404s on these routes carry no `code`; one that does came from a gateway that sends codes
  // (judged older only because its version couldn't be read, or it changed since /health was read), whose coded
  // 404s don't reach a link.
  if (typeof body?.code === 'string') {
    return false;
  }
  return body?.error !== ADMIN_API_NOT_ENABLED;
}

/**
 * Whether the gateway confirmed a revoke or a role refresh. A 200 confirms it. Any other answer is decided
 * by which gateway gave it (gatewayKind): from a gateway at or above MIN_GATEWAY_WITH_CODES nothing else
 * confirms, since its 404s say by their code whether they reached a link (`admin_api_disabled`,
 * `user_api_disabled` and `endpoint_not_found` don't); from an older gateway, its own rule
 * (confirmedByOlderGateway); and when /health doesn't answer as the gateway, nothing confirms.
 */
async function confirmedByGateway(response) {
  if (response.status === 200) {
    return true;
  }
  const kind = await gatewayKind();
  if (kind === 'older') {
    return confirmedByOlderGateway(response);
  }
  // The answer's body isn't read: let its connection go.
  await response.body?.cancel().catch(() => undefined);
  return false;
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
  MIN_GATEWAY_WITH_CODES,
  revokeTeamsLink,
  refreshTeamsLinkRole,
  teamsGatewayConfigured,
};
