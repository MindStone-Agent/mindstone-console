// What `mindstone doctor` may say on a fresh install, before setup (MindStone-Agent #561, PR #569).
//
// A gateway that has no model or routing set up reports ONE failure, `routing.mode: No model configured`, and so ends with
// `Result: failed`. That failure is documented and expected until the Console's guided setup finishes, and S2 accepts it.
// It accepts nothing else: any other failure line, a second failure, a different title on the routing.mode line, or a
// summary that disagrees with the lines fails S2. An older gateway (before #561) ends with `Result: ok` and no failure
// there; that is accepted too, labelled, but ONLY when the gateway under test does not contain #569's module
// (`packages/mindstone-core/src/routing/setup-incomplete.ts`, or its built `dist/routing/setup-incomplete.js`). With the
// module present, a `Result: ok` on a placeholder install is a regression and fails S2. This is a feature check, not a
// version guess: the release that carries #569 isn't known in advance.
//
// ORDER: the doctor's output is judged FIRST. The documented failure passes whether or not the gateway could be read; the
// module's presence is consulted only for `Result: ok`, and only that case fails closed when presence is unknown.
// `setupModule` is "present", "absent" or "unreadable" (anything else counts as unreadable).
//
//   node doctor-before-setup.js <doctor output file> <present|absent|unreadable>   (DOCTOR_MODULE_STATE may stand in for the argument)   prints "ok <kind>" and exits 0, or the problems and exits 1
'use strict';

const ANSI = /\u001b\[[0-9;]*m/g;
const FAIL_LINE = /^\s*\S+\s+\[fail\]\s+(\S+):\s*(.*?)\s*$/;

function judgeDoctorBeforeSetup(output, setupModule) {
  const text = String(output ?? '').replace(ANSI, '');
  const lines = text.split(/\r?\n/);
  const problems = [];
  const failures = lines.map((line) => FAIL_LINE.exec(line)).filter(Boolean).map((m) => ({ id: m[1], title: m[2] }));
  const result = lines.map((line) => /^Result: (ok|failed)\s*$/.exec(line)).filter(Boolean).map((m) => m[1]);
  const summary = lines.map((line) => /^Summary: .*?(\d+) fail\b/.exec(line)).filter(Boolean).map((m) => Number(m[1]));
  if (result.length !== 1) problems.push(`expected one "Result:" line, found ${result.length}`);
  if (summary.length !== 1) problems.push(`expected one "Summary:" line, found ${summary.length}`);
  if (summary.length === 1 && summary[0] !== failures.length) problems.push(`the summary counts ${summary[0]} failures but ${failures.length} failure lines are shown`);
  if (problems.length) return { ok: false, kind: 'unreadable', problems };
  if (failures.length === 0) {
    if (result[0] !== 'ok') return { ok: false, kind: 'failed without a failure line', problems: ['Result: failed but no failure line is shown'] };
    // The module's presence matters ONLY here, for a doctor that shows no failure and says Result: ok.
    if (setupModule === 'absent') return { ok: true, kind: 'older gateway (no setup-incomplete module in the gateway under test): no failure, Result: ok', problems: [] };
    if (setupModule === 'present') return { ok: false, kind: 'no failure shown', problems: ['no failure shown: a gateway with the setup-incomplete module must report routing.mode: No model configured before setup (Result: ok is a regression)'] };
    return { ok: false, kind: 'presence unknown', problems: ['Result: ok with no failure, and the gateway under test could not be read to tell whether it has the setup-incomplete module: S2 cannot accept it'] };
  }
  const others = failures.filter((f) => !(f.id === 'routing.mode' && f.title === 'No model configured'));
  if (others.length) problems.push(`a failure other than "routing.mode: No model configured": ${others.map((f) => `${f.id}: ${f.title}`).join('; ')}`);
  if (failures.length !== 1) problems.push(`expected exactly one failure, found ${failures.length}`);
  if (result[0] !== 'failed') problems.push(`a failure is shown but the result is "${result[0]}"`);
  return problems.length ? { ok: false, kind: 'unexpected failure', problems } : { ok: true, kind: 'the documented pre-setup failure: routing.mode: No model configured', problems: [] };
}

module.exports = { judgeDoctorBeforeSetup };

if (require.main === module) {
  const verdict = judgeDoctorBeforeSetup(require('node:fs').readFileSync(process.argv[2], 'utf8'), process.argv[3]);
  if (verdict.ok) {
    console.log(`ok ${verdict.kind}`);
  } else {
    console.log(verdict.problems.join('; '));
    process.exit(1);
  }
}
