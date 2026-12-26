/**
 * MindStone Console: the signed list of current Admins the gateway's Teams approval cards check
 * (MindStone-Agent #786).
 *
 * A Teams approval card decides an approval only for a sender whose link's role is admin AND who is on a
 * fresh list of the Console's current Admins. The Console pushes that list here: at boot, every 60 s, and
 * right after a change on the Console's own routes and scripts that can add or take away an Admin (a role
 * change, Disable, Enable, Delete, a ban, an OpenID sign-in that demotes). Anything else that ends an
 * Admin (a direct database edit, a capability taken from the Admin role) reaches Teams at the next push.
 *
 * The list holds, by id only, every account the Console's own approve and reject routes let decide
 * (`POST /api/mindstone/admin/approvals/<id>/approve|reject`, routes/mindstone.js: the router's
 * requireCapability(ACCESS_ADMIN) and requireMindStoneAdmin, then requireManage), so a Teams card decides
 * for exactly the people the Approvals page does:
 * - role SystemRoles.ADMIN (isMindStoneAdmin, admin.js);
 * - holding `access:admin` in their own tenant, and `manage:configs` with `platformOnly` (a tenant's
 *   account counts only by a grant to it directly, never by a role's), by the same `hasCapability`
 *   requireCapability runs (middleware/roles/capabilities.js). A change to that gate in
 *   routes/mindstone.js changes this list too: keep them the same;
 * - enabled (`disabledAt` null, as countOtherEnabledAdmins in users.js reads it) and not mid-deletion
 *   (jwtStrategy.js refuses an account whose `agentTriggerDeletionStartedAt` is set);
 * - not banned by its user id, by the rule checkBan applies (isUserBanned in middleware/checkBan.js: the
 *   ban cache and the ban log, LibreChat's only record of a ban).
 *
 * The request is `POST /admin/teams/admins` through gatewayRequest, as the Console itself
 * (CONSOLE_IDENTITY, `system: true`), with the admin credential and a `request`-scope signature, so the
 * signature binds this route and the body's bytes. The body is exactly
 * `{ purpose, sequence, issuedAt, admins }`. `sequence` comes from a counter in Mongo, raised atomically
 * ($inc) for each push, so it rises across processes and restarts; it is taken BEFORE the list is read,
 * so any list read before a change carries a lower sequence than a push started after it, and the
 * gateway, which keeps only a higher sequence, can never take the older list over the newer one.
 *
 * Which process pushes:
 * - the push at boot and every 60 s: only the cluster leader (isLeader(), as
 *   startCodeEnvironmentLifecycleReconciler does in packages/api/src/code/lifecycle.ts);
 * - the push after a change: the process that made the change, leader or not, right away. That is safe
 *   because the sequence is taken before the list is read (above): two processes pushing at once end with
 *   the gateway holding the list read later.
 * Without Redis, isLeader() is true in every worker, so every worker runs the 60 s push. That is safe for
 * the same reason (the sequence is shared, in Mongo); it only sends more pushes.
 *
 * The list is read from the primary with majority read concern (listTeamsAdmins), never a secondary: on a
 * replica set a secondary can lag behind a demotion that was just committed, and a list read from it would
 * carry a higher sequence than the push before it but an older view. A change the Console makes is written
 * with the connection's write concern (majority by default since MongoDB 5.0); a deployment that lowers
 * it below majority can have a push miss a change until the next one.
 *
 * In one process pushes never overlap: one asked for while another runs follows it, once. A push that
 * fails is logged without ids and the next push tries again. Without a gateway configured nothing is sent.
 */
const mongoose = require('mongoose');
const { SystemRoles } = require('librechat-data-provider');
const { isLeader } = require('@librechat/api');
const {
  logger,
  runAsSystem,
  tenantStorage,
  SystemCapabilities,
} = require('@librechat/data-schemas');
const { CONSOLE_IDENTITY, gatewayRequest } = require('./gateway');
const { teamsGatewayConfigured } = require('./teamsLinks');

