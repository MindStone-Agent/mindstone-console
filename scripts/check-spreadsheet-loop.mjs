#!/usr/bin/env node
/**
 * Gate script, run on a dedicated machine; CI doesn't run it. It checks that the server keeps
 * answering while it reads a large spreadsheet, by the clock (console #312, #340). CI checks the
 * rule itself by counting work instead (spreadsheet.loop.spec.ts: the sheet is read in a reader
 * process of its own, and the server answers while that reader is held), because a time bound
 * measured on a shared CI runner can read just over its bound under load.
 *
 * Each attempt is a fresh process (packages/api/src/files/documents/spreadsheet.loop.timing.ts)
 * that reads a 249,980-cell sheet with the real document parser, 5 times by default, while a
 * separate process sends GET /ping to the same server every 25 ms. A run's value is the slowest
 * ping sent while the sheet was read. An attempt passes when:
 * - the median of its runs' values is under 150 ms;
 * - every run was answered 200;
 * - every run had at least 3 pings sent while the sheet was read.
 * The check passes when one of up to 3 attempts passes. With the sheet read on the server's own
 * thread, a run's slowest ping is the whole read, several times the bound.
 *
 * Margin, measured on a dedicated machine under normal load: attempt medians of 1.4 to 47.5 ms over
 * 20 runs, so the bound has about 3 times headroom; with the read on the server's thread, attempt
 * medians of 692.9 ms and more, about 4.6 times over it.
 *
 * Needs the packages built (npm run build:data-provider && npm run build:data-schemas && npm run
 * build:api). Exits 0 when an attempt passes, 1 when every attempt fails, 2 on bad usage or when no
 * attempt ran.
 *
 *   npm run check:spreadsheet-loop
 *   npm run check:spreadsheet-loop -- --runs 5 --attempts 3
 *   npm run check:spreadsheet-loop -- --read-on-thread   # must FAIL, exit 1
 * --read-on-thread reads the sheet on the server's own thread instead of in the reader process,
 * to show the check fails on that tree: the timing file swaps in an in-process read for that run
 * only, and no source file changes.
 * MINDSTONE_SMOKE_PORT_BASE, when set, puts the server on base+50, or on the next free port up to
 * base+59; a port in use is never taken from its holder. Unset, it takes any free port.
 */
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const SPEC = 'src/files/documents/spreadsheet.loop.timing.ts';
const BOUND_MS = 150;
const MIN_OVERLAPPING_PINGS = 3;

const options = { runs: 5, attempts: 3 };
let readOnThread = false;
const args = process.argv.slice(2);
for (let i = 0; i < args.length; i += 1) {
  if (args[i] === '--read-on-thread') {
    readOnThread = true;
    continue;
  }
  const name = args[i].replace(/^--/, '');
  const value = Number(args[i + 1]);
  if (!(name in options) || !Number.isInteger(value) || value < 1) {
    console.log(
      `usage: node scripts/check-spreadsheet-loop.mjs [--runs N] [--attempts N] [--read-on-thread] (got ${JSON.stringify(args[i])})`,
    );
    process.exit(2);
  }
  options[name] = value;
  i += 1;
}

const portBase = Number(process.env.MINDSTONE_SMOKE_PORT_BASE || 0);
const scratch = mkdtempSync(join(tmpdir(), 'check-spreadsheet-loop-'));

/** Runs one measuring process; returns its runs, or null when it failed to run. */
function measure(attempt) {
  const out = join(scratch, `attempt-${attempt}.json`);
  const run = spawnSync(
    'npx',
    ['jest', '--ci', '--runInBand', '--coverage=false', '--testMatch', `**/${SPEC}`],
    {
      cwd: join(ROOT, 'packages/api'),
      encoding: 'utf8',
      env: {
        ...process.env,
        SPREADSHEET_LOOP_OUT: out,
        SPREADSHEET_LOOP_RUNS: String(options.runs),
        SPREADSHEET_LOOP_PORT: portBase ? String(portBase + 50) : '0',
        SPREADSHEET_LOOP_PORTS: '10',
        SPREADSHEET_LOOP_READ_ON_THREAD: readOnThread ? '1' : '',
      },
    },
  );
  if (run.signal) {
    console.log(`stopped by ${run.signal}`);
    rmSync(scratch, { recursive: true, force: true });
    process.exit(2);
  }
  try {
    const result = JSON.parse(readFileSync(out, 'utf8'));
    if (run.status !== 0) throw new Error(`jest exited ${run.status}`);
    if (!Array.isArray(result.runs) || result.runs.length !== options.runs) {
      throw new Error(`expected ${options.runs} runs, got ${result.runs?.length}`);
    }
    return result;
  } catch (error) {
    console.log(`attempt ${attempt}: the measuring run failed (${error.message})`);
    console.log((run.stderr || run.stdout || '').split('\n').slice(-30).join('\n'));
    return null;
  }
}

const median = (values) => {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
};

if (readOnThread) {
  console.log(
    "read-on-thread: on; the sheet is read on the server's own thread, so the check must fail",
  );
}
let passed = false;
let failedRuns = 0;
for (let attempt = 1; attempt <= options.attempts && !passed; attempt += 1) {
  console.log(`attempt ${attempt} of ${options.attempts}: ${options.runs} runs`);
  const result = measure(attempt);
  if (!result) {
    failedRuns += 1;
    continue;
  }
  for (const [i, r] of result.runs.entries()) {
    console.log(
      `  run ${i + 1}: status ${r.status}, slowest ping ${r.slowestMs.toFixed(1).padStart(7)} ms, ${String(r.overlapping).padStart(3)} pings while read (of ${r.sent}), read ${r.extractMs} ms`,
    );
  }
  const value = median(result.runs.map((r) => r.slowestMs));
  const statuses = result.runs.every((r) => r.status === 200);
  const overlapping = result.runs.every((r) => r.overlapping >= MIN_OVERLAPPING_PINGS);
  const timed = value < BOUND_MS;
  passed = timed && statuses && overlapping;
  console.log(
    `  median slowest ping ${value.toFixed(1)} ms, bound ${BOUND_MS} ms: ${timed ? 'within' : 'OVER'}` +
      (statuses ? '' : '; a run was not answered 200') +
      (overlapping ? '' : `; a run had fewer than ${MIN_OVERLAPPING_PINGS} pings while read`),
  );
  console.log(`attempt ${attempt}: ${passed ? 'pass' : 'fail'} (port ${result.port})`);
}

rmSync(scratch, { recursive: true, force: true });
if (passed) {
  console.log('check:spreadsheet-loop: pass');
  process.exit(0);
}
console.log(
  failedRuns === options.attempts
    ? 'check:spreadsheet-loop: no attempt ran'
    : 'check:spreadsheet-loop: FAIL (over the bound, or a run not answered or too short, in every attempt)',
);
process.exit(failedRuns === options.attempts ? 2 : 1);
