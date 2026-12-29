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
  'the revoke (MindStone-Agent #491) TF5: a gateway without its admin API enabled confirms nothing; every other answer means what it did (the revoke, both ways, and the role refresh)';
const TF5B =
  'the revoke (MindStone-Agent #491) TF5b: a JSON 404 whose body never arrives whole confirms nothing (the revoke, both ways, and the role refresh)';
const U =
  'Users routes (console #160) a gateway without its admin API enabled confirms no Teams link change';
const TF5_DISABLE = `${U} TF5-disable: a Disable is left unconfirmed, as for any revoke the gateway does not confirm`;
const TF5_DELETE = `${U} TF5-delete: a Delete deletes nothing, as for any revoke the gateway does not confirm`;
const TF5_ROLE = `${U} TF5-role: a move away from Admin answers 502, as when neither the refresh nor the revoke is confirmed`;

/** The rule as it was before a gateway without its admin API enabled was told apart: any JSON 404 confirms. */
const ANY_JSON_404 =
  "response.status === 200 || (response.status === 404 && /json/i.test(response.headers.get('content-type') ?? ''))";
const REVOKE_SITE = '    if (await confirmedByGateway(response)) return true;\n    logger.error(';
const REFRESH_SITE = '    if (await confirmedByGateway(response)) return true;\n    logger.warn(';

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
    find: '  if (response.status === 200) return true;\n  if (response.status !== 404 ||',
    replace: '  if (response.status < 600) return true;\n  if (response.status !== 404 ||',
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
    find: '    console.green(`The account is banned for ${minutes} minutes, and ${linkDone}`);\n',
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
