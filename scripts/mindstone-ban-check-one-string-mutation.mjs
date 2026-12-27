#!/usr/bin/env node
/**
 * Mutation check for console #326's rules:
 * - the ban check looks an account up by the request's e-mail only when it is one string; anything
 *   else names no account, and the IP is still checked;
 * - an address with no account does the same ban-store reads as an address with one, made together in
 *   the same way, and what it reads under the id no account has bans no one;
 * - each ban is cached only under its own key: a ban found by the e-mail never under the caller's IP,
 *   an IP's ban never under the account, an IP's key and an account's key differ, and entries
 *   written before this rule are not read.
 * Each mutant breaks one part in the real code; a row named for it must then fail on an assertion. A
 * mutant counts as killed only when all of this holds:
 * - its text is found exactly once and replaced (otherwise the harness fails: the mutant is stale);
 * - it parses (`node --check`);
 * - one of its named rows fails with an assertion (jest's matcher result), in a suite that ran; a suite
 *   that failed to run, or a test that died on an error, is NOT a kill;
 * - the same named rows pass on the unmutated code (the control run, done first, once per spec).
 * The rows are in the route row file, except M9's, which are in the ban check's unit file.
 * The file is restored after each mutant, and also when the run stops early: on SIGINT (Ctrl-C) or
 * SIGTERM, on a thrown error, or on any other exit. At the end the file must be byte for byte what it
 * was at the start, and if git saw it unchanged at the start, git must see it unchanged at the end.
 *
 *   node scripts/mindstone-ban-check-one-string-mutation.mjs              # every mutant
 *   node scripts/mindstone-ban-check-one-string-mutation.mjs --only M1    # mutants with these ids (or names containing them)
 * A filter that matches no mutant fails (exit 1), so a typo can't pass as "all killed".
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

const CHECK_BAN = 'api/server/middleware/checkBan.js';
const ROWS_SPEC = { cwd: join(ROOT, 'api'), spec: 'server/routes/auth.checkBan.oneString.test.js' };
const UNIT_SPEC = { cwd: join(ROOT, 'api'), spec: 'test/server/middleware/checkBan.test.js' };

const SUITE = 'the ban check names an account only by one string e-mail';
const A = `${SUITE} A a non-string e-mail names no account: no lookup by it, no 500, and the answer bans off gives A`;
const B = `${SUITE} B a non-string e-mail still has its IP checked: a banned IP gets the ban answer B`;
const C = `${SUITE} C a one-string e-mail is still looked up: a banned account gets the ban answer C`;
const D = `${SUITE} D an address with no account does the same ban-store reads as an address with one D`;
const P = `${SUITE} P what is read under the unused id bans no one: a ban stored under it leaves an unknown address as bans off P`;
const L = `${SUITE} L each ban is cached only under its own key`;
const U_ACTIVE = 'checkBan middleware active ban (positive timeLeft)';
const U_LOOKUP = 'checkBan middleware user lookup by email';
/**
 * The routes whose ban check reads the body e-mail (the sign-in routes, the two-factor step and the
 * Admin session refresh read none, console #357).
 */
const ROUTES = [
  'POST /api/auth/register',
  'POST /api/auth/requestPasswordReset',
  'POST /api/auth/resetPassword',
];

