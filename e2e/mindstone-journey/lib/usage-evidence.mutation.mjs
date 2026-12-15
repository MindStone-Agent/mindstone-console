// Mutation check for J14's page checks (lib/usage-evidence.js, console #220): each rule is broken in a temporary copy
// of the module, and lib/usage-evidence.selftest.mjs run against that copy must fail on the case named for the
// mutant. A mutant that doesn't parse is a failure of this check, never a kill, and so is a self-test that
// fails some other way. The working tree is never changed. No dependencies.
//
//   node usage-evidence.mutation.mjs
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const source = fs.readFileSync(path.join(here, 'usage-evidence.js'), 'utf8');
const selftest = path.join(here, 'usage-evidence.selftest.mjs');

const MUTANTS = [
  {
    name: 'an alert note with no download is not a refusal (the old behaviour: only a timeout)',
    kills: 'export 2:',
    find: "if (note && note.role === 'alert') {",
    replace: 'if (false) {',
  },
  {
    name: 'any note with no download is a refusal, a status note too',
    kills: 'export 4:',
    find: "if (note && note.role === 'alert') {",
    replace: 'if (note) {',
  },
  {
    name: "the refusal message leaves out the page's own words",
    kills: 'export 2:',
    find: 'message: `the ${format} export was refused by the page: "${text}"`',
    replace: 'message: `the ${format} export was refused by the page`',
  },
  {
    name: 'the refusal message leaves out the format',
    kills: 'export 3: a docx',
    find: 'message: `the ${format} export was refused by the page: "${text}"`',
    replace: 'message: `the export was refused by the page: "${text}"`',
  },
  {
    name: 'a download with an alert note on screen is reported as refused',
    kills: 'export 1:',
    find: "if (downloaded) return { kind: 'downloaded' };",
    replace: "if (downloaded && !(note && note.role === 'alert')) return { kind: 'downloaded' };",
  },
  {
    name: 'the empty state is not checked against the price table',
    kills: 'empty 1:',
    find: 'const listed = priceCalls.filter((n) => n > 0);',
    replace: 'const listed = [];',
  },
  {
    name: "the failure leaves out the page's own empty-state words",
    kills: 'empty 1:',
    find: 'the page says "${emptyText}" while its price table lists',
    replace: 'the page says it while its price table lists',
  },
  {
    name: 'a zero-call row counts as a listed call',
    kills: 'empty 3:',
    find: 'priceCalls.filter((n) => n > 0)',
    replace: 'priceCalls.filter((n) => n >= 0)',
  },
  {
    name: 'the empty state fails even when it is not shown',
    kills: 'empty 4:',
    find: 'if (emptyText === null) return { ok: true };',
    replace: '',
  },
  {
    name: 'a price table not on screen is a pass (nothing to contradict the empty state)',
    kills: 'empty 8:',
    find: "if (priceTable === 'unread') {",
    replace: 'if (false) {',
  },
  {
    name: 'a price table shown with no calls cell read is a pass',
    kills: 'empty 2:',
    find: 'if (priceCalls.length === 0) {',
    replace: 'if (false) {',
  },
  {
    name: 'a model with exactly 1 call is not a listed call',
    kills: 'empty 7:',
    find: 'priceCalls.filter((n) => n > 0)',
    replace: 'priceCalls.filter((n) => n > 1)',
  },
  {
    name: "the no-download message drops the note's words",
    kills: 'export 4:',
    find: '"${String(note.text ?? \'\').trim()}"`',
    replace: '`',
  },
  {
    name: 'an unreadable calls cell is skipped (a pass)',
    kills: 'empty 5:',
    find: 'if (unreadable.length > 0) {',
    replace: 'if (false) {',
  },
];

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'usage-evidence-mutation-'));
let killed = 0;
const bad = [];
try {
  for (const mutant of MUTANTS) {
    const count = source.split(mutant.find).length - 1;
    if (count !== 1) {
      bad.push(`${mutant.name} (the text to change occurs ${count} times)`);
      continue;
    }
    let mutated = source.replace(mutant.find, mutant.replace);
    if (mutant.also) mutated = mutated.replace(mutant.also.find, mutant.also.replace);
    const file = path.join(dir, `m${killed + bad.length}.js`);
    fs.writeFileSync(file, mutated);
    if (spawnSync(process.execPath, ['--check', file]).status !== 0) {
      bad.push(`${mutant.name} (does not parse)`);
      continue;
    }
    const run = spawnSync(process.execPath, [selftest, file], { encoding: 'utf8' });
    const out = `${run.stdout}${run.stderr}`;
    const named = out.split('\n').some((line) => line.startsWith(`FAIL ${mutant.kills}`));
    if (run.status === 1 && named && out.includes('Usage evidence self-test failed')) {
      killed += 1;
      console.log(`killed: ${mutant.name} [FAIL ${mutant.kills}]`);
    } else {
      bad.push(
        `${mutant.name} (${run.status === 0 ? 'survived' : `failed, but not on "${mutant.kills}": ${out.split('\n').find((l) => l.startsWith('FAIL') || /Error/.test(l)) ?? `exit ${run.status}`}`})`,
      );
      console.log(`NOT KILLED: ${bad[bad.length - 1]}`);
    }
  }
} finally {
  fs.rmSync(dir, { recursive: true, force: true });
}
if (bad.length) {
  console.log(`Usage evidence mutation check failed: ${killed} killed, ${bad.length} not.`);
  for (const line of bad) console.log(`  - ${line}`);
  process.exit(1);
}
console.log(`Usage evidence mutation check passed: all ${killed} mutants killed by name.`);
