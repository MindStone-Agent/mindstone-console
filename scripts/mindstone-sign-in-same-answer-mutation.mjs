#!/usr/bin/env node
/**
 * Mutation check for console #357's rules:
 * - local sign-in and the Admin sign-in give one answer to a wrong password, an address with no
 *   account, an account without a password here and a banned account;
 * - the ban check on those two routes reads the IP only, not the address, and the account's ban is
 *   read once the password matches, so a banned account with the right password gets the one answer
 *   even when it is also disabled or unverified;
 * - the ban check on the two-factor step and the Admin session refresh reads no address either, so a
 *   banned account's address gets the answer an unknown address gets there;
 * - every refusal does one password compare, against a stand-in hash at the cost stored passwords are
 *   hashed at, read from the one shared setting; it is answered only once that compare finishes, and
 *   the stand-in is made once per process;
 * - the sign-in page shows the new English text for that answer.
 * Each mutant breaks one part in the real code; a row named for it must then fail on an assertion. A
 * mutant counts as killed only when all of this holds:
 * - each of its texts is found exactly once and replaced (otherwise the harness fails: the mutant is
 *   stale);
 * - each file it changes parses (`node --check` for a .js file, `JSON.parse` for a .json file);
 * - one of its named rows fails with an assertion (jest's matcher result), in a suite that ran; a suite
 *   that failed to run, or a test that died on an error, is NOT a kill;
 * - the same named rows pass on the unmutated code (the control run, done first, once per spec).
 * Rows are named by the start of their test title. Every mutant must be killed (a mutant marked
 * `mayLive` would be reported and not counted; none is).
 * Every file is restored after each mutant, and also when the run stops early: on SIGINT (Ctrl-C) or
 * SIGTERM, on a thrown error, or on any other exit. At the end each file must be byte for byte what it
 * was at the start, and if git saw it unchanged at the start, git must see it unchanged at the end.
 *
 *   node scripts/mindstone-sign-in-same-answer-mutation.mjs              # every mutant
 *   node scripts/mindstone-sign-in-same-answer-mutation.mjs --only M1    # mutants with these ids (or names containing them)
 * A filter that matches no mutant fails (exit 1), so a typo can't pass as "all killed".
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

const STRATEGY = 'api/strategies/localStrategy.js';
const LOGIN = 'api/server/controllers/auth/LoginController.js';
const AUTH_ROUTES = 'api/server/routes/auth.js';
const ADMIN_ROUTES = 'api/server/routes/admin/auth.js';
const ENGLISH = 'client/src/locales/en/translation.json';

const ROWS_SPEC = { cwd: join(ROOT, 'api'), spec: 'server/routes/auth.signInSameAnswer.test.js' };
const ROUNDS_SPEC = { cwd: join(ROOT, 'api'), spec: 'strategies/localStrategy.rounds.spec.js' };
const DOOR_SPEC = { cwd: join(ROOT, 'api'), spec: 'server/routes/auth.accountBan.test.js' };
const BAN_CHECK_SPEC = {
  cwd: join(ROOT, 'api'),
  spec: 'server/routes/auth.checkBan.oneString.test.js',
};
const PAGE_SPEC = {
  cwd: join(ROOT, 'client'),
  spec: 'src/components/Auth/__tests__/Login.spec.tsx',
};

const LOCAL = 'POST /api/auth/login:';
const ADMIN = 'POST /api/admin/login/local:';
const both = (row) => [`${row} ${LOCAL}`, `${row} ${ADMIN}`];
const LOG_FAILED =
  'logger.error(`[Login] [Login failed] [Username: ${email}] [Request-IP: ${req.ip}]`);';
/** The refusal after one strategy branch's log line. */
const refusalAfter = (title) =>
  `'Passport Local Strategy - ${title}', ${title === 'Password does not match' ? '{ isMatch }' : '{ email }'});\n      ${LOG_FAILED}\n      return done(null, false, { message: SIGN_IN_REFUSED_MESSAGE });`;
const STAND_IN = ".hash(randomBytes(32).toString('base64'), PASSWORD_HASH_ROUNDS)";
/** One strategy branch's stand-in compare, with the log line after it. */
const standInCompare = (title) =>
  `      await bcrypt.compare(password, await getStandInHash());\n      logError('Passport Local Strategy - ${title}'`;
const STRATEGY_BAN_READ =
  "    if (await accountIsBanned(user._id)) {\n      logError('Passport Local Strategy - Account banned'";
