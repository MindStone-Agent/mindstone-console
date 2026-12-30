#!/usr/bin/env node
/**
 * Mutation check for the Teams link and bans (Teams link: honor account bans):
 * - a banned account, or a request from a banned address, gets no Teams link code and can't change its
 *   link's agent; a ban store that can't be read refuses; with BAN_VIOLATIONS off the store isn't read;
 *   reading and removing the link stay open (routes/mindstoneTeams.js);
 * - a ban ends the account's Teams link through a queue that keeps a revoke the gateway hasn't confirmed,
 *   through gateway downtime and a Console restart, sends it once more after the settle window (a code asked
 *   for just before the ban), removes a record only as it was read, drops it once the ban has ended, never
 *   holds up the ban's own request, and logs what is waiting without naming an account
 *   (api/cache/banViolation.js, services/MindStone/teamsLinkRevokes.js);
 * - a gateway without its admin API enabled confirms no Teams link change, for each caller: the ban's
 *   revoke, Disable, Delete and a move away from Admin (services/MindStone/teamsLinks.js);
 * - which gateway answered decides what a Teams link answer that isn't a 200 means (Console #419): the
 *   gateway's GET /health, read for each such answer with no credentials and no redirect followed. From a
 *   gateway at or above 0.3.24-beta (SemVer precedence) nothing but a 200 confirms, for each caller (the
 *   ban's revoke, Disable, Stop running work, Delete, a move away from Admin, the ban-user and delete-user
 *   scripts, an OpenID demotion and a person deleting their own account); an older gateway keeps the older
 *   rule; a /health that doesn't answer as the gateway (a proxy, another server, a timeout) confirms nothing;
 * - the ban-user script records the ban under the account's id as a string, and exits non-zero when the
 *   ban can't be written (config/ban-user.js, banViolation's answer);
 * - the ban-user script decides its ban at any configured BAN_INTERVAL (banViolation's own interval), exits
 *   non-zero with bans on whenever no ban was written, and ends with one line saying what was done.
 *
 * Each mutant breaks one part in the real code; a test named for it must then fail on an assertion. A mutant
 * counts as killed only when all of this holds:
 * - its text is found exactly once in its file and replaced (otherwise the mutant is stale: FAIL);
 * - it parses (`node --check`; every file here is .js);
 * - one of its named tests fails with an assertion (jest's matcher result), in a suite that ran; a suite that
 *   failed to run, or a test that died on an error, is NOT a kill;
 * - the same named tests pass on the unmutated code (the control run, done first, once per spec).
 * With --real-gateway, the mutants that name real-gateway rows are also run against
 * scripts/mindstone-teams-link-bans-real-gateway.mjs (E2E_MSA_DIR set, as that script needs): its control
 * run must pass every row, and each such mutant must turn one of its named rows into `FAIL <row>: <what>`,
 * with the failure the mutant is expected to cause in <what> (another failure of the row is not a kill). A
 * mutant with real-gateway rows only (the startup wiring, the timer) runs only then.
 * Every file is restored after its mutant, and also when the run stops early: on SIGINT (Ctrl-C) or SIGTERM,
 * on a thrown error, or on any other exit. The api workspace's specs load @librechat/api from
 * packages/api/dist: build it first (`npm run build:api`).
 *
 *   node scripts/mindstone-teams-link-bans-mutation.mjs                    # every jest mutant
 *   node scripts/mindstone-teams-link-bans-mutation.mjs --only MB1,MR3     # mutants with these ids (or names containing them)
 *   node scripts/mindstone-teams-link-bans-mutation.mjs --real-gateway     # and the real-gateway rows
 *   node scripts/mindstone-teams-link-bans-mutation.mjs --anchors          # only check each mutant's text is found once
 * A filter that matches no mutant fails (exit 1), so a typo can't pass as "all killed".
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const ROUTES = 'api/server/routes/mindstoneTeams.js';
const CHECK_BAN = 'api/server/middleware/checkBan.js';
const BAN = 'api/cache/banViolation.js';
const QUEUE = 'api/server/services/MindStone/teamsLinkRevokes.js';
const LINKS = 'api/server/services/MindStone/teamsLinks.js';
const USERS_ROUTE = 'api/server/routes/mindstoneUsers.js';
const SERVER = 'api/server/index.js';
const ROUTE_SPEC = {
  cwd: join(ROOT, 'api'),
  spec: 'server/routes/__tests__/mindstoneTeams.accountBan.spec.js',
};
const QUEUE_SPEC = {
  cwd: join(ROOT, 'api'),
  spec: 'server/services/MindStone/__tests__/teamsLinkRevokes.spec.js',
};
const TEAMS_SPEC = {
  cwd: join(ROOT, 'api'),
  spec: 'server/routes/__tests__/mindstoneTeams.spec.js',
};
const BAN_USER = 'config/ban-user.js';
const BAN_USER_SPEC = {
  cwd: join(ROOT, 'config'),
  spec: '__tests__/ban-user.banStore.spec.js',
};
const BAN_USER_MOCKED_SPEC = {
  cwd: join(ROOT, 'config'),
  spec: '__tests__/ban-user.spec.js',
};
const BAN_USER_INTERVAL_SPEC = {
  cwd: join(ROOT, 'config'),
  spec: '__tests__/ban-user.banInterval.spec.js',
};
const BAN_SPEC = {
  cwd: join(ROOT, 'api'),
  spec: 'cache/banViolation.spec.js',
};
const USERS_SPEC = {
  cwd: join(ROOT, 'api'),
  spec: 'server/routes/__tests__/mindstoneUsers.spec.js',
};
const DELETE_USER_SPEC = {
  cwd: join(ROOT, 'config'),
  spec: '__tests__/delete-user.spec.js',
};
const OPENID_SPEC = {
  cwd: join(ROOT, 'api'),
  spec: 'strategies/openidStrategy.spec.js',
};
const SELF_DELETE_SPEC = {
  cwd: join(ROOT, 'api'),
  spec: 'server/controllers/__tests__/deleteUser.spec.js',
};
const REAL_GATEWAY = join(ROOT, 'scripts', 'mindstone-teams-link-bans-real-gateway.mjs');

const R = 'Teams link routes and bans (Teams link: honor account bans)';
const Q = 'a ban ends the Teams link (Teams link: honor account bans)';
const TB1 = `${R} TB1: a banned account gets no link code: checkBan refuses, and the gateway is not asked`;
const TB7 = `${R} TB7: a banned account can't change its link's agent: checkBan refuses, and the gateway is not asked`;
const TB2 = `${R} TB2: a request from a banned address gets no link code and changes no agent, for an account with no ban`;
const TB3 = `${R} TB3: a ban store that can't be read refuses the code and the agent change: the error controller's answer, nothing logged from the store`;
const TB4 = `${R} TB4: an account and address with no ban get a code and change the agent, each one gateway request`;
const TB5 = `${R} TB5: with BAN_VIOLATIONS off, a ban store that would fail is not read, and a code is issued`;
const TB6 = `${R} TB6: a banned account still reads and removes its link: each reaches its gateway route`;
const TR1 = `${Q} TR1: a banned account loses its Teams link at the ban: the account's own revoke, signed, and nothing left queued`;
const TR2 = `${Q} TR2: no ban stored, no revoke: below the threshold, a soft ban, and BAN_VIOLATIONS off`;
const TR3 = `${Q} TR3: a banned account loses its Teams link through gateway downtime: the revoke waits, and a later pass sends it`;
const TR4 = `${Q} TR4: an answer that isn't a confirmation keeps the revoke queued: a 503 and a 404 without JSON`;
const TR5 = `${Q} TR5: a banned account loses its Teams link through a Console restart: the new process sends the queued revoke at startup`;
const TR6 = `${Q} TR6: a queued revoke whose ban has ended is dropped unsent`;
const TR7 = `${Q} TR7: the ban's own request doesn't wait for the gateway`;
const TR8 = `${Q} TR8: a queue that can't be written doesn't fail the ban: the revoke is tried once at once, and the failure is logged by kind`;
const TRV = `${Q} TRV: a pass that leaves revokes waiting logs how many and how long the oldest has waited, never an account`;
const TR9 = `${R} TR9: a link code asked for just before the ban, and issued after its first revoke is confirmed, is ended by a later revoke`;
const TR10 = `${Q} TR10: a record queued again while its revoke is on its way stays for the new ban: removed only as it was read`;
const TR11 = `${Q} TR11: a gateway without its admin API enabled confirms no revoke: it stays queued, and is counted as waiting`;
const TR12 = `${Q} TR12: a revoke confirmed after the link routes' gateway timeout, but inside the 20 s settle window, is kept and sent again`;
const BU = 'the ban-user CLI and the ban store (BAN_VIOLATIONS on)';
const TU1 = `${BU} TU1: an account whose id is an ObjectId gets a ban record keyed by its id as a string, and a ban check on it then refuses`;
const TU2 = `${BU} TU2: a ban the store can't write ends the script non-zero, saying the ban wasn't recorded`;
const BI = 'the ban-user CLI at each BAN_INTERVAL (BAN_VIOLATIONS on)';
const BI3 = `${BI} BI3: BAN_INTERVAL 21: the ban is written, the account refused, its sessions removed, and the script says so and exits 0`;
const BI4 = `${BI} BI4: BAN_INTERVAL 100: the ban is written, the account refused, its sessions removed, and the script says so and exits 0`;
const BUM = 'Ban user CLI and the Teams link (MindStone-Agent #786)';
const BI6 = `${BUM} BI6: with bans on, a ban that was not decided says so plainly, still removes the Teams link, and exits non-zero`;
const BI7 = `${BUM} BI7: a written ban whose Teams link the gateway confirmed removed ends with one line saying both, and exits 0`;
const BI8 = `${BUM} BI8: with bans off, the last line says plainly that no ban was recorded because bans are off, and the script exits 0`;
const DR1 =
  "banViolation DR1: answers 'written' once the account's ban is written, 'failed' when that write fails, and nothing when it bans no one";
const DR2 =
  'Ban user CLI and the Teams link (MindStone-Agent #786) DR2: a ban that could not be recorded still removes the Teams link and pushes the list, then exits non-zero';
const TL1 =
  "the Teams link routes (MindStone-Agent #491) TL1: every link route waits on the gateway for LINK_ROUTE_TIMEOUT_MS, the wait the ban's revoke queue is sized from";
const TF5 =
  'the revoke (MindStone-Agent #491) TF5: from an older gateway, a 404 from the admin API itself or one that carries a code confirms nothing; a JSON 404 without one confirms (the revoke, both ways, and the role refresh)';
const TF5B =
  'the revoke (MindStone-Agent #491) TF5b: a JSON 404 whose body never arrives whole confirms nothing (the revoke, both ways, and the role refresh)';
const U =
  'Users routes (console #160) a gateway without its admin API enabled confirms no Teams link change';
const TF5_DISABLE = `${U} TF5-disable: a Disable is left unconfirmed, as for any revoke the gateway does not confirm`;
const TF5_DELETE = `${U} TF5-delete: a Delete deletes nothing, as for any revoke the gateway does not confirm`;
const TF5_ROLE = `${U} TF5-role: a move away from Admin answers 502, as when neither the refresh nor the revoke is confirmed`;
const W = 'which gateway answered (Console #419)';
const TC1 = `${W} TC1: a 200 confirms without reading /health; from a gateway that sends codes, a 200 with removed: 0 (the revoke, both ways) or linked: false (the role refresh) is done`;
const TC2 = `${W} TC2: from a gateway that sends codes (0.3.24-beta), nothing but a 200 confirms: a 404 with no code, endpoint_not_found, user_api_disabled, admin_api_disabled, not_found or not_linked is not done (the revoke, both ways, and the role refresh)`;
const TC3 = `${W} TC3: /health is read for each answer that is not a 200, as a plain GET with no credentials and no identity`;
const TC4 = `${W} TC4: a /health that doesn't answer as the gateway (a proxy or another server) confirms nothing, not even the JSON 404 an older gateway's /health would confirm`;
const TC5 = `${W} TC5: a /health that doesn't answer within 5 s, or whose connection drops, confirms nothing`;
const TC6 = `${W} TC6: a /health that redirects is not followed, so the gateway is not identified and nothing confirms`;
const TC7 = `${W} TC7: an older gateway (0.3.22-beta, 0.3.23-beta, 0.3.24-alpha) keeps the older rule: its JSON 404 confirms, the admin API's own 404 and a 404 that isn't JSON don't`;
const TC8 = `${W} TC8: a version at or above 0.3.24-beta by SemVer precedence sends codes; one below it, or one that is not a plain version, is older`;
const TC9 = `${W} TC9: a gateway upgraded between two answers is judged by what it is at each: the same JSON 404 is confirmed from 0.3.23-beta, then not from 0.3.24-beta`;
const TC10 = `${W} TC10: a gateway downgraded between two answers is judged by what it is at each: the same JSON 404 is not confirmed from 0.3.24-beta, then confirmed from 0.3.23-beta`;
const TC11 = `${W} TC11: from a gateway judged older (an older version, or one it cannot read), a JSON 404 that carries a code is not confirmed; the same 404 without one is`;
const TC12 = `${W} TC12: a version not in SemVer form (a number with a leading zero, an empty or leading-zero pre-release part) is read as older`;
const UC =
  'Users routes (console #160) a gateway that sends codes (0.3.24-beta) confirms a Teams link change only with a 200 (Console #419)';
const TC_DISABLE = `${UC} TC-disable: a Disable whose revoke gets a 404 (no code, endpoint_not_found, user_api_disabled, admin_api_disabled) is left unconfirmed`;
const TC_STOP = `${UC} TC-stop: Stop running work whose revoke gets a 404 (no code, endpoint_not_found, user_api_disabled, admin_api_disabled) is left unconfirmed`;
const TC_DELETE = `${UC} TC-delete: a Delete whose revoke gets a 404 (no code, endpoint_not_found, user_api_disabled, admin_api_disabled) deletes nothing`;
const TC_ROLE = `${UC} TC-role: a move away from Admin whose refresh and revoke get a 404 (no code, endpoint_not_found, user_api_disabled, admin_api_disabled) answers 502`;
const TC_ROLE_OFF = `${UC} TC-role-off: with Users' agents off, a move away from Admin whose refresh gets user_api_disabled ends the link with the Admin's revoke, and the change is done`;
const TR13 = `${Q} TR13: a gateway that sends codes (0.3.24-beta) confirms a ban's revoke only with a 200: a 404 with no code, endpoint_not_found, user_api_disabled or admin_api_disabled keeps it queued, and a 200 with removed: 0 removes it`;
const TR14 = `${R} TR14: a ban's revoke that a gateway that sends codes (0.3.24-beta) answers with a 404 stays queued, past the settle window; its 200 with removed: 0 ends it`;
const WIRE = 'on the wire, against a gateway that sends codes (Console #419)';
const TC_BAN_USER = `${BUM} ${WIRE} TC-ban-user: a revoke the gateway answers with a 404 (no code, endpoint_not_found, user_api_disabled, admin_api_disabled) leaves the link: the script says it couldn't be removed and exits non-zero`;
const TC_DELETE_USER = `Delete user CLI the account's Teams link (MindStone-Agent #491) ${WIRE} TC-delete-user: a revoke the gateway answers with a 404 (no code, endpoint_not_found, user_api_disabled, admin_api_disabled) deletes nothing and exits non-zero`;
const TC_OPENID = `setupOpenId an Admin demoted at sign-in, and Teams (MindStone-Agent #786) ${WIRE} TC-openid: a demotion at sign-in whose revoke gets a 404 (no code, endpoint_not_found, user_api_disabled, admin_api_disabled) is logged as not confirmed`;
const TC_SELF_DELETE = `deleteUserController - ${WIRE} TC-self-delete: a person deleting their own account, whose unlink gets a 404 (no code, endpoint_not_found, user_api_disabled, admin_api_disabled), deletes nothing and records nothing`;

/** The rule as it was before a gateway without its admin API enabled was told apart: any JSON 404 confirms. */
const ANY_JSON_404 =
  "response.status === 200 || (response.status === 404 && /json/i.test(response.headers.get('content-type') ?? ''))";