/**
 * The checks the list makes, loaded on first use: this module is required by the sign-in strategy, the
 * account controller and the CLI scripts, and loading the middleware (and the models) with them would
 * tie their load order to the capability and ban middleware's.
 */
function listDependencies() {
  return {
    hasCapability: require('~/server/middleware/roles/capabilities').hasCapability,
    isUserBanned: require('~/server/middleware/checkBan').isUserBanned,
  };
}

const PURPOSE = 'mindstone.teams.admins.v1';
const PATH = '/admin/teams/admins';
const PUSH_INTERVAL_MS = 60_000;
const TIMEOUT_MS = 15_000;
/** One document per counter, `{ _id, sequence }`. */
const COUNTERS_COLLECTION = 'mindstonecounters';
const SEQUENCE_ID = 'teams-admins-sequence';

/** Runs `fn` in the account's own tenant, as a request of theirs would, or as the system without one. */
function inAccountTenant(tenantId, fn) {
  return tenantId ? tenantStorage.run({ tenantId }, fn) : runAsSystem(fn);
}

/** The ids of the Console's current Admins, sorted. Throws when any check can't be made. */
async function listTeamsAdmins() {
  const { hasCapability, isUserBanned } = listDependencies();
  // From the primary, with majority read concern, never a secondary (see the top of this file): the read
  // must see the change the push follows, or a higher sequence could carry an older view.
  const candidates = await runAsSystem(() =>
    mongoose.models.User.find({
      role: SystemRoles.ADMIN,
      disabledAt: null,
      agentTriggerDeletionStartedAt: null,
    })
      .select('_id role tenantId idOnTheSource')
      .read('primary')
      .readConcern('majority')
      .lean(),
  );
  const admins = [];
  for (const user of candidates) {
    const id = user._id.toString();
    // The exact role again: the query matched it, and a later change to the query must not loosen it.
    if (user.role !== SystemRoles.ADMIN) continue;
    if (await isUserBanned(id)) continue;
    const subject = {
      id,
      role: user.role,
      tenantId: user.tenantId,
      idOnTheSource: user.idOnTheSource ?? null,
    };
    // The approve route's gate (routes/mindstone.js): access:admin, then manage:configs platform-only.
    const capable = await inAccountTenant(user.tenantId, () =>
      hasCapability(subject, SystemCapabilities.ACCESS_ADMIN),
    );
    if (capable !== true) continue;
    const manages = await inAccountTenant(user.tenantId, () =>
      hasCapability(subject, SystemCapabilities.MANAGE_CONFIGS, { platformOnly: true }),
    );
    if (manages === true) admins.push(id);
  }
  return admins.sort();
}

/** The next sequence: raised atomically in Mongo, so it rises across processes and restarts. */
async function nextSequence() {
  const doc = await mongoose.connection
    .collection(COUNTERS_COLLECTION)
    .findOneAndUpdate(
      { _id: SEQUENCE_ID },
      { $inc: { sequence: 1 } },
      { upsert: true, returnDocument: 'after', includeResultMetadata: false },
    );
  const sequence = doc?.sequence;
  if (!Number.isSafeInteger(sequence) || sequence < 1) {
    throw new Error('the Teams Admin list sequence is not a positive integer');
  }
  return sequence;
}

/** The gateway's refusal code, when its answer is JSON with a short one; never anything else from it. */
async function refusalCode(response) {
  try {
    const json = await response.json();
    return typeof json?.code === 'string' && /^[a-z0-9_]{1,64}$/.test(json.code) ? json.code : '';
  } catch {
    return '';
  }
}

/** Whether the "no such route" warning has been logged since the last push the gateway took. */
let warnedUnsupported = false;

/**
 * Sends the list once. Resolves to 'pushed', 'skipped' (no gateway configured, or `requireLeader` and
 * not the leader), 'unsupported' (a gateway from before #786: its JSON 404) or 'failed' (logged without
 * ids); never rejects. `requireLeader: true` is for the push at boot and every 60 s; a push after a
 * change (requestTeamsAdminsPush, and the CLI scripts, which run outside the cluster) passes false.
 *
 * @param {{ requireLeader?: boolean }} [options]
 * @returns {Promise<'pushed' | 'skipped' | 'unsupported' | 'failed'>}
 */
