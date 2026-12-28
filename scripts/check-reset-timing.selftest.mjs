#!/usr/bin/env node
/**
 * Self-test for check-reset-timing's load rule and seed (console #318). The check reads the
 * 1-minute load average before its first measurement and after its last; at 8 or more on either
 * reading it prints "not measured: load <value>" and exits 75, with no pass or fail. The cases:
 * - the start reading forced to 8: nothing is measured; exit 75 and the line;
 * - only the end reading forced to 8: the attempt is measured, then exit 75 and the line;
 * - both readings forced to 7.9 with the real load under 8: a measured run (exit 0 or 1);
 * - a real load of 8.5 with both readings forced lower (0 and -1): still exit 75 and the line,
 *   since a forced reading can only raise the real one.
 * Each run draws its own seed and prints it: two runs without --seed print different seeds, the
 * measuring run uses the printed seed, the 7.9 run given the seed the end-of-run case printed runs
 * the same case order, and the next seed runs a different one.
 * The not-measured line is matched along with the exit code: 75 without the line is a failure.
 *
 * The first, second and fourth cases replace the real reading (os.loadavg) through a preload, so
 * they hold on a runner at any load; the check itself has no way to lower its reading. The third
 * reads the real load. On a runner at 8 or more it is itself not measured: the self-test prints
 * "not measured: load <value>" and exits 75. Exits 0 when every case holds and 1 when one doesn't.
 *
 *   npm run check:reset-timing:selftest
 */
import { spawnSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const SCRIPT = join(dirname(fileURLToPath(import.meta.url)), 'check-reset-timing.mjs');
const SMALL = ['--requests', '3', '--warm', '1', '--attempts', '1'];

/** A preload that makes os.loadavg() read `load`, for the script's own import of it. */
const realLoadStub = (load) =>
  'data:text/javascript,' +
  encodeURIComponent(
    "import os from 'node:os';\n" +
      "import { syncBuiltinESMExports } from 'node:module';\n" +
      `os.loadavg = () => [${load}, ${load}, ${load}];\n` +
      'syncBuiltinESMExports();\n',
  );

/** Runs the check with the given forced readings and, when set, a stubbed real load. */
function run({ start, end, realLoad, args = [] }) {
  const env = { ...process.env };
  delete env.RESET_TIMING_SELF_TEST_LOAD_START;
  delete env.RESET_TIMING_SELF_TEST_LOAD_END;
  if (start !== undefined) env.RESET_TIMING_SELF_TEST_LOAD_START = String(start);
  if (end !== undefined) env.RESET_TIMING_SELF_TEST_LOAD_END = String(end);
  const preload = realLoad === undefined ? [] : ['--import', realLoadStub(realLoad)];
  const child = spawnSync(process.execPath, [...preload, SCRIPT, ...SMALL, ...args], {
    encoding: 'utf8',
    env,
  });
  return { status: child.status, out: `${child.stdout}${child.stderr}` };
}

const line = (out, pattern) => out.match(pattern)?.[1];
let failed = 0;
const check = (ok, label, out) => {
  if (ok) {
    console.log(`ok: ${label}`);
    return;
  }
  failed += 1;
  console.log(`FAIL: ${label}\n${out}`);
};

const refused = (result, load) =>
  result.status === 75 &&
  new RegExp(`^not measured: load ${load.replace('.', '\\.')}$`, 'm').test(result.out) &&
  !/^check:reset-timing: /m.test(result.out);

const atStart = run({ start: 8, realLoad: 0 });
check(
  refused(atStart, '8.00') && !/^attempt 1 of/m.test(atStart.out),
  'the start reading at 8: nothing is measured, the line is printed, and the exit is 75',
  atStart.out,
);

const lowered = run({ start: 0, end: -1, realLoad: 8.5 });
check(
  refused(lowered, '8.50') && !/^attempt 1 of/m.test(lowered.out),
  'a real load of 8.5 with the readings forced lower: still not measured, exit 75',
  lowered.out,
);

const seedA = line(atStart.out, /^seed (\d+): /m);
const seedB = line(lowered.out, /^seed (\d+): /m);
check(
  seedA && seedB && seedA !== seedB,
  `two runs without --seed print their own seeds (${seedA}, ${seedB})`,
  `${atStart.out}\n${lowered.out}`,
);

/** The order line of a measured attempt, with the seed the measuring run itself used. */
const ORDER = /^ {2}case order \(seed (\d+)\): (request \w+, submit \w+)$/m;

const atEnd = run({ end: 8, realLoad: 0 });
const endSeed = line(atEnd.out, /^seed (\d+): /m);
const endOrder = atEnd.out.match(ORDER);
check(
  refused(atEnd, '8.00') &&
    endSeed &&
    line(atEnd.out, /^attempt 1 of 1: seed (\d+),/m) === endSeed &&
    endOrder?.[1] === endSeed,
  'only the end reading at 8: the attempt is measured with its printed seed, then not measured, exit 75',
  atEnd.out,
);

/** The next seed, or the one before it at the top of the range. */
const nextSeed = String(Number(endSeed) < 2 ** 31 - 1 ? Number(endSeed) + 1 : Number(endSeed) - 1);
const next = run({ end: 8, realLoad: 0, args: ['--seed', nextSeed] });
const nextOrder = next.out.match(ORDER);
check(
  nextOrder?.[1] === nextSeed && endOrder && nextOrder[2] !== endOrder[2],
  `another seed, ${nextSeed}, runs a different case order`,
  next.out,
);

const quiet = run({ start: 7.9, end: 7.9, args: ['--seed', String(endSeed)] });
const busy = quiet.status === 75 && line(quiet.out, /^not measured: load (\S+)$/m);
if (busy) {
  console.log(`not measured: load ${busy} (the 7.9 case needs a real load under 8)`);
  process.exit(failed ? 1 : 75);
}
check(
  [0, 1].includes(quiet.status) &&
    /^check:reset-timing: (pass|FAIL)/m.test(quiet.out) &&
    line(quiet.out, /^attempt 1 of 1: seed (\d+),/m) === endSeed,
  `both readings at 7.9: measured (exit ${quiet.status})`,
  quiet.out,
);
const quietOrder = quiet.out.match(ORDER);
check(
  quietOrder?.[1] === endSeed && endOrder && quietOrder[2] === endOrder[2],
  `--seed ${endSeed} runs the same case order as the run that printed it (${endOrder?.[2]})`,
  quiet.out,
);

process.exit(failed ? 1 : 0);