const REVOKE_SITE = '    if (await confirmedByGateway(response)) return true;\n    logger.error(';
const REFRESH_SITE = '    if (await confirmedByGateway(response)) return true;\n    logger.warn(';
/** Where confirmedByGateway hands an answer that isn't a 200 to the older gateway's rule. */
const OLDER_RULE = "  if (kind === 'older') {\n    return confirmedByOlderGateway(response);";
/** The coded gateway judged by the older gateway's rule (its error text): what the codes replace. */
const TEXT_MATCHING = "  if (kind !== 'unknown') {\n    return confirmedByOlderGateway(response);";
/** confirmedByGateway's 200, before /health is read. */
const TWO_HUNDRED_FIRST =
  '  if (response.status === 200) {\n    return true;\n  }\n  const kind = await gatewayKind();';

const LINK_CODE = "router.post('/link-code', checkBan, (req, res) =>";

/** Each mutant: one exact replacement, the spec that must kill it and its tests, and any real-gateway rows. */
const MUTANTS = [
  {
    id: 'MB1',
    name: 'the link code route reads no ban',
    file: ROUTES,
    find: LINK_CODE,
    replace: "router.post('/link-code', (req, res) =>",
    run: ROUTE_SPEC,
    kills: [TB1],
    real: [{ row: 'RG-B2', says: "code, agent change, the banned address's code, read: [200," }],
  },
  {
    id: 'MB7',
    name: 'the agent change reads no ban',
    file: ROUTES,
    find: "router.put('/link', checkBan, (req, res) => {",
    replace: "router.put('/link', (req, res) => {",
    run: ROUTE_SPEC,
    kills: [TB7],
  },
  {
    id: 'MB2',
    name: "the link code route reads the account's ban only, not the address's",
    file: ROUTES,
    find: LINK_CODE,
    replace:
      "router.post('/link-code', require('~/server/middleware/refuseBannedAccount'), (req, res) =>",
    run: ROUTE_SPEC,
    kills: [TB2],
  },
  {
    id: 'MB3',
    name: "the link code route goes on when the ban store can't be read",
    file: ROUTES,
    find: LINK_CODE,
    replace:
      "router.post('/link-code', (req, res, next) => checkBan(req, res, () => next()), (req, res) =>",
    run: ROUTE_SPEC,
    kills: [TB3],
  },
  {
    id: 'MB4',
    name: 'the link code route refuses everyone',
    file: ROUTES,
    find: LINK_CODE,
    replace:
      "router.post('/link-code', (req, res) => res.status(403).json({ message: 'refused' }), (req, res) =>",
    run: ROUTE_SPEC,
    kills: [TB4],
  },
  {
    id: 'MB5',
    name: 'the ban check reads the store with BAN_VIOLATIONS off',
    file: CHECK_BAN,
    find: '    if (!isEnabled(BAN_VIOLATIONS)) {\n      return next();\n    }\n',
    replace: '',
    run: ROUTE_SPEC,
    kills: [TB5],
  },
  {
    id: 'MB6',
    name: 'every Teams link route reads the ban, reading and removing the link too',
    file: ROUTES,
    find: 'router.use(mindStoneUserLimiter);\n',
    replace: 'router.use(mindStoneUserLimiter);\nrouter.use(checkBan);\n',
    run: ROUTE_SPEC,
    kills: [TB6],
  },
  {
    id: 'MR1',
    name: "a ban doesn't queue the Teams link revoke",
    file: BAN,
    find: '    await queueTeamsLinkRevoke({\n      userId: user_id,',
    replace: '    void ({\n      userId: user_id,',
    run: QUEUE_SPEC,
    kills: [TR1],
    real: [{ row: 'RG-B1', says: 'u is still linked 10 s after the ban' }],
  },
  {
    id: 'MR2',
    name: 'the revoke is queued before the threshold and duration checks',
    file: BAN,
    find: '  const { type, user_id, prev_count, violation_count } = errorMessage;\n',
    replace:
      "  const { type, user_id, prev_count, violation_count } = errorMessage;\n  await queueTeamsLinkRevoke({ userId: user_id, reason: 'ban', role: req.user?.role, endsAt: Date.now() + 60000 });\n",
    run: QUEUE_SPEC,
    kills: [TR2],
  },
  {
    id: 'MR3',
    name: "a revoke the gateway didn't confirm is removed from the queue anyway",
    file: QUEUE,
    find: '    if (await revokeTeamsLink({ targetId: record.userId, targetRole: record.role })) {',
    replace:
      '    if ((await revokeTeamsLink({ targetId: record.userId, targetRole: record.role })) || true) {',
    run: QUEUE_SPEC,
    kills: [TR3],
  },
  {
    id: 'MR4',
    name: "any answer from the gateway counts as the revoke's confirmation",
    file: LINKS,
    // The revoke's confirmation rule, confirmedByGateway (shared with the role refresh since MindStone-Agent #786).
    find: TWO_HUNDRED_FIRST,
    replace:
      '  if (response.status < 600) {\n    return true;\n  }\n  const kind = await gatewayKind();',
    run: QUEUE_SPEC,
    kills: [TR4],
  },
  {
    id: 'MR5',
    name: 'no pass at startup: the first one waits for the timer',
    file: QUEUE,
    find: '  void drainLogged();\n  timer = setInterval(drainLogged, DRAIN_INTERVAL_MS);',
    replace: '  timer = setInterval(drainLogged, DRAIN_INTERVAL_MS);',
    run: QUEUE_SPEC,
    kills: [TR5],
  },
  {
    id: 'MR6',
    name: 'a queued revoke is sent after its ban has ended',
    file: QUEUE,
    find: '    if (record.endsAt && record.endsAt.getTime() <= Date.now()) {',
    replace: '    if (false) {',
    run: QUEUE_SPEC,
    kills: [TR6],
  },
  {
    id: 'MR7',
    name: "the ban's request waits for the gateway",
    file: QUEUE,
    find: '  void drainLogged();\n}\n\nlet timer;',
    replace: '  await drainLogged();\n}\n\nlet timer;',
    run: QUEUE_SPEC,
    kills: [TR7],
  },
  {
    id: 'MR8',
    name: "a queue that can't be written fails over to nothing (no revoke is tried)",
    file: QUEUE,
    find: '    void revokeTeamsLink({ targetId, targetRole: role });\n    return;',
    replace: '    throw error;',
    run: QUEUE_SPEC,
    kills: [TR8],
  },
  {
    id: 'MRV1',
    name: "the waiting count's log line names the accounts",
    file: QUEUE,
    find: '${left.length}; the oldest for ${oldest} s',
    replace:
      "${left.length} (${records.map((r) => r.userId).join(', ')}); the oldest for ${oldest} s",
    run: QUEUE_SPEC,
    kills: [TRV],
  },
  {
    id: 'MRV2',
    name: 'a pass that leaves revokes waiting logs nothing',
    file: QUEUE,
    find: '  if (left.length > 0) {\n    const oldest',
    replace: '  if (false) {\n    const oldest',
    run: QUEUE_SPEC,
    kills: [TRV],
  },
  {
    id: 'MR9',
    name: "the Console doesn't start the revoke passes at startup",
    file: SERVER,
    find: '  if (startTeamsLinkRevokeDrain()) {',
    replace: '  if (false && startTeamsLinkRevokeDrain()) {',
    run: null,
    kills: [],
    real: [{ row: 'RG-B4', says: 'x is still linked 20 s after the Console started again' }],
  },
  {
    id: 'MR10',
    name: "a ban's record doesn't carry the ban's end",
    file: BAN,
    find: '      endsAt: expiresAt,\n',
    replace: '',
    run: QUEUE_SPEC,
    kills: [TR3],
  },
  {
    id: 'MR11',
    name: 'a revoke confirmed within the settle window removes the record (no later revoke)',
    file: QUEUE,
    find: '      if (sentAt - requestedAtOf(record).getTime() >= SETTLE_MS) {',
    replace: '      if (true) {',
    run: ROUTE_SPEC,
    kills: [TR9],
  },
  {
    id: 'MR12',
    name: 'no pass every 30 seconds: only the startup pass and a new record start one',
    file: QUEUE,
    find: '  timer = setInterval(drainLogged, DRAIN_INTERVAL_MS);',
    replace: '  timer = setTimeout(() => undefined, 0);',
    run: null,
    kills: [],
    real: [{ row: 'RG-B3', says: 'w was still linked' }],
  },
  {
    id: 'MR13',
    name: 'a record is removed by its id alone, even when it was queued again during the pass',
    file: QUEUE,
    find: 'revokes().deleteOne({ _id: record._id, requestedAt: record.requestedAt ?? null })',
    replace: 'revokes().deleteOne({ _id: record._id })',
    run: QUEUE_SPEC,
    kills: [TR10],
  },
  {
    id: 'MR14',
    name: "the settle window ends with the link routes' gateway timeout (its margin dropped)",
    file: QUEUE,
    find: 'const SETTLE_MS = LINK_ROUTE_TIMEOUT_MS + SETTLE_MARGIN_MS;',
    replace: 'const SETTLE_MS = LINK_ROUTE_TIMEOUT_MS;',
    run: QUEUE_SPEC,
    kills: [TR12],
  },
  {
    id: 'MR14b',
    name: "the settle window is shorter than the link routes' gateway timeout (5 s)",
    file: QUEUE,
    find: 'const SETTLE_MS = LINK_ROUTE_TIMEOUT_MS + SETTLE_MARGIN_MS;',
    replace: 'const SETTLE_MS = 5_000;',
    run: QUEUE_SPEC,
    kills: [TR12],
  },
  {
    id: 'MBU1',
    name: "ban-user passes the account's id as MongoDB returns it (an ObjectId), not as a string",
    file: BAN_USER,
    find: '    user_id: user._id.toString(),',
    replace: '    user_id: user._id,',
    run: BAN_USER_SPEC,
    kills: [TU1],
  },
  {
    id: 'MBU2',
    name: "ban-user exits 0 when the ban couldn't be written",
    file: BAN_USER,
    find: '  silentExit(bansOn && !banWritten ? 1 : 0);',
    replace: '  silentExit(0);',
    run: BAN_USER_SPEC,
    kills: [TU2],
  },
  {
    id: 'MBU3',
    name: 'banViolation answers that a ban was written when its write failed',
    file: BAN,
    find: "  return accountWritten ? 'written' : 'failed';",
    replace: "  return 'written';",
    run: BAN_USER_SPEC,
    kills: [TU2],
  },
  {
    id: 'MBU3b',
    name: 'banViolation answers that a ban was written when its write failed (its own spec)',
    file: BAN,
    find: "  return accountWritten ? 'written' : 'failed';",
    replace: "  return 'written';",
    run: BAN_SPEC,
    kills: [DR1],
  },
  {
    id: 'MBI1',
    name: 'ban-user reports a fixed violation count (20), not one threshold at the configured BAN_INTERVAL',
    file: BAN_USER,
    find: '    violation_count: banViolation.banInterval,',
    replace: '    violation_count: 20,',
    run: BAN_USER_INTERVAL_SPEC,
    kills: [BI3, BI4],
  },
  {
    id: 'MBI2',
    name: 'ban-user exits non-zero only when the ban store failed, not when bans are on and no ban was decided',
    file: BAN_USER,
    find: '  silentExit(bansOn && !banWritten ? 1 : 0);',
    replace: "  silentExit(ban === 'failed' ? 1 : 0);",
    run: BAN_USER_MOCKED_SPEC,
    kills: [BI6],
  },
  {
    id: 'MBI3',
    name: "ban-user's last line is left out when the ban was written",
    file: BAN_USER,
    find: '    console.green(`The account is banned for ${length}, and ${linkDone}`);\n',
    replace: '',
    run: BAN_USER_MOCKED_SPEC,
    kills: [BI7],
  },
  {
    id: 'MBI4',
    name: "ban-user's last line with bans off doesn't say bans are off",
    file: BAN_USER,
    find: 'No ban was recorded: bans are off (BAN_VIOLATIONS), so the account keeps its Console access; ${linkDone}',
    replace: 'No ban was recorded, so the account keeps its Console access; ${linkDone}',
    run: BAN_USER_MOCKED_SPEC,
    kills: [BI8],
  },
  {
    id: 'MHM1',
    name: "banViolation answers 'written' with bans off",
    file: BAN,
    find: '  if (!isEnabled(BAN_VIOLATIONS)) {\n    return;\n  }',
    replace: "  if (!isEnabled(BAN_VIOLATIONS)) {\n    return 'written';\n  }",
    run: BAN_SPEC,
    kills: [DR1],
  },
  {
    id: 'MHM2',
    name: "banViolation answers 'written' when no threshold is crossed",
    file: BAN,
    find: '  if (prevThreshold >= currentThreshold) {\n    return;\n  }',
    replace: "  if (prevThreshold >= currentThreshold) {\n    return 'written';\n  }",
    run: BAN_SPEC,
    kills: [DR1],
  },
  {
    id: 'MHM3',
    name: "banViolation answers 'written' for a soft ban (no duration)",
    file: BAN,
    find: '  if (duration <= 0) {\n    return;\n  }',
    replace: "  if (duration <= 0) {\n    return 'written';\n  }",
    run: BAN_SPEC,
    kills: [DR1],
  },
  {
    id: 'MHM4',
    name: "ban-user exits as soon as the ban couldn't be written, before the Teams link",
    file: BAN_USER,
    find: '  // Said only when a ban was written.\n',
    replace:
      "  if (ban === 'failed') {\n    silentExit(1);\n    return;\n  }\n  // Said only when a ban was written.\n",
    run: BAN_USER_MOCKED_SPEC,
    kills: [DR2],
  },
  {
    id: 'MTL1',
    name: 'a link route waits on the gateway longer than the timeout the settle window is sized from',
    file: ROUTES,
    find: '      signal: AbortSignal.timeout(LINK_ROUTE_TIMEOUT_MS),',
    replace: '      signal: AbortSignal.timeout(60_000),',
    run: TEAMS_SPEC,
    kills: [TL1],
  },
  {
    id: 'MRV3',
    name: 'a revoke kept only to settle is counted as waiting',
    file: QUEUE,
    find: '      !settling.has(String(record._id)) ||\n',
    replace: '      true ||\n',
    run: QUEUE_SPEC,
    kills: [TR1],
  },
  {
    id: 'MF5',
    name: "the admin API's own 404 counts as a confirmation again (the rule)",
    file: LINKS,
    find: '  return body?.error !== ADMIN_API_NOT_ENABLED;',
    replace: '  return true;',
    run: TEAMS_SPEC,
    kills: [TF5],
  },
  {
    id: 'MF5b',
    name: 'a JSON 404 whose body never arrives whole counts as a confirmation',
    file: LINKS,
    find: '    text = await response.text();\n  } catch {\n    return false;',
    replace: '    text = await response.text();\n  } catch {\n    return true;',
    run: TEAMS_SPEC,
    kills: [TF5B],
  },
  {
    id: 'MF5-ban',
    name: "the ban's revoke takes the admin API's own 404 as a confirmation",
    file: LINKS,
    find: REVOKE_SITE,
    replace: `    if (${ANY_JSON_404}) return true;\n    logger.error(`,
    run: QUEUE_SPEC,
    kills: [TR11],
  },
  {
    id: 'MF5-disable',
    name: "a Disable's revoke takes the admin API's own 404 as a confirmation",
    file: LINKS,
    find: REVOKE_SITE,
    replace: `    if (${ANY_JSON_404}) return true;\n    logger.error(`,
    run: USERS_SPEC,
    kills: [TF5_DISABLE],
  },
  {
    id: 'MF5-delete',
    name: "a Delete's revoke takes the admin API's own 404 as a confirmation",
    file: LINKS,
    find: REVOKE_SITE,
    replace: `    if (${ANY_JSON_404}) return true;\n    logger.error(`,
    run: USERS_SPEC,
    kills: [TF5_DELETE],
  },
  {
    id: 'MF5-role',
    name: "a role refresh takes the admin API's own 404 as a confirmation",
    file: LINKS,
    find: REFRESH_SITE,
    replace: `    if (${ANY_JSON_404}) return true;\n    logger.warn(`,
    run: USERS_SPEC,
    kills: [TF5_ROLE],
  },
  // Console #419: which gateway answered decides what an answer that isn't a 200 means.
  {
    id: 'MC1',
    name: 'a gateway that sends codes is judged by its error text (the older rule) (the rule)',
    file: LINKS,
    find: OLDER_RULE,
    replace: TEXT_MATCHING,
    run: TEAMS_SPEC,
    kills: [TC2],
  },
  {
    id: 'MC1-disable',
    name: "a Disable's revoke from a gateway that sends codes is judged by its error text",
    file: LINKS,
    find: OLDER_RULE,
    replace: TEXT_MATCHING,
    run: USERS_SPEC,
    kills: [TC_DISABLE],
  },
  {
    id: 'MC1-stop',
    name: "Stop running work's revoke from a gateway that sends codes is judged by its error text",
    file: LINKS,
    find: OLDER_RULE,
    replace: TEXT_MATCHING,
    run: USERS_SPEC,
    kills: [TC_STOP],
  },
  {
    id: 'MC1-delete',
    name: "a Delete's revoke from a gateway that sends codes is judged by its error text",
    file: LINKS,
    find: OLDER_RULE,
    replace: TEXT_MATCHING,
    run: USERS_SPEC,
    kills: [TC_DELETE],
  },
  {
    id: 'MC1-role',
    name: "a move away from Admin's refresh and revoke from a gateway that sends codes are judged by their error text",
    file: LINKS,
    find: OLDER_RULE,
    replace: TEXT_MATCHING,
    run: USERS_SPEC,
    kills: [TC_ROLE],
  },
  {
    id: 'MC1-ban',
    name: "the ban queue's revoke from a gateway that sends codes is judged by its error text",
    file: LINKS,
    find: OLDER_RULE,
    replace: TEXT_MATCHING,
    run: QUEUE_SPEC,
    kills: [TR13],
  },
  {
    id: 'MC1-ban-route',
    name: "a ban's revoke from a gateway that sends codes is judged by its error text (the ban routes' spec)",
    file: LINKS,
    find: OLDER_RULE,
    replace: TEXT_MATCHING,
    run: ROUTE_SPEC,
    kills: [TR14],
  },
  {
    id: 'MC1-ban-user',
    name: "the ban-user script's revoke from a gateway that sends codes is judged by its error text",
    file: LINKS,
    find: OLDER_RULE,
    replace: TEXT_MATCHING,
    run: BAN_USER_MOCKED_SPEC,
    kills: [TC_BAN_USER],
  },
  {
    id: 'MC1-delete-user',
    name: "the delete-user script's revoke from a gateway that sends codes is judged by its error text",
    file: LINKS,
    find: OLDER_RULE,
    replace: TEXT_MATCHING,
    run: DELETE_USER_SPEC,
    kills: [TC_DELETE_USER],
  },
  {
    id: 'MC1-openid',
    name: "an OpenID demotion's revoke from a gateway that sends codes is judged by its error text",
    file: LINKS,
    find: OLDER_RULE,
    replace: TEXT_MATCHING,
    run: OPENID_SPEC,
    kills: [TC_OPENID],
  },
  {
    id: 'MC1-self-delete',
    name: "a person's own unlink, deleting their account, from a gateway that sends codes is judged by its error text",
    file: LINKS,
    find: OLDER_RULE,
    replace: TEXT_MATCHING,
    run: SELF_DELETE_SPEC,
    kills: [TC_SELF_DELETE],
  },
  {
    id: 'MC2',
    name: 'a /health from a proxy or another server is taken as an older gateway (its service not checked)',
    file: LINKS,
    find: "  if (body?.service !== 'mindstone-agent-gateway') {\n    return 'unknown';\n  }\n",
    replace: '',
    run: TEAMS_SPEC,
    kills: [TC4],
  },
  {
    id: 'MC3',
    name: "a /health that fails or isn't JSON is taken as an older gateway",
    file: LINKS,
    find: "    body = JSON.parse(await response.text());\n  } catch {\n    return 'unknown';",
    replace: "    body = JSON.parse(await response.text());\n  } catch {\n    return 'older';",
    run: TEAMS_SPEC,
    kills: [TC4, TC5, TC6],
  },
  {
    id: 'MC4',
    name: "a /health answered with a status other than 200 is read as the gateway's",
    file: LINKS,
    find: "    if (response.status !== 200) {\n      await response.body?.cancel().catch(() => undefined);\n      return 'unknown';\n    }\n",
    replace: '',
    run: TEAMS_SPEC,
    kills: [TC4],
  },
  {
    id: 'MC5',
    name: "a gateway /health doesn't identify is judged by the older rule",
    file: LINKS,
    find: OLDER_RULE,
    replace: "  if (kind !== 'coded') {\n    return confirmedByOlderGateway(response);",
    run: TEAMS_SPEC,
    kills: [TC4, TC5, TC6],
  },
  {
    id: 'MC6',
    name: "the version's pre-release is ignored (0.3.24-alpha counts as 0.3.24-beta)",
    file: LINKS,
    find: "    pre: match[4] === undefined ? [] : match[4].split('.'),",
    replace: '    pre: [],',
    run: TEAMS_SPEC,
    kills: [TC7, TC8],
  },
  {
    id: 'MC7',
    name: 'versions are compared as text (0.3.9 above 0.3.24-beta, 0.3.24 below it)',
    file: LINKS,
    find: "  return version && versionAtLeast(version, minimum) ? 'coded' : 'older';",
    replace: "  return version && body.version >= MIN_GATEWAY_WITH_CODES ? 'coded' : 'older';",
    run: TEAMS_SPEC,
    kills: [TC8],
  },
  {
    id: 'MC8',
    name: 'a release is ranked below its own pre-releases (0.3.24 below 0.3.24-beta)',
    file: LINKS,
    find: '    return a.pre.length === 0;',
    replace: '    return b.pre.length === 0;',
    run: TEAMS_SPEC,
    kills: [TC8],
  },
  {
    id: 'MC9',
    name: 'a numeric pre-release part is ranked above a word (0.3.24-1 above 0.3.24-beta)',
    file: LINKS,
    find: '      return bn;',
    replace: '      return an;',
    run: TEAMS_SPEC,
    kills: [TC8],
  },
  {
    id: 'MC10',
    name: 'a version with something before it is read (v0.3.24-beta, a leading space)',
    file: LINKS,
    find: '    `^${NUMBER}\\\\.${NUMBER}',
    replace: '    `${NUMBER}\\\\.${NUMBER}',
    run: TEAMS_SPEC,
    kills: [TC8],
  },
  {
    id: 'MC11',
    name: '/health is read with the service token and the admin credential',
    file: LINKS,
    find: "    const response = await fetch(`${gatewayBase()}/health`, {\n      redirect: 'error',",
    replace:
      "    const response = await fetch(`${gatewayBase()}/health`, {\n      headers: {\n        authorization: `Bearer ${process.env.MINDSTONE_GATEWAY_TOKEN}`,\n        'x-mindstone-admin-token': process.env.MINDSTONE_ADMIN_TOKEN,\n      },\n      redirect: 'error',",
    run: TEAMS_SPEC,
    kills: [TC3],
  },
  {
    id: 'MC12',
    name: 'a /health that redirects is followed',
    file: LINKS,
    find: "      redirect: 'error',\n      signal: AbortSignal.timeout(HEALTH_TIMEOUT_MS),",
    replace: "      redirect: 'follow',\n      signal: AbortSignal.timeout(HEALTH_TIMEOUT_MS),",
    run: TEAMS_SPEC,
    kills: [TC6],
  },
  {
    id: 'MC13',
    name: 'a 200 reads /health too',
    file: LINKS,
    find: TWO_HUNDRED_FIRST,
    replace:
      '  const kind = await gatewayKind();\n  if (response.status === 200) {\n    return true;\n  }',
    run: TEAMS_SPEC,
    kills: [TC1],
  },
  {
    id: 'MC14',
    name: "the gateway's kind is read once and kept (an upgrade or downgrade is missed)",
    file: LINKS,
    find: '  const kind = await gatewayKind();',
    replace: '  const kind = (globalThis.mindstoneGatewayKind ??= await gatewayKind());',
    run: TEAMS_SPEC,
    kills: [TC9, TC10],
  },
  {
    id: 'MC15',
    name: 'the /health read waits 60 s, not 5 s',
    file: LINKS,
    find: 'const HEALTH_TIMEOUT_MS = 5_000;',
    replace: 'const HEALTH_TIMEOUT_MS = 60_000;',
    run: TEAMS_SPEC,
    kills: [TC5],
  },
  {
    id: 'MC16',
    name: 'the older rule takes a 404 that carries a code as confirmed',
    file: LINKS,
    find: "  if (typeof body?.code === 'string') {\n    return false;\n  }\n",
    replace: '',
    run: TEAMS_SPEC,
    kills: [TC11],
  },
  {
    id: 'MC17',
    name: 'a version number with a leading zero is read (00.3.24-beta counts as 0.3.24-beta)',
    file: LINKS,
    find: "  const NUMBER = '(0|[1-9]\\\\d{0,8})';",
    replace: "  const NUMBER = '(\\\\d{1,9})';",
    run: TEAMS_SPEC,
    kills: [TC12],
  },
  {
    id: 'MC18',
    name: 'an older gateway is judged as one /health does not identify (nothing it answers confirms)',
    file: LINKS,
    find: "  if (kind === 'older') {",
    replace: "  if (kind === 'older' && false) {",
    run: TEAMS_SPEC,
    kills: [TC7],
  },
  {
    id: 'MC19',
    name: "a move away from Admin whose refresh isn't confirmed doesn't fall back to the Admin's revoke",
    file: USERS_ROUTE,
    find: '        revokeTeamsLink({ targetId, targetRole: role, admin: revokingAdmin(req) }),',
    replace: '        Promise.resolve(false),',
    run: USERS_SPEC,
    kills: [TC_ROLE_OFF],
  },
  {
    id: 'MC20',
    name: 'a pre-release part with a leading zero or an empty part is read (0.3.24-beta.01, 0.3.24-beta..1)',
    file: LINKS,
    find: "  const PART = '(?:0|[1-9]\\\\d{0,8}|\\\\d*[A-Za-z-][0-9A-Za-z-]*)';",
    replace: "  const PART = '[0-9A-Za-z-]*';",
    run: TEAMS_SPEC,
    kills: [TC12],
  },
];

