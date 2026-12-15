// Offline self-test of J14's two page checks (lib/usage-evidence.js, console #220); no Console, no gateway. It requires that
// - an export that downloaded is "downloaded", whatever note the page shows;
// - with no download, a note with role="alert" is "refused", and the message holds the format (csv, docx, pdf) and the page's own words;
// - with no download, a note with role="status" (the success note), or no note, is "no-download", never "refused";
// - an empty state shown while the price table lists calls fails, naming the count and the page's own words;
// - a model with exactly 1 call is a listed call;
// - an empty state with only zero-call price rows passes; an empty state not shown passes;
// - an empty state shown with the price table not on screen fails (the table did not render, or a selector matched
//   nothing), saying what the price section said; so does a table shown with no calls cell read, and an unreadable cell;
// - the wiring in journey.spec.ts is in lib/usage-wiring.selftest.mjs.
// Run by run-journey.sh with X5; lib/usage-evidence.mutation.mjs breaks each rule and each break must fail the case named for it.
//
//   node usage-evidence.selftest.mjs [path/to/usage-evidence.js]
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const here = path.dirname(fileURLToPath(import.meta.url));
const modulePath = path.resolve(process.argv[2] ?? path.join(here, 'usage-evidence.js'));
const { exportOutcome, emptyStateVerdict } = require(modulePath);

const failures = [];
function check(name, condition, detail) {
  if (condition) console.log(`PASS ${name}`);
  else {
    failures.push(name);
    console.log(`FAIL ${name}: ${detail}`);
  }
}

const NOT_EXPORTED = "The CSV couldn't be exported.";
const REPORT_FAILED = "The report couldn't be exported.";
const EMPTY = 'No model calls in these dates.';
const show = (v) => JSON.stringify(v);

// export 1: a download is a download, even with an alert note on screen.
{
  const v = exportOutcome({
    format: 'csv',
    downloaded: true,
    note: { role: 'alert', text: NOT_EXPORTED },
  });
  check('export 1: a download is "downloaded"', v.kind === 'downloaded', show(v));
}
// export 2: no download, an alert note: refused with the page's words and the format (csv).
{
  const v = exportOutcome({
    format: 'csv',
    downloaded: false,
    note: { role: 'alert', text: ` ${NOT_EXPORTED} ` },
  });
  check(
    'export 2: no download and an alert note is "refused", with the format and the note\'s words',
    v.kind === 'refused' &&
      v.text === NOT_EXPORTED &&
      v.message.includes('csv') &&
      v.message.includes(NOT_EXPORTED),
    show(v),
  );
}
// export 3: a Word and a PDF refusal name their format.
for (const format of ['docx', 'pdf']) {
  const v = exportOutcome({
    format,
    downloaded: false,
    note: { role: 'alert', text: REPORT_FAILED },
  });
  check(
    `export 3: a ${format} refusal is "refused" and the message names ${format}`,
    v.kind === 'refused' &&
      v.message.includes(`the ${format} export was refused`) &&
      v.message.includes(REPORT_FAILED),
    show(v),
  );
}
// export 4: no download, a status note (the success note): not a refusal.
{
  const v = exportOutcome({
    format: 'csv',
    downloaded: false,
    note: { role: 'status', text: 'The CSV is downloaded.' },
    waitedMs: 60_000,
  });
  check(
    'export 4: no download and a status note is "no-download", never "refused", and says the note was not an alert',
    v.kind === 'no-download' &&
      v.message.includes('role status') &&
      v.message.includes('60 s') &&
      v.message.includes('The CSV is downloaded.'),
    show(v),
  );
}
// export 5: no download, no note.
{
  const v = exportOutcome({ format: 'pdf', downloaded: false, note: null });
  check(
    'export 5: no download and no note is "no-download" and says there was no note',
    v.kind === 'no-download' && v.message.includes('no export note') && v.message.includes('pdf'),
    show(v),
  );
}

// empty 1: the empty state shown while the price table lists calls fails, with the count and the page's words.
{
  const v = emptyStateVerdict({ emptyText: EMPTY, priceCalls: [12, 3, 0] });
  check(
    "empty 1: the empty state shown while the price table lists calls fails, naming 2 models, 15 calls and the page's words",
    v.ok === false &&
      v.why.includes('2 model(s)') &&
      v.why.includes('15 calls') &&
      v.why.includes(EMPTY),
    show(v),
  );
}
// empty 2: the table shown but no calls cell read fails (a wrong column or row selector must not pass).
{
  const v = emptyStateVerdict({ emptyText: EMPTY, priceTable: 'listed', priceCalls: [] });
  check(
    'empty 2: the empty state with the price table shown but no calls cell read fails',
    v.ok === false && v.why.includes('no calls cell'),
    show(v),
  );
}
// empty 3: the empty state with only zero-call rows passes.
{
  const v = emptyStateVerdict({ emptyText: EMPTY, priceCalls: [0, 0] });
  check('empty 3: the empty state with only zero-call price rows passes', v.ok === true, show(v));
}
// empty 4: the empty state not shown passes, whatever the price table lists.
{
  const v = emptyStateVerdict({ emptyText: null, priceCalls: [40, 2] });
  check('empty 4: no empty state passes while the price table lists calls', v.ok === true, show(v));
}
// empty 5: an unreadable calls cell while the empty state shows is a failure.
{
  const v = emptyStateVerdict({ emptyText: EMPTY, priceCalls: [Number.NaN] });
  check(
    'empty 5: an unreadable price table calls cell with the empty state shown fails',
    v.ok === false && v.why.includes('could not be read'),
    show(v),
  );
}
// empty 6: an unreadable cell next to a listed call still fails as unreadable (not as a clean pass).
{
  const v = emptyStateVerdict({ emptyText: EMPTY, priceCalls: [5, Number.NaN] });
  check('empty 6: an unreadable cell among readable ones fails', v.ok === false, show(v));
}

// empty 7: a model with exactly 1 call is a listed call.
{
  const v = emptyStateVerdict({ emptyText: EMPTY, priceCalls: [1] });
  check(
    'empty 7: one model with exactly 1 call under the empty state fails',
    v.ok === false && v.why.includes('1 model(s)') && v.why.includes('1 calls'),
    show(v),
  );
}
// empty 8: the price table not on screen fails, with what the price section said.
{
  const v = emptyStateVerdict({
    emptyText: EMPTY,
    priceTable: 'unread',
    priceError: 'Too many requests.',
    priceCalls: [],
  });
  check(
    'empty 8: the empty state with the price table not on screen fails, quoting the price section',
    v.ok === false && v.why.includes('not on screen') && v.why.includes('Too many requests.'),
    show(v),
  );
}
// empty 9: the price table not on screen, with nothing said, still fails.
{
  const v = emptyStateVerdict({ emptyText: EMPTY, priceTable: 'unread', priceCalls: [] });
  check(
    'empty 9: the empty state with the price table not on screen and no message fails',
    v.ok === false && v.why.includes('not on screen'),
    show(v),
  );
}
// empty 10: no empty state passes even when the price table is not on screen.
{
  const v = emptyStateVerdict({ emptyText: null, priceTable: 'unread', priceCalls: [] });
  check('empty 10: no empty state passes whatever the price table', v.ok === true, show(v));
}

if (failures.length) {
  console.log(
    `Usage evidence self-test failed: ${failures.length} case(s): ${failures.join('; ')}`,
  );
  process.exit(1);
}
console.log('Usage evidence self-test passed.');