/** Each mutant: one exact replacement, and the rows (full names) any of which must kill it. */
const MUTANTS = [
  {
    id: 'M1',
    name: 'the e-mail is used only when it is one string: the check is removed',
    find: `    const byEmail = !userId && typeof email === 'string' && email !== '';`,
    replace: `    const byEmail = !userId && Boolean(email);`,
    kills: [
      `${A} POST /api/auth/resetPassword array [banned account]`,
      `${A} POST /api/auth/register object {a:"b"}`,
      `${A} POST /api/auth/requestPasswordReset number 12345`,
      `${A} POST /api/auth/requestPasswordReset form email[]=banned account`,
      `${A} POST /api/auth/resetPassword form email[a]=b`,
    ],
  },
  {
    id: 'M2',
    name: 'an address with no account gets the same reads: the reads under the unused id are dropped',
    find: `    const readId = userId ?? (byEmail ? NO_ACCOUNT_ID : null);`,
    replace: `    const readId = userId;`,
    kills: ROUTES.map((route) => `${D} ${route}`),
  },
  {
    id: 'M3',
    name: 'a one-string e-mail is still looked up: every lookup is skipped',
    find: `    if (byEmail) {`,
    replace: `    if (false) {`,
    kills: ROUTES.map((route) => `${C} ${route}`),
  },
  {
    id: 'M4',
    name: 'no account still checks the IP: a non-string e-mail skips the ban check',
    find: `    if (byEmail) {`,
    replace: `    if (!userId && email != null && typeof email !== 'string') {
      return next();
    }
    if (byEmail) {`,
    kills: [
      `${B} POST /api/auth/resetPassword array [banned account]`,
      `${B} POST /api/auth/register object {a:"b"}`,
      `${B} POST /api/auth/requestPasswordReset number 12345`,
      `${B} POST /api/auth/requestPasswordReset form email[a]=b`,
    ],
  },
  {
    id: 'M5',
    name: "an address with no account gets the same reads: the ban log isn't read under the unused id",
    find: `      readId ? banLogs.get(readId) : undefined,`,
    replace: `      userId ? banLogs.get(userId) : undefined,`,
    kills: ROUTES.map((route) => `${D} ${route}`),
  },
  {
    id: 'M6',
    name: "a ban found by the e-mail is cached under the caller's IP again",
    find: `      [ipKey, ipBan],`,
    replace: `      [ipKey, ipBan || userBan],`,
    kills: [
      `${L} L1 a request naming a banned account's address does not lock out the next request from its IP`,
    ],
  },
  {
    id: 'M7',
    name: "an IP's ban is cached under the signed-in account again",
    find: `      [userKey, userBan],`,
    replace: `      [userKey, userBan || ipBan],`,
    kills: [`${L} L2 a banned IP's ban does not follow its signed-in account to another IP`],
  },
  {
    id: 'M8',
    name: 'the ban cache reads its old namespace again',
    find: `namespace: 'ban-cache-v2'`,
    replace: `namespace: ViolationTypes.BAN`,
    kills: [`${L} L3 an entry left in the old cache namespace bans nothing`],
  },
  {
    id: 'M9',
    name: "an IP's cache key and an account's differ: the subject prefix is dropped",
    find: ': `${prefix}:${value}`;',
    replace: ': value;',
    spec: UNIT_SPEC,
    kills: [
      `${U_ACTIVE} caches ban with correct TTL and returns 403`,
      `${U_ACTIVE} caches an IP's ban only under the IP, never under the account`,
      `${U_ACTIVE} caches an account's ban only under the account, never under the caller's IP`,
      `${U_ACTIVE} keys an IP and an account apart in the cache, whatever their text`,
      `${U_LOOKUP} reads the account keys for an address with no account, and a ban there bans nothing`,
    ],
  },
  {
    id: 'M10',
    name: 'what is read under the unused id bans no one: the ban log read under it is kept',
    find: `    const userBan = userId ? readBan : undefined;`,
    replace: `    const userBan = readBan;`,
    kills: ROUTES.map((route) => `${P} ${route}`),
  },
  {
    id: 'M11',
    name: 'what is read under the unused id bans no one: the cache read under it is kept',
    find: `    const cachedUserBan = userId ? cachedReadBan : undefined;`,
    replace: `    const cachedUserBan = cachedReadBan;`,
    kills: ROUTES.map((route) => `${P} ${route}`),
  },
  {
    id: 'M12',
    name: 'an address with no account gets the same reads: its cache read under the unused id waits for the IP read',
    find: `    const [cachedIPBan, cachedReadBan] = await Promise.all([
      ipKey ? banCache.get(ipKey) : undefined,
      readKey ? banCache.get(readKey) : undefined,
    ]);`,
    replace: `    const ipRead = ipKey ? banCache.get(ipKey) : undefined;
    const [cachedIPBan, cachedReadBan] = await Promise.all([
      ipRead,
      readKey
        ? userId
          ? banCache.get(readKey)
          : Promise.resolve(ipRead).then(() => banCache.get(readKey))
        : undefined,
    ]);`,
    kills: ROUTES.map((route) => `${D} ${route}`),
  },
];

const args = process.argv.slice(2);
let only;
for (let i = 0; i < args.length; i += 1) {
  const arg = args[i];
  if (arg.startsWith('--only=')) {
    only = arg.slice('--only='.length);
  } else if (arg === '--only' && args[i + 1] !== undefined && !args[i + 1].startsWith('--')) {
    only = args[i + 1];
    i += 1;
  } else {
    console.log(
      `FAIL usage: node scripts/mindstone-ban-check-one-string-mutation.mjs [--only <ids>] (got ${JSON.stringify(arg)})`,
    );
    process.exit(2);
  }
}
const wanted = only === undefined ? undefined : only.split(',').filter(Boolean);
if (wanted && wanted.length === 0) {
  console.log('FAIL --only names no mutant');
  process.exit(1);
}
const selected = wanted
  ? MUTANTS.filter((m) => wanted.some((w) => m.id === w || m.name.includes(w)))
  : MUTANTS;
if (selected.length === 0) {
  console.log(`FAIL no mutant matches --only ${JSON.stringify(only)}`);
  process.exit(1);
}

const path = join(ROOT, CHECK_BAN);
const original = readFileSync(path, 'utf8');
/** Whether git sees the file unchanged at the start (then it must see it unchanged at the end). */
const gitClean = () =>
  spawnSync('git', ['diff', '--quiet', 'HEAD', '--', CHECK_BAN], { cwd: ROOT }).status === 0;
const cleanAtStart = gitClean();
const scratch = mkdtempSync(join(tmpdir(), 'mindstone-ban-check-one-string-mutation-'));
let mutated = false;