const SIGN_IN_DOOR =
  '    if (isAccountBannedError(err)) {\n      return res.status(404).send({ message: SIGN_IN_REFUSED_MESSAGE });';
const TWO_FACTOR_DOOR =
  '      if (await accountIsBanned(req.user._id)) {\n        return res.status(404).send({ message: SIGN_IN_REFUSED_MESSAGE });';

/**
 * Each mutant: its edits (one exact replacement each), the spec its rows are in, and the rows (title
 * starts) any of which must kill it.
 */
const MUTANTS = [
  {
    id: 'M1',
    name: 'local sign-in is wired back to the ban check that reads the address',
    edits: [
      {
        file: AUTH_ROUTES,
        find: '  checkSignInBan,\n  middleware.validateEmailLogin,\n  ldapAuth',
        replace: '  middleware.checkBan,\n  middleware.validateEmailLogin,\n  ldapAuth',
      },
    ],
    kills: [`S3 ${LOCAL}`, `S4 ${LOCAL}`],
  },
  {
    id: 'M2',
    name: 'the Admin sign-in is wired back to the ban check that reads the address',
    edits: [
      {
        file: ADMIN_ROUTES,
        find: '  checkSignInBan,\n  middleware.validateEmailLogin,\n  middleware.requireLocalAuth,',
        replace:
          '  middleware.checkBan,\n  middleware.validateEmailLogin,\n  middleware.requireLocalAuth,',
      },
    ],
    kills: [`S3 ${ADMIN}`, `S4 ${ADMIN}`],
  },
  {
    id: 'M3',
    name: 'an unknown address gets its old answer again',
    edits: [
      {
        file: STRATEGY,
        find: refusalAfter('User Not Found'),
        replace: refusalAfter('User Not Found').replace(
          'SIGN_IN_REFUSED_MESSAGE',
          "'Email does not exist.'",
        ),
      },
    ],
    kills: both('S1'),
  },
  {
    id: 'M4',
    name: 'a wrong password gets its old answer again',
    edits: [
      {
        file: STRATEGY,
        find: refusalAfter('Password does not match'),
        replace: refusalAfter('Password does not match').replace(
          'SIGN_IN_REFUSED_MESSAGE',
          "'Incorrect password.'",
        ),
      },
    ],
    kills: both('S1'),
  },
  {
    id: 'M5',
    name: 'an account without a password here gets its old answer again',
    edits: [
      {
        file: STRATEGY,
        find: refusalAfter('User has no local password'),
        replace: refusalAfter('User has no local password').replace(
          'SIGN_IN_REFUSED_MESSAGE',
          "'Email does not exist.'",
        ),
      },
    ],
    kills: both('S2'),
  },
  {
    id: 'M6',
    name: 'an unknown address skips the stand-in compare',
    edits: [
      {
        file: STRATEGY,
        find: '    if (!user) {\n      await bcrypt.compare(password, await getStandInHash());\n',
        replace: '    if (!user) {\n',
      },
    ],
    kills: both('C1'),
  },
  {
    id: 'M6a',
    name: 'the unknown-address stand-in compare is not awaited',
    edits: [
      {
        file: STRATEGY,
        find: standInCompare('User Not Found'),
        replace: standInCompare('User Not Found').replace('await bcrypt', 'void bcrypt'),
      },
    ],
    kills: both('C3'),
  },
  {
    id: 'M7',
    name: 'an account without a password here skips the stand-in compare',
    edits: [
      {
        file: STRATEGY,
        find: '    if (!hasLocalPassword(user)) {\n      await bcrypt.compare(password, await getStandInHash());\n',
        replace: '    if (!hasLocalPassword(user)) {\n',
      },
    ],
    kills: both('C1'),
  },
  {
    id: 'M7a',
    name: 'the stand-in compare for an account without a password here is not awaited',
    edits: [
      {
        file: STRATEGY,
        find: standInCompare('User has no local password'),
        replace: standInCompare('User has no local password').replace(
          'await bcrypt',
          'void bcrypt',
        ),
      },
    ],
    kills: both('C3'),
  },
  {
    id: 'M8',
    name: 'the stand-in hash is made at a lower cost than stored passwords',
    edits: [
      { file: STRATEGY, find: STAND_IN, replace: STAND_IN.replace('PASSWORD_HASH_ROUNDS', '4') },
    ],
    kills: both('C1'),
  },
  {
    id: 'M8b',
    name: 'the stand-in hash is made at a fixed cost of 10, not the shared setting',
    edits: [
      { file: STRATEGY, find: STAND_IN, replace: STAND_IN.replace('PASSWORD_HASH_ROUNDS', '10') },
    ],
    spec: ROUNDS_SPEC,
    kills: ['C2 with the cost set to 5'],
  },
  {
    id: 'M8c',
    name: 'the stand-in hash is made on every refusal, not once per process',
    edits: [
      { file: STRATEGY, find: '  standInHash ??= bcrypt', replace: '  standInHash = bcrypt' },
    ],
    kills: both('C3'),
  },
  {
    id: 'M8d',
    name: 'the stand-in hash is made on every refusal through genSalt, not once per process',
    edits: [
      {
        file: STRATEGY,
        find: `  standInHash ??= bcrypt\n    ${STAND_IN}`,
        replace:
          "  standInHash = bcrypt\n    .genSalt(PASSWORD_HASH_ROUNDS)\n    .then((salt) => bcrypt.hash(randomBytes(32).toString('base64'), salt))",
      },
    ],
    kills: both('C3'),
  },
  {
    id: 'W1',
    name: 'a refusal rehashes the same stand-in value with a kept salt, so no other hash call is made per request',
    edits: [
      {
        file: STRATEGY,
        find: 'let standInHash;\n',
        replace:
          "let standInHash;\nlet keptSalt;\nconst KEPT_VALUE = randomBytes(32).toString('base64');\n",
      },
      {
        file: STRATEGY,
        find: `  standInHash ??= bcrypt\n    ${STAND_IN}`,
        replace:
          '  keptSalt ??= bcrypt.genSaltSync(PASSWORD_HASH_ROUNDS);\n  standInHash = bcrypt\n    .hash(KEPT_VALUE, keptSalt)',
      },
    ],
    kills: both('C3'),
  },
  {
    id: 'W2',
    name: 'a refusal rehashes the same stand-in value with hashSync, so only the one compare hashes per refusal',
    edits: [
      {
        file: STRATEGY,
        find: 'let standInHash;\n',
        replace:
          "let standInHash;\nlet keptSalt;\nconst KEPT_VALUE = randomBytes(32).toString('base64');\n",
      },
      {
        file: STRATEGY,
        find: `  standInHash ??= bcrypt\n    ${STAND_IN}`,
        replace:
          '  keptSalt ??= bcrypt.genSaltSync(PASSWORD_HASH_ROUNDS);\n  standInHash = Promise.resolve(bcrypt.hashSync(KEPT_VALUE, keptSalt))',
      },
    ],
    kills: both('C3'),
  },
  {
    id: 'W3',
    name: 'a refusal hashes a throwaway value besides the one compare, so nothing else hashes per refusal',
    edits: [
      {
        file: STRATEGY,
        find: `  standInHash ??= bcrypt\n    ${STAND_IN}`,
        replace: `  bcrypt.hashSync(randomBytes(32).toString('base64'), PASSWORD_HASH_ROUNDS);\n  standInHash ??= bcrypt\n    ${STAND_IN}`,
      },
    ],
    kills: both('C3'),
  },
  {
    id: 'M8e',
    name: 'the stand-in hash is made on every refusal with hashSync, not once per process',
    edits: [
      {
        file: STRATEGY,
        find: `  standInHash ??= bcrypt\n    ${STAND_IN}`,
        replace:
          "  standInHash = Promise.resolve(\n    bcrypt.hashSync(randomBytes(32).toString('base64'), PASSWORD_HASH_ROUNDS),\n  )",
      },
    ],
    kills: both('C3'),
  },
  {
    id: 'M9',
    name: "sign-in doesn't read the account's ban once the password matches",
    edits: [
      {
        file: STRATEGY,
        find: STRATEGY_BAN_READ,
        replace: STRATEGY_BAN_READ.replace('await accountIsBanned(user._id)', 'false'),
      },
    ],
    kills: [...both('X1'), ...both('X2')],
  },
  {
    id: 'M9b',
    name: "sign-in doesn't read the ban once the password matches, and the minting door answers its old text",
    edits: [
      {
        file: STRATEGY,
        find: STRATEGY_BAN_READ,
        replace: STRATEGY_BAN_READ.replace('await accountIsBanned(user._id)', 'false'),
      },
      {
        file: LOGIN,
        find: SIGN_IN_DOOR,
        replace: SIGN_IN_DOOR.replace('SIGN_IN_REFUSED_MESSAGE', "'Email does not exist.'"),
      },
    ],
    kills: both('S4'),
  },
  {
    id: 'M10',
    name: 'the sign-in minting door answers its old text',
    edits: [
      {
        file: LOGIN,
        find: SIGN_IN_DOOR,
        replace: SIGN_IN_DOOR.replace('SIGN_IN_REFUSED_MESSAGE', "'Email does not exist.'"),
      },
    ],
    spec: DOOR_SPEC,
    kills: ['L2:'],
  },
  {
    id: 'M10t',
    name: 'the two-factor temporary-token door answers its old text',
    edits: [
      {
        file: LOGIN,
        find: TWO_FACTOR_DOOR,
        replace: TWO_FACTOR_DOOR.replace('SIGN_IN_REFUSED_MESSAGE', "'Email does not exist.'"),
      },
    ],
    spec: DOOR_SPEC,
    kills: ['L3:'],
  },
  {
    id: 'M11',
    name: "the sign-in page's English text for a refused sign-in is restored",
    edits: [
      {
        file: ENGLISH,
        find: '"com_auth_error_login": "That email and password don\'t match an account. Check both and try again.",',
        replace:
          '"com_auth_error_login": "Unable to login with the information provided. Please check your credentials and try again.",',
      },
    ],
    spec: PAGE_SPEC,
    kills: ['a 404 shows'],
  },
  {
    id: 'M12',
    name: "the two-factor step's ban check reads the address again",
    edits: [
      {
        file: AUTH_ROUTES,
        find: '  middleware.twoFactorTempLimiter,\n  checkSignInBan,\n  verify2FAWithTempToken,',
        replace:
          '  middleware.twoFactorTempLimiter,\n  middleware.checkBan,\n  verify2FAWithTempToken,',
      },
    ],
    spec: BAN_CHECK_SPEC,
    kills: ['C POST /api/auth/2fa/verify-temp'],
  },
  {
    id: 'M13',
    name: "the Admin session refresh's ban check reads the address again",
    edits: [
      {
        file: ADMIN_ROUTES,
        find: "  '/oauth/refresh',\n  middleware.loginLimiter,\n  checkSignInBan,",
        replace: "  '/oauth/refresh',\n  middleware.loginLimiter,\n  middleware.checkBan,",
      },
    ],
    spec: BAN_CHECK_SPEC,
    kills: ['C POST /api/admin/oauth/refresh'],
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
      `FAIL usage: node scripts/mindstone-sign-in-same-answer-mutation.mjs [--only <ids>] (got ${JSON.stringify(arg)})`,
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

const FILES = [...new Set(MUTANTS.flatMap((m) => m.edits.map((e) => e.file)))];
const originals = Object.fromEntries(FILES.map((f) => [f, readFileSync(join(ROOT, f), 'utf8')]));
/** Whether git sees each file unchanged at the start (then it must see it unchanged at the end). */
const gitClean = (file) =>
  spawnSync('git', ['diff', '--quiet', 'HEAD', '--', file], { cwd: ROOT }).status === 0;
const cleanAtStart = Object.fromEntries(FILES.map((f) => [f, gitClean(f)]));
const scratch = mkdtempSync(join(tmpdir(), 'mindstone-sign-in-same-answer-mutation-'));
const mutated = new Set();

/** Writes each changed file back; if one can't be written, names the command that restores it. */
function restore() {
  for (const file of [...mutated]) {
    try {
      writeFileSync(join(ROOT, file), originals[file]);
      mutated.delete(file);
    } catch (error) {
      console.log(
        `FAIL could not restore ${file} (${error.message}); run: git checkout -- ${file}`,
      );
    }
  }
}

/** Stops the run at once: files restored, the scratch folder removed, exit 130 (SIGINT) or 143 (SIGTERM). */
function stop(signal) {
  restore();
  rmSync(scratch, { recursive: true, force: true });
  console.log(`\nstopped by ${signal}: every mutated file restored`);
  process.exit(signal === 'SIGINT' ? 130 : 143);
}

// A thrown error, or any exit not through stop(), still restores (the exit handler runs synchronously).
process.on('exit', restore);
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => stop(signal));

/** Lets a signal that arrived while a spec ran be handled before the next step. */
const tick = () => new Promise((resolve) => setImmediate(resolve));

/** Checks a mutated file parses; throws if it doesn't. */
function parses(file) {
  const path = join(ROOT, file);
  if (file.endsWith('.json')) {
    JSON.parse(readFileSync(path, 'utf8'));
  } else {
    execFileSync(process.execPath, ['--check', path], { stdio: 'pipe' });
  }
}

/** Runs the spec; returns, per named row, the tests whose title starts with it, and whether the suite ran. */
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
    results[name] = (suite?.assertionResults ?? [])
      .filter((r) => r.title.startsWith(name))
      .map((r) => ({
        title: r.title,
        status: r.status,
        assertion: (r.failureDetails ?? []).some((d) => d && d.matcherResult),
      }));
  }
  return { ran, results };
}