async function pushTeamsAdmins({ requireLeader = true } = {}) {
  try {
    if (!teamsGatewayConfigured()) return 'skipped';
    if (requireLeader && !(await isLeader())) return 'skipped';
    const sequence = await nextSequence();
    const admins = await listTeamsAdmins();
    const body = JSON.stringify({
      purpose: PURPOSE,
      sequence,
      issuedAt: new Date().toISOString(),
      admins,
    });
    const response = await gatewayRequest({
      path: PATH,
      method: 'POST',
      identity: CONSOLE_IDENTITY,
      system: true,
      admin: true,
      contentType: 'application/json',
      body,
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (response.status === 200) {
      warnedUnsupported = false;
      return 'pushed';
    }
    // A gateway from before MindStone-Agent #786 has no such route (its 404 is JSON) and no Teams cards
    // that read a list: said once, not every minute, until a push is taken.
    if (response.status === 404 && /json/i.test(response.headers.get('content-type') ?? '')) {
      if (!warnedUnsupported) {
        warnedUnsupported = true;
        logger.warn(
          '[mindstone] Teams Admin list: the gateway has no /admin/teams/admins route (it is from before MindStone-Agent #786); the Console keeps trying',
        );
      }
      return 'unsupported';
    }
    const code = await refusalCode(response);
    logger.error(
      `[mindstone] Teams Admin list: the gateway answered ${response.status}${code ? ` (${code})` : ''}; the next push tries again`,
    );
    return 'failed';
  } catch (error) {
    logger.error(
      '[mindstone] Teams Admin list: the push failed; the next push tries again',
      error?.message ?? error,
    );
    return 'failed';
  }
}

let inFlight = null;
/** The push asked for while one runs: { promise, tick }, where tick stays true only if every ask was one. */
let queued = null;

/**
 * Asks for a push now. After a change (the default) this process pushes, leader or not; `tick: true` is
 * the push at boot and every 60 s, which only the leader sends. One already running finishes first, and
 * every ask made meanwhile shares the one push that follows it (a change's ask among them makes it a
 * change's push), so this process's pushes never overlap and none is lost. Resolves when the push that
 * covers this ask has finished; never rejects. Callers that answer a person don't wait for it.
 *
 * @param {{ tick?: boolean }} [options]
 * @returns {Promise<'pushed' | 'skipped' | 'unsupported' | 'failed'>}
 */
function requestTeamsAdminsPush({ tick = false } = {}) {
  if (!inFlight) {
    inFlight = pushTeamsAdmins({ requireLeader: tick }).finally(() => {
      inFlight = null;
    });
    return inFlight;
  }
  if (!queued) {
    const ask = { tick };
    ask.promise = inFlight.then(() => {
      queued = null;
      return requestTeamsAdminsPush({ tick: ask.tick });
    });
    queued = ask;
  } else if (!tick) {
    queued.tick = false;
  }
  return queued.promise;
}

let timer = null;

/** At boot: a push now, then one every 60 s on an unref'd timer, both on the leader only. Called once by each server entry. */
function startTeamsAdminsSender() {
  if (timer) return;
  const tick = () => requestTeamsAdminsPush({ tick: true });
  tick();
  timer = setInterval(tick, PUSH_INTERVAL_MS);
  timer.unref();
}

/** For tests: stop the timer and forget any push state. */
function stopTeamsAdminsSender() {
  if (timer) clearInterval(timer);
  timer = null;
  inFlight = null;
  queued = null;
  warnedUnsupported = false;
}

module.exports = {
  PURPOSE,
  PUSH_INTERVAL_MS,
  COUNTERS_COLLECTION,
  SEQUENCE_ID,
  listTeamsAdmins,
  nextSequence,
  pushTeamsAdmins,
  requestTeamsAdminsPush,
  startTeamsAdminsSender,
  stopTeamsAdminsSender,
};
