// What `mindstone doctor` may say on a fresh install, before setup (console #569, MindStone-Agent #561).
//
// A gateway that has no model or routing set up reports ONE failure, `routing.mode: No model configured`, and so ends with
// `Result: failed`. That failure is documented and expected until the Console's guided setup finishes, and S2 accepts it.
// It accepts nothing else: any other failure line, a second failure, a different title on the routing.mode line, or a
// summary that disagrees with the lines fails S2. An older gateway (before #561) ends with `Result: ok` and no failure
// there; that is accepted too, labelled, so a journey against an older ref still runs.
//
//   node doctor-before-setup.js <doctor output file>   prints "ok <kind>" and exits 0, or the problems and exits 1
'use strict';

const ANSI = /\u001b\[[0-9;]*m/g;
const FAIL_LINE = /^\s*\S+\s+\[fail\]\s+(\S+):\s*(.*?)\s*$/;

function judgeDoctorBeforeSetup(output) {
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
    return result[0] === 'ok'
      ? { ok: true, kind: 'older gateway: no failure, Result: ok', problems: [] }
      : { ok: false, kind: 'failed without a failure line', problems: ['Result: failed but no failure line is shown'] };
  }
  const others = failures.filter((f) => !(f.id === 'routing.mode' && f.title === 'No model configured'));
  if (others.length) problems.push(`a failure other than "routing.mode: No model configured": ${others.map((f) => `${f.id}: ${f.title}`).join('; ')}`);
  if (failures.length !== 1) problems.push(`expected exactly one failure, found ${failures.length}`);
  if (result[0] !== 'failed') problems.push(`a failure is shown but the result is "${result[0]}"`);
  return problems.length ? { ok: false, kind: 'unexpected failure', problems } : { ok: true, kind: 'the documented pre-setup failure: routing.mode: No model configured', problems: [] };
}

module.exports = { judgeDoctorBeforeSetup };

if (require.main === module) {
  const verdict = judgeDoctorBeforeSetup(require('node:fs').readFileSync(process.argv[2], 'utf8'));
  if (verdict.ok) {
    console.log(`ok ${verdict.kind}`);
  } else {
    console.log(verdict.problems.join('; '));
    process.exit(1);
  }
}
