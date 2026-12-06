// Offline self-test of the J4/J6 on-screen check (lib/screen-match.js), in a
// real Chromium page but without the Console: it builds LibreChat-shaped
// message rows and requires that
// - a reply shown in its assistant row is found (by messageId, and by turn);
// - the same text only in the user's own bubble is NOT found as the reply
//   (J6's codeword and "Noted." are both in the user's message);
// - a hidden assistant body is NOT found (display:none on its contents);
// - a user turn is found only among user turns.
// Run by run-journey.sh as row X5; needs @playwright/test (NODE_PATH).
//
//   node screen-check.selftest.mjs
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { chromium } = require('@playwright/test');
const { screenMatch, screenNeedles, screenDiagnose } = require('./screen-match.js');
// lib/journey.ts's screenText, copied for the offline test (keep in step).
const screenText = (text) =>
  text
    .replace(/^[ \t]*```[a-z0-9_+-]*[ \t]*$/gim, ' ')
    .replace(/^\s*(?:[-*+]|\d+[.)])\s+/gm, ' ')
    .replace(/[*_`#>|~]/g, '')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\s+/g, ' ')
    .trim();
// A reply row holding several rendered parts with a Thoughts block between (console #109, J6).
const partsRow = (id, parts, between = 'Thoughts') => `
  <div id="${id}" role="group" class="message-render">
    <div class="agent-turn">
      <div data-testid="message-body"><div class="markdown"><p>${parts[0]}</p></div><div class="thinking">${between}</div><div class="markdown"><p>${parts[1]}</p></div></div>
    </div>
  </div>`;

const row = (id, turn, text, hidden = false) => `
  <div id="${id}" role="group" class="message-render">
    <div class="${turn}">
      <div data-testid="message-body"${hidden ? ' class="hide"' : ''}><div class="markdown"><p>${text}</p></div></div>
    </div>
  </div>`;

const cases = [
  {
    name: 'reply in its assistant row, by messageId',
    html: row('u1', 'user-turn', 'What is my codename?') + row('a1', 'agent-turn', 'Your codename is **amber-heron-4242**.'),
    arg: { needle: 'Your codename is amber-heron-4242.', role: 'assistant', messageId: 'a1' },
    want: 'by-id',
  },
  {
    name: 'reply text only in the user bubble is not the reply',
    html: row('u1', 'user-turn', 'my project codename is amber-heron-4242. Just reply "Noted."') + row('a1', 'agent-turn', 'Sure.'),
    arg: { needle: 'amber-heron-4242', role: 'assistant', messageId: 'a1' },
    want: '',
  },
  {
    name: 'user-bubble text is not found even without a messageId',
    html: row('u1', 'user-turn', 'Just reply "Noted."') + row('a1', 'agent-turn', 'Okay.'),
    arg: { needle: 'Noted.', role: 'assistant' },
    want: '',
  },
  {
    name: 'hidden assistant body is not found (the blank-assistant sabotage)',
    html: row('u1', 'user-turn', 'hello') + row('a1', 'agent-turn', 'Hello back!', true),
    arg: { needle: 'Hello back!', role: 'assistant', messageId: 'a1' },
    want: '',
  },
  {
    name: 'reply under another id: the row with the stored id decides',
    html: row('a0', 'agent-turn', 'Hello back!') + row('a1', 'agent-turn', 'Something else.'),
    arg: { needle: 'Hello back!', role: 'assistant', messageId: 'a1' },
    want: '',
  },
  {
    name: 'no row with the stored id: any visible assistant turn, reported as such',
    html: row('tmp-1', 'agent-turn', 'Hello back!'),
    arg: { needle: 'Hello back!', role: 'assistant', messageId: 'a1' },
    want: 'assistant-turn',
  },
  {
    name: 'user turn found among user turns',
    html: row('u1', 'user-turn', 'Please say hello back.'),
    arg: { needle: 'Please say hello back.', role: 'user' },
    want: 'user-turn',
  },
  {
    name: 'user text only in an assistant row is not a user turn',
    html: row('a1', 'agent-turn', 'Please say hello back.'),
    arg: { needle: 'Please say hello back.', role: 'user' },
    want: '',
  },
  {
    name: 'a two-part reply with a Thoughts block between: each part found in its row',
    html: row('u1', 'user-turn', 'remember this') + partsRow('a1', ['Noted.', 'Noted.']),
    arg: { needles: screenNeedles('Noted.\nNoted.', screenText), role: 'assistant', messageId: 'a1' },
    want: 'by-id',
  },
  {
    name: 'two different parts with a Thoughts block between: both found in the row',
    html: partsRow('a1', ['Noted.', "I've noted your project codename amber-heron-4242."]),
    arg: { needles: screenNeedles("Noted.\nI've noted your project codename amber-heron-4242.", screenText), role: 'assistant', messageId: 'a1' },
    want: 'by-id',
  },
  {
    name: 'the joined text of a two-part reply is not on screen in one piece (why needles exist)',
    html: partsRow('a1', ['Noted.', 'Noted.']),
    arg: { needle: 'Noted. Noted.', role: 'assistant', messageId: 'a1' },
    want: '',
  },
  {
    name: 'a part missing from the row fails, even if the other part is there',
    html: partsRow('a1', ['Noted.', 'Something else.']),
    arg: { needles: screenNeedles("Noted.\nI've noted your project codename amber-heron-4242.", screenText), role: 'assistant', messageId: 'a1' },
    want: '',
  },
  {
    name: 'parts spread over two assistant turns do not count as one reply (no row id)',
    html: row('a1', 'agent-turn', 'Noted.') + row('a2', 'agent-turn', "I've noted your project codename amber-heron-4242."),
    arg: { needles: screenNeedles("Noted.\nI've noted your project codename amber-heron-4242.", screenText), role: 'assistant' },
    want: '',
  },
  {
    name: 'a part only in the user bubble does not count',
    html: row('u1', 'user-turn', 'amber-heron-4242') + row('a1', 'agent-turn', 'Noted.'),
    arg: { needles: screenNeedles('Noted.\namber-heron-4242', screenText), role: 'assistant', messageId: 'a1' },
    want: '',
  },
];

// screenNeedles: line starts, rules and fences dropped, duplicates removed.
let needleControls = 0;
let needleFailures = 0;
{
  const got = screenNeedles('Noted.\nNoted.\n\n| a | b |\n|---|---|\n```\n```', screenText);
  const ok = JSON.stringify(got) === JSON.stringify(['Noted.', 'a b']);
  needleControls += 1;
  if (!ok) needleFailures += 1;
  console.log(`  ${ok ? 'ok  ' : 'FAIL'} screenNeedles keeps line starts, drops rules and fences, dedupes (${JSON.stringify(got)})`);
}

// A fence whose language has a hyphen (J8's mindstone-persona-proposal): the fence line is dropped
// whole. The Console labels that block "mindstone", so "-persona-proposal" is never on screen.
{
  const got = screenNeedles('Here it is:\n```mindstone-persona-proposal\n{"id":"x"}\n```', screenText);
  const ok = JSON.stringify(got) === JSON.stringify(['Here it is:', '{"id":"x"}']);
  needleControls += 1;
  if (!ok) needleFailures += 1;
  console.log(`  ${ok ? 'ok  ' : 'FAIL'} screenNeedles drops a fence whose language has a hyphen (${JSON.stringify(got)})`);
}

// Triple backticks inline are a code span on screen: their text stays (only the marks go).
{
  const got = screenNeedles('Run ```2024-report``` now', screenText);
  const ok = JSON.stringify(got) === JSON.stringify(['Run 2024-report now']);
  needleControls += 1;
  if (!ok) needleFailures += 1;
  console.log(`  ${ok ? 'ok  ' : 'FAIL'} screenNeedles keeps inline triple-backtick text (${JSON.stringify(got)})`);
}

// screenDiagnose (what the page showed when the check gave up): each needle is shown, hidden or absent, and the row's
// presence is reported, so a flaky on-screen failure names its cause.
const diagnoses = [
  {
    name: 'diagnosis: a needle in a hidden body of the row is "hidden", the other "shown"',
    html: `<div id="a1" role="group" class="message-render"><div class="agent-turn"><div data-testid="message-body"><p>The shop: The Stoop</p></div><div data-testid="message-body" class="hide"><p>Tagline: Good coffee</p></div></div></div>`,
    arg: { needles: ['The shop: The Stoop', 'Tagline: Good coffee'], role: 'assistant', messageId: 'a1' },
    check: (d) => d.rowExists === true && d.needles[0].state === 'shown' && d.needles[1].state === 'hidden',
  },
  {
    name: 'diagnosis: no row with the stored id, and a needle nowhere, is reported as such',
    html: row('tmp-1', 'agent-turn', 'Something else entirely.'),
    arg: { needles: ['The shop: The Stoop'], role: 'assistant', messageId: 'a1' },
    check: (d) => d.rowExists === false && d.needles[0].state === 'absent' && d.rowIds.includes('tmp-1') && d.lastTurns[0].includes('Something else'),
  },
];

const browser = await chromium.launch();
let failures = 0;
try {
  const page = await browser.newPage();
  for (const c of diagnoses) {
    await page.setContent(`<style>.hide * { display: none !important; } .hide { display: none !important; }</style>${c.html}`);
    const got = await page.evaluate(screenDiagnose, c.arg);
    const ok = c.check(got);
    if (!ok) failures += 1;
    console.log(`  ${ok ? 'ok  ' : 'FAIL'} ${c.name}${ok ? '' : ` (got ${JSON.stringify(got)})`}`);
  }
  for (const c of cases) {
    await page.setContent(`<style>.hide * { display: none !important; }</style>${c.html}`);
    const got = await page.evaluate(screenMatch, c.arg);
    const ok = got === c.want;
    if (!ok) failures += 1;
    console.log(`  ${ok ? 'ok  ' : 'FAIL'} ${c.name}${ok ? '' : ` (got "${got}", want "${c.want}")`}`);
  }
} finally {
  await browser.close();
}
const total = cases.length + diagnoses.length + needleControls;
const bad = failures + needleFailures;
console.log(`screen-check self-test: ${total - bad} of ${total} controls behaved`);
process.exit(bad ? 1 : 0);
