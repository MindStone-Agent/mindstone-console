/**
 * J14's two page checks as plain functions (console #220), shared with lib/usage-evidence.selftest.mjs so the
 * self-test runs the same code the journey does.
 *
 * - exportOutcome: what an export click did. A download is a download. With none, a note with role="alert"
 *   (UsageView's ms-usage-export-note, set when the export is refused or fails) is the page's refusal, and the
 *   row fails with the note's own words and the format. A note with role="status" (the success note), or no
 *   note, is never called a refusal: that is "no download", said as such.
 * - emptyStateVerdict: the empty state (UsageView's ms-usage-empty) must not show while the price table
 *   (UsagePrices' ms-prices-table, read with no date filter) lists models with calls. An empty state shown
 *   while the table lists calls is the page lying about a refused read (console #218). Nothing unreadable is a
 *   pass: a price table not on screen, a table with no calls cell read, or a cell that isn't a number.
 */

/**
 * @param {{ format: string, downloaded: boolean, note: { role: string | null, text: string } | null, waitedMs?: number }} input
 * @returns {{ kind: 'downloaded' } | { kind: 'refused', text: string, message: string } | { kind: 'no-download', message: string }}
 */
function exportOutcome({ format, downloaded, note, waitedMs }) {
  if (downloaded) return { kind: 'downloaded' };
  if (note && note.role === 'alert') {
    const text = String(note.text ?? '').trim();
    return {
      kind: 'refused',
      text,
      message: `the ${format} export was refused by the page: "${text}"`,
    };
  }
  const waited = waitedMs === undefined ? '' : ` within ${Math.round(waitedMs / 1000)} s`;
  const seen = note
    ? `the page's export note was not an alert (role ${note.role ?? 'none'}): "${String(note.text ?? '').trim()}"`
    : 'the page showed no export note';
  return { kind: 'no-download', message: `no ${format} download arrived${waited}, and ${seen}` };
}

/**
 * J14 runs this only where the admin has already made model calls in this run (U1 asserts the gateway's All-time total is
 * above 0 before it looks), so an empty state shown there with no readable price table is a failure too: a price table
 * that did not render (its /models read shares the rate limit that empties the rows) or a selector that matches nothing
 * must not pass for "nothing to contradict the empty state".
 * @param {{ emptyText: string | null, priceTable?: 'listed' | 'unread', priceError?: string | null, priceCalls: number[] }} input
 *   emptyText is the empty state's text, or null when it is not shown; priceTable says whether the price table was on screen.
 * @returns {{ ok: true } | { ok: false, why: string }}
 */
function emptyStateVerdict({ emptyText, priceTable = 'listed', priceError = null, priceCalls }) {
  if (emptyText === null) return { ok: true };
  if (priceTable === 'unread') {
    const said = priceError ? `: "${priceError}"` : '';
    return {
      ok: false,
      why: `the page says "${emptyText}", and its price table was not on screen${said}, so the empty state can't be checked`,
    };
  }
  if (priceCalls.length === 0) {
    return {
      ok: false,
      why: `the page says "${emptyText}", and its price table is shown but no calls cell could be read`,
    };
  }
  const unreadable = priceCalls.filter((n) => !Number.isFinite(n));
  if (unreadable.length > 0) {
    return {
      ok: false,
      why: `the page says "${emptyText}", and ${unreadable.length} price table calls cell(s) could not be read as a number`,
    };
  }
  const listed = priceCalls.filter((n) => n > 0);
  if (listed.length === 0) return { ok: true };
  const total = listed.reduce((a, b) => a + b, 0);
  return {
    ok: false,
    why: `the page says "${emptyText}" while its price table lists ${listed.length} model(s) with ${total} calls`,
  };
}

module.exports = { exportOutcome, emptyStateVerdict };
