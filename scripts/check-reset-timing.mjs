#!/usr/bin/env node
/**
 * Checks that no password-reset case skips the work the others do (console #318): it times the
 * real routers (api/test/timing/passwordReset.timing.js) and compares the medians of the cases on
 * each route. A gap the size of a skipped hash or compare fails it; smaller differences pass. The
 * cases:
 * - the request route: an account, no account, an account that signs in elsewhere, a non-string
 *   address, a tenant account, and a tenant account its tenant's domain rule blocks;
 * - the submission route: a wrong token, no link, no account, a spent link and an expired link.
 *   A valid link is not compared: its answer is a different one, and only the link's holder has it.
 *
 * Every case must give the same answer as the others on its route, and the gap between a route's
 * slowest and fastest median must be within the margin: max(10 ms, 0.4 x the slowest median in the
 * same attempt). The margin scales with the runner's speed and load; work skipped for one case
 * leaves a gap of a whole token hash or compare, about 1.0 x the slowest median. An attempt passes
 * when both routes are within the margin; the check passes when one of up to 3 attempts does.
 * Each attempt is a fresh process with its own shuffled order.
 *
 * It measures only on a quiet runner. It reads the 1-minute load average before the first
 * measurement and again after the last one. When either reading is 8 or more, it prints
 * "not measured: load <value>" (the higher reading) and exits 75, with no pass or fail; the run is
 * repeated once the load is down. The limit of 8 is set for a 20-core gate machine, and the
 * check's own processes count toward the second reading.
 *
 * Each run draws its own shuffle seed and prints it, and attempt k uses the seed plus k - 1. Each
 * attempt prints its seed and a fingerprint of its case order; `--seed N` repeats a run's orders.
 *
 * Needs the packages built (npm run build:data-schemas && npm run build:api). Exits 0 when an
 * attempt passes, 1 on a gap or a differing answer, 2 on bad usage or a run that failed, and 75
 * when the load stopped it (not measured).
 *
 *   npm run check:reset-timing
 *   npm run check:reset-timing -- --requests 50 --attempts 3
 *   npm run check:reset-timing -- --seed 123456789   # the case orders of the run that printed it
 *   npm run check:reset-timing:selftest              # the load rule and the seed
 * MINDSTONE_SMOKE_PORT_BASE, when set, puts the app on base+20 and its database on base+30, or on
 * the next free port after each (up to 10); a port in use is never taken from its holder. Each
 * attempt prints the two ports it used, and a run outside those ranges fails (its own self-test).
 */
