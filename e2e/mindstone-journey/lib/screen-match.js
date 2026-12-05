/**
 * The in-page check behind expectOnScreen (lib/journey.ts), shared with its
 * offline self-test (lib/screen-check.selftest.mjs) so both run the same code.
 * It runs inside the browser (page.evaluate), so it must stay self-contained.
 *
 * Arguments: { needle | needles, role, messageId }
 * - needles: every one must be found in the same row (or the same assistant
 *   turn), each in some message body of it. A reply in several text parts
 *   (a Thoughts or tool block between them) renders the parts apart, so the
 *   joined text never appears in one piece; expectOnScreen passes the start
 *   of each line instead. `needle` alone is one needle.
 * - role 'assistant': the text must be in the rendered row whose id is the
 *   stored reply's messageId (LibreChat renders `id={messageId}` on each row),
 *   inside its assistant turn. If no row has that id (a client-side id that
 *   never got replaced), any visible assistant turn counts, and the result
 *   says so. A user bubble never counts.
 * - role 'user': only visible user turns count.
 * Returns 'by-id', 'assistant-turn', 'user-turn', or '' when not found.
 * "Visible" is what the browser renders: innerText of message bodies that
 * pass checkVisibility(), with markdown markers and whitespace flattened.
 */
function screenMatch({ needle, needles, role, messageId }) {
  const flat = (s) =>
    String(s)
      .replace(/[*_`#>|~]/g, '')
      .replace(/\s+/g, ' ')
      .trim();
  const visible = (el) => (el.checkVisibility ? el.checkVisibility() : el.offsetParent !== null);
  const bodiesIn = (root, turnClass) =>
    Array.from(root.querySelectorAll(`.${turnClass} [data-testid="message-body"]`)).filter(visible);
  const wanted = (Array.isArray(needles) && needles.length ? needles : [needle]).filter((n) => typeof n === 'string' && n);
  if (!wanted.length) return '';
  const has = (bodies) => wanted.every((n) => bodies.some((el) => flat(el.innerText).includes(n)));
  const bodiesOf = (turn) => Array.from(turn.querySelectorAll('[data-testid="message-body"]')).filter(visible);
  const anyTurn = (turnClass) => Array.from(document.querySelectorAll(`.${turnClass}`)).some((turn) => has(bodiesOf(turn)));
  if (role === 'user') return anyTurn('user-turn') ? 'user-turn' : '';
  if (messageId) {
    const row = document.getElementById(messageId);
    if (row) return has(bodiesIn(row, 'agent-turn')) ? 'by-id' : '';
  }
  // Without a row id: all needles in one assistant turn, never spread over several.
  return anyTurn('agent-turn') ? 'assistant-turn' : '';
}

/**
 * The needles expectOnScreen looks for (node side): the start (60
 * characters, cut at a word) of each line of the stored reply as the screen
 * shows it, without lines that have no letter or digit (a table rule, a code
 * fence), duplicates removed. `screenText` is lib/journey.ts's flattener.
 */
function screenNeedles(text, screenText) {
  const out = [];
  for (const line of String(text).split(/\n+/)) {
    const flat = screenText(line);
    if (!/[A-Za-z0-9]/.test(flat)) continue;
    let cut = flat;
    if (flat.length > 60) {
      const head = flat.slice(0, 60);
      cut = head.slice(0, Math.max(head.lastIndexOf(' '), 20)).trim();
    }
    if (!out.includes(cut)) out.push(cut);
  }
  return out;
}

module.exports = { screenMatch, screenNeedles };