const args = process.argv.slice(2);
let only;
let realGateway = false;
let anchorsOnly = false;
for (let i = 0; i < args.length; i += 1) {
  const arg = args[i];
  if (arg.startsWith('--only=')) {
    only = arg.slice('--only='.length);
  } else if (arg === '--only' && args[i + 1] !== undefined && !args[i + 1].startsWith('--')) {
    only = args[i + 1];
    i += 1;
  } else if (arg === '--real-gateway') {
    realGateway = true;
  } else if (arg === '--anchors') {
    anchorsOnly = true;
  } else {
    console.log(
      `FAIL usage: node scripts/mindstone-teams-link-bans-mutation.mjs [--only <ids>] [--real-gateway] [--anchors] (got ${JSON.stringify(arg)})`,
    );
    process.exit(2);
  }
}
if (anchorsOnly) {
  // Each mutant's text must be found exactly once in its file; nothing is changed or run.
  let stale = 0;
  for (const mutant of MUTANTS) {
    const count = readFileSync(join(ROOT, mutant.file), 'utf8').split(mutant.find).length - 1;
    if (count !== 1) stale += 1;
    console.log(
      `${count === 1 ? 'ok' : 'FAIL'} ${mutant.id}: found ${count} time(s) in ${mutant.file}`,
    );
  }
  console.log(stale ? `\nanchors: ${stale} stale` : `\nanchors: all ${MUTANTS.length} found once`);
  process.exit(stale ? 1 : 0);
}
if (realGateway && !process.env.E2E_MSA_DIR) {
  console.log(
    'FAIL --real-gateway needs E2E_MSA_DIR (see scripts/mindstone-teams-link-bans-real-gateway.mjs)',
  );
  process.exit(2);
}
const wanted = only === undefined ? undefined : only.split(',').filter(Boolean);
if (wanted && wanted.length === 0) {
  console.log('FAIL --only names no mutant');
  process.exit(1);
}
const selected = (
  wanted ? MUTANTS.filter((m) => wanted.some((w) => m.id === w || m.name.includes(w))) : MUTANTS
).filter((m) => m.run || realGateway);
if (selected.length === 0) {
  console.log(`FAIL no mutant matches --only ${JSON.stringify(only)}`);
  process.exit(1);
}

