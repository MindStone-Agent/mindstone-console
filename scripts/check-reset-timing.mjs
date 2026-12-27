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
 * Needs the packages built (npm run build:data-schemas && npm run build:api). Exits 0 when an
 * attempt passes, 1 on a gap or a differing answer, 2 on bad usage or a run that failed.
 *
 *   npm run check:reset-timing
 *   npm run check:reset-timing -- --requests 50 --attempts 3
 * MINDSTONE_SMOKE_PORT_BASE, when set, puts the app on base+20 and its database on base+30, or on
 * the next free port after each (up to 10); a port in use is never taken from its holder. Each
 * attempt prints the two ports it used, and a run outside those ranges fails (its own self-test).
 */
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const SPEC = 'test/timing/passwordReset.timing.js';
const FLOOR_MS = 10;
const RATIO = 0.4;

const options = { requests: 30, warm: 5, attempts: 3 };
const args = process.argv.slice(2);
for (let i = 0; i < args.length; i += 1) {
  const name = args[i].replace(/^--/, '');
  const value = Number(args[i + 1]);
  if (!(name in options) || !Number.isInteger(value) || value < 1) {
    console.log(
      `usage: node scripts/check-reset-timing.mjs [--requests N] [--warm N] [--attempts N] (got ${JSON.stringify(args[i])})`,
    );
    process.exit(2);
  }
  options[name] = value;
  i += 1;
}

const portBase = Number(process.env.MINDSTONE_SMOKE_PORT_BASE || 0);
const scratch = mkdtempSync(join(tmpdir(), 'check-reset-timing-'));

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
      RESET_TIMING_SEED: String(attempt),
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
    `attempt ${attempt} of ${options.attempts}: ${options.requests} requests per case after ${options.warm} warm-up passes`,
  );
  const result = measure(attempt);
  if (!result) {
    failedRuns += 1;
    continue;
  }
  console.log(`  ports: app ${result.ports?.app}, database ${result.ports?.database}`);
  const request = judge('request', result.request);
  const submit = judge('submit', result.submit);
  passed = request && submit;
  console.log(`attempt ${attempt}: ${passed ? 'pass' : 'fail'}`);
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