import { spawnSync } from 'node:child_process';
import { randomInt } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { loadavg, tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const SPEC = 'test/timing/passwordReset.timing.js';
const FLOOR_MS = 10;
const RATIO = 0.4;
/** At this 1-minute load average or more nothing is measured. Set for a 20-core gate machine. */
const LOAD_LIMIT = 8;
/**
 * The exit code of a run the load stopped (EX_TEMPFAIL): not 0, 1 or 2, which this script uses for
 * its results, and not 3, which a runner may use for its own refusal to start.
 */
const NOT_MEASURED = 75;
const SEED_MAX = 2 ** 31 - 1;

const options = { requests: 30, warm: 5, attempts: 3, seed: 0 };
const args = process.argv.slice(2);
for (let i = 0; i < args.length; i += 1) {
  const name = args[i].replace(/^--/, '');
  const value = Number(args[i + 1]);
  if (
    !(name in options) ||
    !Number.isInteger(value) ||
    value < 1 ||
    (name === 'seed' && value > SEED_MAX)
  ) {
    console.log(
      `usage: node scripts/check-reset-timing.mjs [--requests N] [--warm N] [--attempts N] [--seed N, 1 to ${SEED_MAX}] (got ${JSON.stringify(args[i])})`,
    );
    process.exit(2);
  }
  options[name] = value;
  i += 1;
}

/**
 * The 1-minute load average at the 'START' or 'END' reading. The self-test sets
 * RESET_TIMING_SELF_TEST_LOAD_START or RESET_TIMING_SELF_TEST_LOAD_END to force a reading. A
 * forced value can only raise the real reading, never lower it, so setting one can't turn a busy
 * runner into a measured run. A real reading that isn't a number counts as busy.
 */
function readLoad(when) {
  const real = loadavg()[0];
  const forced = Number(process.env[`RESET_TIMING_SELF_TEST_LOAD_${when}`]);
  return Math.max(Number.isFinite(real) ? real : Infinity, Number.isFinite(forced) ? forced : 0);
}

let scratch = null;

/** Prints the higher load reading and exits with NOT_MEASURED: nothing is judged. */
function notMeasured(load) {
  console.log(`not measured: load ${load.toFixed(2)}`);
  console.log(
    `nothing was judged (the limit is ${LOAD_LIMIT}); run it again once the load is down`,
  );
  if (scratch) {
    rmSync(scratch, { recursive: true, force: true });
  }
  process.exit(NOT_MEASURED);
}

const seed = options.seed || randomInt(1, SEED_MAX + 1);
console.log(`seed ${seed}: run with --seed ${seed} for the same case orders`);
const startLoad = readLoad('START');
console.log(`load at start ${startLoad.toFixed(2)} (limit ${LOAD_LIMIT})`);
if (startLoad >= LOAD_LIMIT) {
  notMeasured(startLoad);
}

const portBase = Number(process.env.MINDSTONE_SMOKE_PORT_BASE || 0);
scratch = mkdtempSync(join(tmpdir(), 'check-reset-timing-'));

/** Runs one measuring process; returns its results, or null when it failed to run. */
function measure(attempt) {
  const out = join(scratch, `attempt-${attempt}.json`);
  const run = spawnSync('npx', ['jest', '--ci', '--runInBand', '--testMatch', `**/${SPEC}`], {
    cwd: join(ROOT, 'api'),
    encoding: 'utf8',
    env: {
      ...process.env,
      RESET_TIMING_OUT: out,
      RESET_TIMING_N: String(options.requests),
      RESET_TIMING_WARM: String(options.warm),
      RESET_TIMING_SEED: String(seed + attempt - 1),
      RESET_TIMING_PORT: portBase ? String(portBase + 20) : '0',
      RESET_TIMING_MONGO_PORT: portBase ? String(portBase + 30) : '',
    },
  });
  if (run.signal) {
    console.log(`stopped by ${run.signal}`);
    rmSync(scratch, { recursive: true, force: true });
    process.exit(2);
  }
  try {
    const result = JSON.parse(readFileSync(out, 'utf8'));
    if (run.status !== 0) throw new Error(`jest exited ${run.status}`);
    return result;
  } catch (error) {
    console.log(`attempt ${attempt}: the measuring run failed (${error.message})`);
    console.log((run.stderr || run.stdout || '').split('\n').slice(-30).join('\n'));
    return null;
  }
}

/** Compares one route's cases; returns whether they are within the margin and give one answer. */
function judge(route, cases) {
  const names = Object.keys(cases);
  const medians = names.map((name) => cases[name].median);
  const slowest = Math.max(...medians);
  const fastest = Math.min(...medians);
  const gap = slowest - fastest;
  const margin = Math.max(FLOOR_MS, RATIO * slowest);
  const answers = new Set(names.flatMap((name) => Object.keys(cases[name].answers)));
  for (const name of names) {
    const { median, p10, p90, n } = cases[name];
    console.log(
      `  ${route.padEnd(7)} ${name.padEnd(17)} median ${median.toFixed(2).padStart(8)} ms  (p10 ${p10.toFixed(2)}, p90 ${p90.toFixed(2)}, n ${n})`,
    );
  }
  const timed = gap <= margin;
  const same = answers.size === 1;
  console.log(
    `  ${route.padEnd(7)} gap ${gap.toFixed(2)} ms, margin ${margin.toFixed(2)} ms: ${timed ? 'within' : 'GAP'}` +
      (same ? '' : `; answers differ: ${[...answers].map((a) => JSON.stringify(a)).join(' | ')}`),
  );
  return timed && same;
}

let passed = false;
let failedRuns = 0;
for (let attempt = 1; attempt <= options.attempts && !passed; attempt += 1) {
  console.log(
    `attempt ${attempt} of ${options.attempts}: seed ${seed + attempt - 1}, ${options.requests} requests per case after ${options.warm} warm-up passes`,
  );
  const result = measure(attempt);
  if (!result) {
    failedRuns += 1;
    continue;
  }
  console.log(`  ports: app ${result.ports?.app}, database ${result.ports?.database}`);
  console.log(
    `  case order (seed ${result.seed}): request ${result.order?.request}, submit ${result.order?.submit}`,
  );
  const request = judge('request', result.request);
  const submit = judge('submit', result.submit);
  passed = request && submit;
  console.log(
    `attempt ${attempt}: ${passed ? 'within the margin' : 'a gap or a differing answer'}`,
  );
}

/** After the last measurement: a load that rose during the run means nothing is judged. */
const endLoad = readLoad('END');
console.log(`load at end ${endLoad.toFixed(2)}`);
if (Math.max(startLoad, endLoad) >= LOAD_LIMIT) {
  notMeasured(Math.max(startLoad, endLoad));
}

rmSync(scratch, { recursive: true, force: true });
if (passed) {
  console.log('check:reset-timing: pass');
  process.exit(0);
}
console.log(
  failedRuns === options.attempts
    ? 'check:reset-timing: no attempt ran'
    : 'check:reset-timing: FAIL (a gap or a differing answer in every attempt)',
);
process.exit(failedRuns === options.attempts ? 2 : 1);