let problems = 0;
const rows = [];
const specOf = (mutant) => mutant.spec ?? ROWS_SPEC;
const SPECS = [ROWS_SPEC, ROUNDS_SPEC, DOOR_SPEC, BAN_CHECK_SPEC, PAGE_SPEC];

console.log('-- control run (unmutated)');
let controlCount = 0;
for (const spec of SPECS) {
  const controlNames = [
    ...new Set(selected.filter((m) => specOf(m) === spec).flatMap((m) => m.kills)),
  ];
  if (controlNames.length === 0) continue;
  const control = runSpec(spec, controlNames);
  await tick();
  for (const name of controlNames) {
    const found = control.ran ? control.results[name] : [];
    if (!control.ran || found.length === 0 || found.some((r) => r.status !== 'passed')) {
      problems += 1;
      let state = 'not run';
      if (control.ran) state = found.length ? found.map((r) => r.status).join(',') : 'missing';
      console.log(`FAIL control: ${spec.spec} "${name}" is ${state} on the unmutated code`);
    }
    controlCount += found.length;
  }
}
if (problems) {
  rmSync(scratch, { recursive: true, force: true });
  process.exit(1);
}
console.log(`ok control: all ${controlCount} named tests pass on the unmutated code`);

for (const mutant of selected) {
  const stale = mutant.edits.find((edit) => originals[edit.file].split(edit.find).length - 1 !== 1);
  if (stale) {
    problems += 1;
    const count = originals[stale.file].split(stale.find).length - 1;
    console.log(
      `FAIL ${mutant.id} ${mutant.name}: its text is found ${count} times in ${stale.file}`,
    );
    rows.push([mutant.id, mutant.name, 'NOT APPLIED']);
    continue;
  }
  const next = { ...originals };
  for (const edit of mutant.edits) {
    next[edit.file] = next[edit.file].replace(edit.find, () => edit.replace);
  }
  let verdict = 'SURVIVED';
  try {
    for (const edit of mutant.edits) {
      mutated.add(edit.file);
      writeFileSync(join(ROOT, edit.file), next[edit.file]);
    }
    for (const file of new Set(mutant.edits.map((e) => e.file))) parses(file);
    const { ran, results } = runSpec(specOf(mutant), mutant.kills);
    const killedBy = [];
    if (!ran) {
      console.log(`   ${mutant.id}: ${specOf(mutant).spec} did not run (crash, not a kill)`);
    }
    for (const name of ran ? mutant.kills : []) {
      for (const result of results[name]) {
        if (result.status === 'failed' && result.assertion) killedBy.push(`"${result.title}"`);
        else if (result.status === 'failed')
          console.log(
            `   ${mutant.id}: "${result.title}" failed without an assertion (an error, not a kill)`,
          );
      }
    }
    if (killedBy.length) {
      verdict = mutant.mayLive ? 'KILLED (expected to live)' : 'KILLED';
      console.log(`ok ${mutant.id} ${mutant.name}: killed by ${killedBy.join(', ')}`);
    } else if (mutant.mayLive) {
      verdict = 'LIVES (by design)';
      console.log(`ok ${mutant.id} ${mutant.name}: lives, as expected (${mutant.mayLive})`);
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
for (const file of FILES) {
  if (readFileSync(join(ROOT, file), 'utf8') !== originals[file]) {
    problems += 1;
    console.log(`FAIL ${file} is not what it was at the start; run: git checkout -- ${file}`);
  }
  if (cleanAtStart[file] && !gitClean(file)) {
    problems += 1;
    console.log(`FAIL git diff shows ${file} changed by the run`);
  }
}
const required = rows.filter(([id]) => !MUTANTS.find((m) => m.id === id).mayLive);
const killed = required.filter(([, , verdict]) => verdict === 'KILLED').length;
console.log('\n| Mutant | What it changes | Result |\n|---|---|---|');
for (const [id, name, verdict] of rows) console.log(`| ${id} | ${name} | ${verdict} |`);
console.log(
  problems
    ? `\nmutation check: ${problems} problem(s)`
    : `\nmutation check: ${killed} of ${required.length} required mutants killed; ${rows.length - required.length} reported only`,
);
process.exit(problems ? 1 : 0);
