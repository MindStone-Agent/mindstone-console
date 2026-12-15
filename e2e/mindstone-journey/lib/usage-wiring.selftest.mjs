// Offline check that J14's page checks (lib/usage-evidence.js, console #220) are wired into journey.spec.ts, read as text
// the way lib/locator-names.selftest.mjs reads it. The decision functions are tested in usage-evidence.selftest.mjs; this
// is the other half: a journey with the checks taken out, or put back to the bare download wait, must fail here. It requires that
// - J14 has no bare waitForEvent('download') of its own;
// - U4 (csv) and U8 (docx, pdf) each go through downloadOrRefusal, with their format;
// - the helper's alert waiter is filtered on role="alert" of ms-usage-export-note (a success note has the same test id, and
//   can win the race against the download event), and it reads the note's role from the page, never a fixed one;
// - a failed outcome throws its message;
// - U1, U2, U4 and U7 each call expectRowsNotFalselyEmpty inside their own step, and it is named for that step;
// - expectRowsNotFalselyEmpty reads ms-usage-empty, ms-prices-table and its calls column (td:nth-child(2)), tells the
//   verdict whether the table was on screen, and fails the step on the verdict.
// Comments are blanked first, so a check commented out, or kept only in a comment, doesn't count. It reads text: deliberate
// obfuscation (an alias, a string built at runtime) isn't caught, and the gate's journey run is the check of behaviour.
// Run by run-journey.sh with X5; lib/usage-wiring.mutation.mjs breaks the spec each way and each break must fail the case named for it.
//
//   node usage-wiring.selftest.mjs [path/to/journey.spec.ts]
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const specPath = path.resolve(process.argv[2] ?? path.join(here, '..', 'journey.spec.ts'));
/** The spec with its comments blanked (line and block), so a check taken out by commenting it, or text kept only in a comment, never counts. Strings are left alone. */
function withoutComments(text) {
  return text
    .replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' '))
    .replace(/^(\s*)\/\/.*$/gm, '$1');
}
const spec = withoutComments(fs.readFileSync(specPath, 'utf8'));

const failures = [];
function check(name, condition, detail) {
  if (condition) console.log(`PASS ${name}`);
  else {
    failures.push(name);
    console.log(`FAIL ${name}: ${detail}`);
  }
}

/** The text from `from` to `to` (or the end), or '' when `from` isn't there. */
function between(text, from, to) {
  const start = text.indexOf(from);
  if (start < 0) return '';
  const end = to ? text.indexOf(to, start + from.length) : -1;
  return end < 0 ? text.slice(start) : text.slice(start, end);
}

const j14 = between(spec, "test('J14 ", "test('J0 ");
const downloadHelper = between(
  spec,
  'async function downloadOrRefusal(',
  'async function expectRowsNotFalselyEmpty(',
);
const emptyHelper = between(spec, 'async function expectRowsNotFalselyEmpty(', "test('J14 ");
/** One J14 step's text, from its test.step line to the next step (or the end of J14). */
const step = (id) => {
  const from = j14.indexOf(`await test.step('${id}:`);
  if (from < 0) return '';
  const next = j14.indexOf('await test.step(', from + 10);
  return next < 0 ? j14.slice(from) : j14.slice(from, next);
};

check(
  'wire 0: J14 and both helpers are in the spec',
  j14 !== '' && downloadHelper !== '' && emptyHelper !== '',
  `j14 ${j14.length}, downloadOrRefusal ${downloadHelper.length}, expectRowsNotFalselyEmpty ${emptyHelper.length}`,
);

check(
  "wire 1: J14 has no bare waitForEvent('download')",
  !/waitForEvent\(\s*['"`]download/.test(j14),
  'J14 waits for a download on its own',
);
check(
  "wire 2: U4's CSV export goes through downloadOrRefusal as csv",
  /downloadOrRefusal\(\s*page,\s*'csv'/.test(step('U4')),
  "U4 does not call downloadOrRefusal(page, 'csv', ...)",
);
check(
  'wire 3: the U8 loop goes through downloadOrRefusal with its format',
  /downloadOrRefusal\(\s*page,\s*format\b/.test(step('U8')) &&
    /\['docx', 'ms-usage-export-docx'\]/.test(step('U8')) &&
    /\['pdf', 'ms-usage-export-pdf'\]/.test(step('U8')),
  'U8 does not call downloadOrRefusal(page, format, ...) for docx and pdf',
);
check(
  'wire 4: the alert waiter is filtered on role="alert" of the export note',
  downloadHelper.includes('[data-testid="ms-usage-export-note"][role="alert"]') &&
    /waitFor\(\{\s*state: 'visible'/.test(downloadHelper),
  'the waiter is not [data-testid="ms-usage-export-note"][role="alert"]',
);
check(
  "wire 5: the note's role is read from the page, not fixed",
  downloadHelper.includes("getByTestId('ms-usage-export-note')") &&
    downloadHelper.includes("getAttribute('role')") &&
    !/role:\s*'alert'/.test(downloadHelper),
  'the helper does not read the note and its role from the page',
);
check(
  'wire 6: a refused or missing download throws the outcome message',
  downloadHelper.includes('exportOutcome(') &&
    /outcome\.kind !== 'downloaded'\) throw new Error\(outcome\.message\)/.test(downloadHelper),
  "the helper does not throw exportOutcome's message",
);

for (const id of ['U1', 'U2', 'U4', 'U7']) {
  const text = step(id);
  const calls = [
    ...text.matchAll(/^\s*await expectRowsNotFalselyEmpty\(page, '([^']*)'\);$/gm),
  ].map((m) => m[1]);
  check(
    `wire 7: ${id} calls expectRowsNotFalselyEmpty in its own step, named for it`,
    calls.length === 1 && calls[0].startsWith(`${id} (`),
    `calls in ${id}: ${JSON.stringify(calls)}`,
  );
}
check(
  'wire 8: the empty state check waits for rows or the empty state, and reads ms-usage-empty',
  emptyHelper.includes("getByTestId('ms-usage-empty')") &&
    /await expect\(\s*p\.getByTestId\('ms-usage-groups'\)\.or\(empty\)/.test(emptyHelper),
  'no ms-usage-empty read',
);
check(
  'wire 9: it reads ms-prices-table and its calls column',
  emptyHelper.includes("getByTestId('ms-prices-table')") &&
    emptyHelper.includes("'tbody tr td:nth-child(2)'"),
  'no ms-prices-table and td:nth-child(2) read',
);
check(
  'wire 10: it tells the verdict whether the table was on screen, and fails the step on the verdict',
  /emptyStateVerdict\(\{[^}]*priceTable/.test(emptyHelper) &&
    /priceTable\s*=\s*\(await table\.isVisible\(\)\)/.test(emptyHelper) &&
    /expect\(verdict\.ok/.test(emptyHelper),
  'priceTable is not read from the page and passed to emptyStateVerdict, or the verdict is not expected',
);

if (failures.length) {
  console.log(`Usage wiring self-test failed: ${failures.length} case(s): ${failures.join('; ')}`);
  process.exit(1);
}
console.log('Usage wiring self-test passed.');