const scratch = mkdtempSync(join(tmpdir(), 'mindstone-teams-link-bans-mutation-'));

/** Each file mutated and not yet restored, with its original text. */
const mutated = new Map();

/** Writes every mutated file back; a file that can't be written is named, with the command that restores it. */
function restoreAll() {
  for (const [path, original] of mutated) {
    try {
      writeFileSync(path, original);
      mutated.delete(path);
    } catch (error) {
      console.log(
        `FAIL could not restore ${path} (${error.message}); run: git checkout -- ${path}`,
      );
    }
  }
}

/** Stops the run at once: every file restored, the scratch folder removed, exit 130 (SIGINT) or 143 (SIGTERM). */
function stop(signal) {
  restoreAll();
  rmSync(scratch, { recursive: true, force: true });
  console.log(`\nstopped by ${signal}: every mutated file restored`);
  process.exit(signal === 'SIGINT' ? 130 : 143);
}

// A thrown error, or any exit not through stop(), still restores (the exit handler runs synchronously).
process.on('exit', restoreAll);
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => stop(signal));

/** Lets a signal that arrived while a spec ran be handled before the next step. */
const tick = () => new Promise((resolve) => setImmediate(resolve));

/** Runs one spec ({ cwd, spec }); returns { name -> { status, assertion } } and whether the suite ran. */
function runSpec({ cwd, spec }, names) {
  const out = join(scratch, `jest-${Date.now()}-${Math.random().toString(36).slice(2)}.json`);
  const run = spawnSync('npx', ['jest', spec, '--json', `--outputFile=${out}`, '--silent'], {
    cwd,
    encoding: 'utf8',
    env: { ...process.env, CI: '1' },
  });
  // A Ctrl-C reaches jest too (the whole process group): stop here rather than read its death as a result.
  if (run.signal === 'SIGINT' || run.signal === 'SIGTERM') stop(run.signal);
  let report;
  try {
    report = JSON.parse(readFileSync(out, 'utf8'));
  } catch {
    return { ran: false, results: {} };
  }
  const suite = report.testResults[0];
  const ran =
    Boolean(suite) &&
    !/Test suite failed to run/.test(suite.message ?? '') &&
    report.numRuntimeErrorTestSuites === 0;
  const results = {};
  for (const name of names) {
    const found = suite?.assertionResults?.find((r) => r.fullName === name);
    results[name] = found
      ? {
          status: found.status,
          assertion: (found.failureDetails ?? []).some((d) => d && d.matcherResult),
        }
      : { status: 'missing', assertion: false };
  }
  return { ran, results };
}

