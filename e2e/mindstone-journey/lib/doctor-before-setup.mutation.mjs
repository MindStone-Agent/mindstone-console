// Mutation check for S2's doctor judging (lib/doctor-before-setup.js): each mutant breaks one rule in a COPY of the module, the
// self-test runs against it (DOCTOR_MODULE), and it must fail on the case that names the rule. A mutant that is not in the
// source, no longer parses, or fails without that case's FAIL line (a crash) is not a kill. A run that selects no mutant fails,
// and so does one that runs fewer than selected. The last line is always `DOCTOR_MUTATION_DONE killed=<n> total=<n> selected=<n>`.
//
//   node doctor-before-setup.mutation.mjs            all mutants
//   MUTANTS=name1,name2 node doctor-before-setup.mutation.mjs
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const source = fs.readFileSync(path.join(here, 'doctor-before-setup.js'), 'utf8');

// name: [text that must occur once, its replacement, the self-test case that must fail (named by its FAIL line)]
const MUTANTS = {
  'readability-first': [
    "  const text = String(output ?? '').replace(ANSI, '');",
    "  if (setupModule !== 'present' && setupModule !== 'absent') return { ok: false, kind: 'checkout unreadable', problems: ['checkout unreadable'] };\n  const text = String(output ?? '').replace(ANSI, '');",
    'unreadable checkout, the documented failure passes',
  ],
  'present-ok-accepted': ["if (setupModule === 'present') return { ok: false", "if (setupModule === 'present') return { ok: true", 'module present, no failure, Result: ok: a regression fails'],
  'absent-ok-refused': ["if (setupModule === 'absent') return { ok: true", "if (setupModule === 'absent') return { ok: false", 'module absent, no failure, Result: ok: an older gateway passes'],
  'unknown-ok-accepted': ["return { ok: false, kind: 'presence unknown'", "return { ok: true, kind: 'presence unknown'", 'presence not a known value, Result: ok fails closed'],
  'other-failure-accepted': ['if (others.length) problems.push(', 'if (false) problems.push(', 'another failure alone, with Result: failed'],
};

const names = Object.keys(MUTANTS).filter((n) => !process.env.MUTANTS || process.env.MUTANTS.split(',').includes(n));
let killed = 0;
let total = 0;
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'doctor-mutants-'));
function finish(code) {
  fs.rmSync(tmp, { recursive: true, force: true });
  console.log(`DOCTOR_MUTATION_DONE killed=${killed} total=${total} selected=${names.length}`);
  process.exit(code);
}
if (names.length === 0) {
  console.log(`ZERO MUTANTS matched MUTANTS='${process.env.MUTANTS ?? ''}': a run that mutates nothing proves nothing`);
  finish(3);
}
// The control: the unmutated module passes its own self-test.
const base = spawnSync('node', [path.join(here, 'doctor-before-setup.selftest.mjs')], { encoding: 'utf8' });
if (base.status !== 0) {
  console.log('REFUSED: the self-test does not pass on the real module, so a killed mutant would prove nothing');
  finish(1);
}
for (const name of names) {
  total += 1;
  const [old, replacement, caseName] = MUTANTS[name];
  if (source.split(old).length !== 2) { console.log(`NOT KILLED  ${name}: its text is not in the module exactly once`); continue; }
  const file = path.join(tmp, `${name}.cjs`);
  fs.writeFileSync(file, source.replace(old, replacement));
  const parse = spawnSync('node', ['--check', file], { encoding: 'utf8' });
  if (parse.status !== 0) { console.log(`NOT KILLED  ${name}: the mutant does not parse, so it can't count`); continue; }
  const run = spawnSync('node', [path.join(here, 'doctor-before-setup.selftest.mjs')], { encoding: 'utf8', env: { ...process.env, DOCTOR_MODULE: file } });
  const out = `${run.stdout}${run.stderr}`;
  if (run.status === 0) console.log(`NOT KILLED  ${name}: the self-test passed with the mutant in`);
  else if (!/self-test FAILED/.test(out)) console.log(`NOT KILLED  ${name}: the self-test died by crash, not by a case`);
  else if (!out.includes(`FAIL: ${caseName}`)) console.log(`NOT KILLED  ${name}: it failed, but not on the case "${caseName}"`);
  else { killed += 1; console.log(`KILLED      ${name} (by "${caseName}")`); }
}
finish(killed === total && total === names.length ? 0 : 1);