/** Writes the file back; if it can't be written, names the command that restores it. */
function restore() {
  if (!mutated) return;
  try {
    writeFileSync(path, original);
    mutated = false;
  } catch (error) {
    console.log(
      `FAIL could not restore ${CHECK_BAN} (${error.message}); run: git checkout -- ${CHECK_BAN}`,
    );
  }
}

/** Stops the run at once: the file restored, the scratch folder removed, exit 130 (SIGINT) or 143 (SIGTERM). */
function stop(signal) {
  restore();
  rmSync(scratch, { recursive: true, force: true });
  console.log(`\nstopped by ${signal}: ${CHECK_BAN} restored`);
  process.exit(signal === 'SIGINT' ? 130 : 143);
}

// A thrown error, or any exit not through stop(), still restores (the exit handler runs synchronously).
process.on('exit', restore);
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => stop(signal));

/** Lets a signal that arrived while a spec ran be handled before the next step. */
const tick = () => new Promise((resolve) => setImmediate(resolve));

/** Runs the spec; returns { name -> { status, assertion } } and whether the suite ran. */
function runSpec({ cwd, spec }, names) {
  const out = join(scratch, `jest-${Date.now()}-${Math.random().toString(36).slice(2)}.json`);
  const run = spawnSync(
    'npx',
    ['jest', spec, '--ci', '--json', `--outputFile=${out}`, '--silent'],
    {
      cwd,
      encoding: 'utf8',
      env: { ...process.env, CI: '1' },
    },
  );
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

let problems = 0;
const rows = [];

const specOf = (mutant) => mutant.spec ?? ROWS_SPEC;

console.log('-- control run (unmutated)');
let controlCount = 0;
for (const spec of [ROWS_SPEC, UNIT_SPEC]) {
  const controlNames = [
    ...new Set(selected.filter((m) => specOf(m) === spec).flatMap((m) => m.kills)),
  ];
  if (controlNames.length === 0) continue;
  const control = runSpec(spec, controlNames);
  await tick();
  for (const name of controlNames) {
    if (!control.ran || control.results[name].status !== 'passed') {
      problems += 1;
      console.log(
        `FAIL control: ${spec.spec} "${name}" is ${control.ran ? control.results[name].status : 'not run'} on the unmutated code`,
      );
    }
  }
  controlCount += controlNames.length;
}
if (problems) {
  rmSync(scratch, { recursive: true, force: true });
  process.exit(1);
}
console.log(`ok control: all ${controlCount} named tests pass on the unmutated code`);

for (const mutant of selected) {
  const count = original.split(mutant.find).length - 1;
  if (count !== 1) {
    problems += 1;
    console.log(
      `FAIL ${mutant.id} ${mutant.name}: its text is found ${count} times in ${CHECK_BAN}`,
    );
    rows.push([mutant.id, mutant.name, 'NOT APPLIED']);
    continue;
  }
  mutated = true;
  writeFileSync(path, original.replace(mutant.find, mutant.replace));
  let verdict = 'SURVIVED';
  try {
    execFileSync(process.execPath, ['--check', path], { stdio: 'pipe' });
    const { ran, results } = runSpec(specOf(mutant), mutant.kills);
    const killedBy = [];
    if (!ran) {
      console.log(`   ${mutant.id}: ${specOf(mutant).spec} did not run (crash, not a kill)`);
    }
    for (const name of ran ? mutant.kills : []) {
      const result = results[name];
      if (result.status === 'failed' && result.assertion) killedBy.push(`"${name}"`);
      else if (result.status === 'failed')
        console.log(
          `   ${mutant.id}: "${name}" failed without an assertion (an error, not a kill)`,
        );
    }
    if (killedBy.length) {
      verdict = 'KILLED';
      console.log(
        `ok ${mutant.id} ${mutant.name}: killed by ${killedBy.length} of ${mutant.kills.length} named rows`,
      );
    } else {
      problems += 1;
      console.log(`FAIL ${mutant.id} ${mutant.name}: survived`);
    }
  } catch (error) {
    problems += 1;
    verdict = 'INVALID';
    console.log(`FAIL ${mutant.id} ${mutant.name}: ${error.message.split('\n')[0]} (not a kill)`);
  } finally {
    restore();
  }
  rows.push([mutant.id, mutant.name, verdict]);
  await tick();
}

rmSync(scratch, { recursive: true, force: true });
if (readFileSync(path, 'utf8') !== original) {
  problems += 1;
  console.log(
    `FAIL ${CHECK_BAN} is not what it was at the start; run: git checkout -- ${CHECK_BAN}`,
  );
}
if (cleanAtStart && !gitClean()) {
  problems += 1;
  console.log(`FAIL git diff shows ${CHECK_BAN} changed by the run`);
}
console.log('\n| Mutant | What it changes | Result |\n|---|---|---|');
for (const [id, name, verdict] of rows) console.log(`| ${id} | ${name} | ${verdict} |`);
console.log(
  problems
    ? `\nmutation check: ${problems} problem(s)`
    : `\nmutation check: all ${rows.length} mutants killed`,
);
process.exit(problems ? 1 : 0);
