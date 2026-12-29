#!/usr/bin/env node
/**
 * Mutation check for the Teams link and bans (Teams link: honor account bans):
 * - a banned account, or a request from a banned address, gets no Teams link code and can't change its
 *   link's agent; a ban store that can't be read refuses; with BAN_VIOLATIONS off the store isn't read;
 *   reading and removing the link stay open (routes/mindstoneTeams.js);
 * - a ban ends the account's Teams link through a queue that keeps a revoke the gateway hasn't confirmed,
 *   through gateway downtime and a Console restart, drops it once the ban has ended, never holds up the ban's
 *   own request, and logs what is waiting without naming an account (api/cache/banViolation.js,
 *   services/MindStone/teamsLinkRevokes.js).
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
 * run must pass every row, and each such mutant must turn one of its named rows into `FAIL <row>:`. A mutant
 * with real-gateway rows only (the startup wiring) runs only then.
 * Every file is restored after its mutant, and also when the run stops early: on SIGINT (Ctrl-C) or SIGTERM,
 * on a thrown error, or on any other exit. The api workspace's specs load @librechat/api from
 * packages/api/dist: build it first (`npm run build:api`).
 *
 *   node scripts/mindstone-teams-link-bans-mutation.mjs                    # every jest mutant
 *   node scripts/mindstone-teams-link-bans-mutation.mjs --only MB1,MR3     # mutants with these ids (or names containing them)
 *   node scripts/mindstone-teams-link-bans-mutation.mjs --real-gateway     # and the real-gateway rows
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
    real: ['RG-B2'],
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
    real: ['RG-B1'],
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
    find: '    if (await revokeTeamsLink({ targetId: record.userId, targetRole: record.role })) {\n      await revokes().deleteOne({ _id: record._id });\n      done.confirmed += 1;\n    }',
    replace:
      '    await revokeTeamsLink({ targetId: record.userId, targetRole: record.role });\n    await revokes().deleteOne({ _id: record._id });\n    done.confirmed += 1;',
    run: QUEUE_SPEC,
    kills: [TR3],
    real: ['RG-B3'],
  },
  {
    id: 'MR4',
    name: "any answer from the gateway counts as the revoke's confirmation",
    file: LINKS,
    // The revoke's confirmation rule, confirmedByGateway (shared with the role refresh since MindStone-Agent #786).
    find: '  if (response.status === 200) return true;\n  return response.status === 404 &&',
    replace: '  if (response.status < 600) return true;\n  return response.status === 404 &&',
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
    real: ['RG-B4'],
  },
];

const args = process.argv.slice(2);
let only;
let realGateway = false;
for (let i = 0; i < args.length; i += 1) {
  const arg = args[i];
  if (arg.startsWith('--only=')) {
    only = arg.slice('--only='.length);
  } else if (arg === '--only' && args[i + 1] !== undefined && !args[i + 1].startsWith('--')) {
    only = args[i + 1];
    i += 1;
  } else if (arg === '--real-gateway') {
    realGateway = true;
  } else {
    console.log(
      `FAIL usage: node scripts/mindstone-teams-link-bans-mutation.mjs [--only <ids>] [--real-gateway] (got ${JSON.stringify(arg)})`,
    );
    process.exit(2);
  }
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
 * Runs the real-gateway script; returns each row's result (`ok` or `FAIL`) and whether it got as far as
 * its rows (a setup failure is not a kill).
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
    const match = /^(ok|FAIL) (RG-B\d)[ :]/.exec(line);
    if (match) rows[match[2]] = match[1];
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
    if (control.rows[name] !== 'ok') {
      problems += 1;
      console.log(
        `FAIL control: real-gateway ${name} is ${control.rows[name] ?? 'not run'} on the unmutated code`,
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
      const red = mutant.real.filter((name) => real.rows[name] === 'FAIL');
      if (real.reached && red.length) {
        verdicts.push('KILLED (real gateway)');
        console.log(`ok ${mutant.id} ${mutant.name}: the real gateway's ${red.join(', ')} failed`);
      } else {
        problems += 1;
        verdicts.push('SURVIVED (real gateway)');
        console.log(
          `FAIL ${mutant.id} ${mutant.name}: the real gateway's ${mutant.real.join(', ')} ${real.reached ? 'passed' : 'never ran'}\n${real.tail}`,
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
