// Self-test of S2's doctor judging (lib/doctor-before-setup.js). Before setup, the documented failure
// (`routing.mode: No model configured`) passes, and only that one: every other shape must fail, each with a reason.
//
//   node doctor-before-setup.selftest.mjs
import { createRequire } from 'node:module';
import assert from 'node:assert/strict';

const require = createRequire(import.meta.url);
const { judgeDoctorBeforeSetup } = require(process.env.DOCTOR_MODULE ?? './doctor-before-setup.js');

const doctor = (lines, summary, result) => `🔶 MindStone-Agent doctor\n\n${lines.join('\n')}\n\nSummary: ${summary}\nResult: ${result}\n`;
const pass = (id) => `✓ [pass] ${id}: fine`;
const warn = (id) => `! [warn] ${id}: heads up\n    some detail`;
const fail = (id, title) => `✗ [fail] ${id}: ${title}\n    detail with the fix`;
const documented = fail('routing.mode', 'No model configured');

const ABSENT = 'absent'; // the checkout has no setup-incomplete module
const PRESENT = 'present'; // it does
const cases = [
  // accepted
  ['the documented failure alone', doctor([pass('config.parse'), warn('memory.sqlite'), documented], '1 pass, 1 warn, 1 fail, 0 info', 'failed'), true],
  ['the documented failure with colour codes', doctor([pass('config.parse'), documented.replace('[fail]', '\u001b[31m[fail]\u001b[0m')], '1 pass, 0 warn, 1 fail, 0 info', 'failed'), true],
  ['module absent, no failure, Result: ok: an older gateway passes', doctor([pass('config.parse'), warn('routing.mode')], '1 pass, 1 warn, 0 fail, 0 info', 'ok'), true, ABSENT],
  ['module present, no failure, Result: ok: a regression fails', doctor([pass('config.parse'), warn('routing.mode')], '1 pass, 1 warn, 0 fail, 0 info', 'ok'), false, PRESENT],
  ['module present, the documented failure passes', doctor([documented], '0 pass, 0 warn, 1 fail, 0 info', 'failed'), true, PRESENT],
  ['checkout unreadable, no failure, Result: ok fails closed', doctor([pass('config.parse')], '1 pass, 0 warn, 0 fail, 0 info', 'ok'), false, 'unreadable'],
  ['unreadable checkout, the documented failure passes (the doctor is judged first)', doctor([documented], '0 pass, 0 warn, 1 fail, 0 info', 'failed'), true, 'unreadable'],
  ['presence not a known value, the documented failure passes', doctor([documented], '0 pass, 0 warn, 1 fail, 0 info', 'failed'), true, 'maybe'],
  ['presence not a known value, Result: ok fails closed', doctor([pass('config.parse')], '1 pass, 0 warn, 0 fail, 0 info', 'ok'), false, 'maybe'],
  ['stack mode, module present in the container, Result: ok fails', doctor([pass('config.parse'), warn('routing.mode')], '1 pass, 1 warn, 0 fail, 0 info', 'ok'), false, 'present'],
  ['stack mode, module absent in the container, Result: ok passes, labelled', doctor([pass('config.parse'), warn('routing.mode')], '1 pass, 1 warn, 0 fail, 0 info', 'ok'), true, 'absent'],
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
  ['the title only, on a warning line, from an older gateway', doctor([warn('routing.mode').replace('heads up', 'No model configured')], '0 pass, 1 warn, 0 fail, 0 info', 'ok'), true, ABSENT], // not a failure: the older shape
];

let failed = 0;
for (const [name, output, want, state = PRESENT] of cases) {
  const verdict = judgeDoctorBeforeSetup(output, state);
  try {
    assert.equal(verdict.ok, want, `${name}: expected ${want ? 'accepted' : 'refused'}, got ${verdict.ok} (${verdict.kind}; ${verdict.problems.join('; ')})`);
    if (!want) assert.ok(verdict.problems.length > 0, `${name}: a refusal must say why`);
    if (want && state === 'absent' && verdict.kind.includes('older gateway') === false && /Result: ok/.test(output)) assert.fail(`${name}: an older gateway's pass must be labelled`);
    console.log(`ok: ${name}`);
  } catch (error) {
    failed += 1;
    console.log(`FAIL: ${error.message}`);
  }
}
if (failed) {
  console.log(`doctor-before-setup self-test FAILED: ${failed} of ${cases.length}`);
  process.exit(1);
}
console.log(`doctor-before-setup self-test passed: ${cases.length} cases`);