/**
 * Runs the real-gateway script; returns each row's result (`ok` or `FAIL`, with what the row said) and
 * whether it got as far as its rows (a setup failure is not a kill).
 */
function runRealGateway() {
  const run = spawnSync(process.execPath, [REAL_GATEWAY], {
    cwd: ROOT,
    encoding: 'utf8',
    env: { ...process.env, E2E_MSA_SKIP_BUILD: '1' },
    maxBuffer: 64 * 1024 * 1024,
  });
  if (run.signal === 'SIGINT' || run.signal === 'SIGTERM') stop(run.signal);
  const rows = {};
  for (const line of (run.stdout ?? '').split('\n')) {
    const match = /^(ok|FAIL) (RG-B\d)[ :](.*)$/.exec(line);
    if (match) rows[match[2]] = { verdict: match[1], says: match[3] };
  }
  return {
    reached: 'RG-B0' in rows,
    rows,
    tail: (run.stdout ?? '').split('\n').slice(-12).join('\n'),
  };
}

let problems = 0;
const results = [];

console.log('-- control run (unmutated)');
for (const run of [...new Set(selected.map((m) => m.run).filter(Boolean))]) {
  const controlNames = [...new Set(selected.filter((m) => m.run === run).flatMap((m) => m.kills))];
  const control = runSpec(run, controlNames);
  await tick();
  for (const name of controlNames) {
    if (!control.ran || control.results[name].status !== 'passed') {
      problems += 1;
      console.log(
        `FAIL control: "${name}" is ${control.ran ? control.results[name].status : 'not run'} on the unmutated code`,
      );
    }
  }
}
if (realGateway && selected.some((m) => m.real)) {
  const control = runRealGateway();
  const rows = ['RG-B0', 'RG-B1', 'RG-B2', 'RG-B3', 'RG-B4'];
  for (const name of rows) {
    if (control.rows[name]?.verdict !== 'ok') {
      problems += 1;
      console.log(
        `FAIL control: real-gateway ${name} is ${control.rows[name]?.verdict ?? 'not run'} on the unmutated code`,
      );
    }
  }
  if (problems) console.log(control.tail);
  await tick();
}
if (problems) {
  rmSync(scratch, { recursive: true, force: true });
  process.exit(1);
}
console.log('ok control: every named test and row passes on the unmutated code');

