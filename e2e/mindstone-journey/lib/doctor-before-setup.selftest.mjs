// Self-test of S2's doctor judging (lib/doctor-before-setup.js). Before setup, the documented failure
// (`routing.mode: No model configured`) passes, and only that one: every other shape must fail, each with a reason.
//
//   node doctor-before-setup.selftest.mjs
import { createRequire } from 'node:module';
import assert from 'node:assert/strict';

const require = createRequire(import.meta.url);
const { judgeDoctorBeforeSetup, predatesSetupFailure } = require('./doctor-before-setup.js');

const doctor = (lines, summary, result) => `🔶 MindStone-Agent doctor\n\n${lines.join('\n')}\n\nSummary: ${summary}\nResult: ${result}\n`;
const pass = (id) => `✓ [pass] ${id}: fine`;
const warn = (id) => `! [warn] ${id}: heads up\n    some detail`;
const fail = (id, title) => `✗ [fail] ${id}: ${title}\n    detail with the fix`;
const documented = fail('routing.mode', 'No model configured');

const OLD = '0.3.10-beta';
const cases = [
  // accepted
  ['the documented failure alone', doctor([pass('config.parse'), warn('memory.sqlite'), documented], '1 pass, 1 warn, 1 fail, 0 info', 'failed'), true],
  ['the documented failure with colour codes', doctor([pass('config.parse'), documented.replace('[fail]', '\u001b[31m[fail]\u001b[0m')], '1 pass, 0 warn, 1 fail, 0 info', 'failed'), true],
  ['an older gateway (0.3.10-beta): no failure, Result: ok', doctor([pass('config.parse'), warn('routing.mode')], '1 pass, 1 warn, 0 fail, 0 info', 'ok'), true, OLD],
  ['a gateway at the first release with the failure, printing Result: ok, has regressed', doctor([pass('config.parse'), warn('routing.mode')], '1 pass, 1 warn, 0 fail, 0 info', 'ok'), false, '0.3.11-beta'],
  ['a newer gateway printing Result: ok has regressed', doctor([pass('config.parse')], '1 pass, 0 warn, 0 fail, 0 info', 'ok'), false, '0.4.0'],
  ['a gateway whose version is unknown, printing Result: ok, is refused', doctor([pass('config.parse')], '1 pass, 0 warn, 0 fail, 0 info', 'ok'), false, undefined],
  ['a version that does not parse is refused', doctor([pass('config.parse')], '1 pass, 0 warn, 0 fail, 0 info', 'ok'), false, 'main'],
  ['the documented failure passes at any version', doctor([documented], '0 pass, 0 warn, 1 fail, 0 info', 'failed'), true, '0.4.0'],
  // refused
  ['the documented failure and another failure', doctor([documented, fail('config.parse', 'Config parses')], '0 pass, 0 warn, 2 fail, 0 info', 'failed'), false],
  ['another failure alone, with Result: failed', doctor([pass('routing.mode'), fail('gateway.auth', 'Gateway auth')], '1 pass, 0 warn, 1 fail, 0 info', 'failed'), false],
  ['routing.mode failing for another reason', doctor([fail('routing.mode', 'Routing mode is valid')], '0 pass, 0 warn, 1 fail, 0 info', 'failed'), false],
  ['the documented failure twice', doctor([documented, documented], '0 pass, 0 warn, 2 fail, 0 info', 'failed'), false],
  ['a failure shown but Result: ok', doctor([documented], '0 pass, 0 warn, 1 fail, 0 info', 'ok'), false],
  ['Result: failed with no failure line', doctor([pass('config.parse')], '1 pass, 0 warn, 0 fail, 0 info', 'failed'), false],
  ['a summary that disagrees with the lines', doctor([documented], '0 pass, 0 warn, 3 fail, 0 info', 'failed'), false],
  ['no Result line', `${documented}\nSummary: 0 pass, 0 warn, 1 fail, 0 info\n`, false],
  ['empty output', '', false],
  ['the title only, on a warning line, from an older gateway', doctor([warn('routing.mode').replace('heads up', 'No model configured')], '0 pass, 1 warn, 0 fail, 0 info', 'ok'), true, OLD], // not a failure: the older shape
];

let failed = 0;
for (const [name, output, want, version] of cases) {
  const verdict = judgeDoctorBeforeSetup(output, version);
  try {
    assert.equal(verdict.ok, want, `${name}: expected ${want ? 'accepted' : 'refused'}, got ${verdict.ok} (${verdict.kind}; ${verdict.problems.join('; ')})`);
    if (!want) assert.ok(verdict.problems.length > 0, `${name}: a refusal must say why`);
    console.log(`ok: ${name}`);
  } catch (error) {
    failed += 1;
    console.log(`FAIL: ${error.message}`);
  }
}
for (const [v, want] of [['0.3.10-beta', true], ['0.3.9-beta', true], ['0.2.99', true], ['v0.3.10', true], ['0.3.11-beta', false], ['0.3.11', false], ['0.10.0', false], ['1.0.0', false], ['', false], ['x', false]]) {
  if (predatesSetupFailure(v) !== want) { failed += 1; console.log(`FAIL: predatesSetupFailure(${JSON.stringify(v)}) should be ${want}`); }
}
if (failed) {
  console.log(`doctor-before-setup self-test FAILED: ${failed} of ${cases.length}`);
  process.exit(1);
}
console.log(`doctor-before-setup self-test passed: ${cases.length} cases`);