for (const mutant of selected) {
  const path = join(ROOT, mutant.file);
  const original = readFileSync(path, 'utf8');
  const count = original.split(mutant.find).length - 1;
  if (count !== 1) {
    problems += 1;
    console.log(
      `FAIL ${mutant.id} ${mutant.name}: its text is found ${count} times in ${mutant.file}`,
    );
    results.push([mutant.id, mutant.name, 'NOT APPLIED']);
    continue;
  }
  mutated.set(path, original);
  writeFileSync(path, original.replace(mutant.find, mutant.replace));
  const verdicts = [];
  try {
    execFileSync(process.execPath, ['--check', path], { stdio: 'pipe' });
    if (mutant.run) {
      const { ran, results: found } = runSpec(mutant.run, mutant.kills);
      const killedBy = [];
      if (!ran) console.log(`   ${mutant.id}: ${mutant.run.spec} did not run (crash, not a kill)`);
      for (const name of ran ? mutant.kills : []) {
        const result = found[name];
        if (result.status === 'failed' && result.assertion) killedBy.push(`"${name}"`);
        else if (result.status === 'failed')
          console.log(
            `   ${mutant.id}: "${name}" failed without an assertion (an error, not a kill)`,
          );
      }
      if (killedBy.length) {
        verdicts.push('KILLED');
        console.log(`ok ${mutant.id} ${mutant.name}: killed by ${killedBy.join('; ')}`);
      } else {
        problems += 1;
        verdicts.push('SURVIVED');
        console.log(`FAIL ${mutant.id} ${mutant.name}: survived`);
      }
    }
    if (realGateway && mutant.real) {
      const real = runRealGateway();
      // A kill is the named row failing the way the mutant should make it fail; another failure is not.
      const red = mutant.real.filter(
        ({ row, says }) => real.rows[row]?.verdict === 'FAIL' && real.rows[row].says.includes(says),
      );
      for (const { row, says } of mutant.real) {
        if (real.rows[row]?.verdict === 'FAIL' && !real.rows[row].says.includes(says)) {
          console.log(
            `   ${mutant.id}: ${row} failed, but not with "${says}" (${real.rows[row].says.trim()}): not a kill`,
          );
        }
      }
      if (real.reached && red.length) {
        verdicts.push('KILLED (real gateway)');
        console.log(
          `ok ${mutant.id} ${mutant.name}: the real gateway's ${red.map(({ row, says }) => `${row} ("${says}")`).join(', ')} failed`,
        );
      } else {
        problems += 1;
        verdicts.push('SURVIVED (real gateway)');
        console.log(
          `FAIL ${mutant.id} ${mutant.name}: the real gateway's ${mutant.real.map(({ row }) => row).join(', ')} ${real.reached ? 'did not fail as expected' : 'never ran'}\n${real.tail}`,
        );
      }
    }
  } catch (error) {
    problems += 1;
    verdicts.push('INVALID');
    console.log(`FAIL ${mutant.id} ${mutant.name}: ${error.message.split('\n')[0]} (not a kill)`);
  } finally {
    writeFileSync(path, original);
    mutated.delete(path);
  }
  results.push([mutant.id, mutant.name, verdicts.join(', ')]);
  await tick();
}

rmSync(scratch, { recursive: true, force: true });
console.log('\n| Mutant | What it changes | Result |\n|---|---|---|');
for (const [id, name, verdict] of results) console.log(`| ${id} | ${name} | ${verdict} |`);
console.log(
  problems
    ? `\nmutation check: ${problems} problem(s)`
    : `\nmutation check: all ${results.length} mutants killed`,
);
process.exit(problems ? 1 : 0);
