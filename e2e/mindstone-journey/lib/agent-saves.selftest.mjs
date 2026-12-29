// J27's judging, offline (MindStone-Agent #407): lib/agent-saves-evidence.js passes a correct gateway's answers and
// fails each way a wrong one could look right. X5 runs it. Exit 1 on any failure.
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const require = createRequire(import.meta.url);
const { savedQuotesReasons, earlierSaveReasons, LEAD_IN } = require('./agent-saves-evidence.js');
let failed = 0;
const check = (ok, what) => { if (!ok) { failed += 1; console.error(`FAIL ${what}`); } };
const quotes = ['Call me Ana.', 'My partner is called Sam.'];
const item = (id, quote, source = 'agent_save') => ({ id, source, excerpt: `${LEAD_IN}"${quote}"` });
const event = (learnedId, extra = {}) => ({ role: 'event', metadata: { event: 'agent_memory_save', outcome: 'saved', learnedId, ...extra } });
const items = [item('m1', quotes[0]), item('m2', quotes[1])];
const entries = [{ role: 'user', id: 'u1' }, event('m1'), event('m2')];
check(savedQuotesReasons({ items, entries, quotes }).length === 0, 'two saved quotes pass');
check(savedQuotesReasons({ items, entries: [entries[0], event('m1'), { ...event('m2'), metadata: { ...event('m2').metadata, outcome: 'duplicate' } }], quotes }).length === 0, 'a duplicate (memory_save called in this conversation for text already there) passes');
check(savedQuotesReasons({ items: [items[0]], entries, quotes }).length === 1, 'a missing memory fails');
check(savedQuotesReasons({ items: [items[0], item('m2', quotes[1], 'learned')], entries, quotes }).length === 1, 'a memory implicit learning kept (not the agent) fails');
check(savedQuotesReasons({ items: [items[0], { id: 'm2', source: 'agent_save', excerpt: `${LEAD_IN}"Hi. ${quotes[1]}"` }], entries, quotes }).length === 1, 'a quote only inside another memory fails');
check(savedQuotesReasons({ items, entries: [event('m1')], quotes }).length === 1, 'a memory with no event in this conversation fails');
check(savedQuotesReasons({ items, entries: [...entries, { role: 'event', metadata: { event: 'agent_memory_save', outcome: 'refused', reason: 'over_cap' } }], quotes }).length === 1, 'a capped call fails');
check(savedQuotesReasons({ items: undefined, entries, quotes }).length === 1, 'no list fails');
// The gateway also takes a quote that stops just before its closing period, and stores it as sent.
check(savedQuotesReasons({ items: [item('m1', 'Call me Ana'), items[1]], entries, quotes }).length === 0, 'a quote saved without its closing period passes');
check(savedQuotesReasons({ items: [item('m1', 'me Ana.'), items[1]], entries, quotes }).length === 1, 'a fragment of the fact fails');
check(savedQuotesReasons({ items: [item('m1', 'Call me Ana..'), items[1]], entries, quotes }).length === 1, 'a quote with an extra mark fails');
const quote = 'My bike is called Spoke-x1.';
const eItems = [item('b1', quote)];
const good = { items: eItems, entries: [event('b1', { from: 'earlier', sourceMessageIds: ['u2'] })], quote, earlierMessageId: 'u2', savedBeforeAsk: false };
check(earlierSaveReasons(good).length === 0, 'a save from the earlier message passes');
check(earlierSaveReasons({ ...good, items: [item('b1', 'My bike is called Spoke-x1')] }).length === 0, 'a save from the earlier message without its closing period passes');
check(earlierSaveReasons({ ...good, entries: [event('b1', { from: 'current', sourceMessageIds: ['u3'] })] }).length === 2, 'a save from the current message fails');
check(earlierSaveReasons({ ...good, entries: [event('b1', { from: 'earlier', sourceMessageIds: ['u1'] })] }).length === 1, 'a save citing another message fails');
check(earlierSaveReasons({ ...good, savedBeforeAsk: true }).length === 1, 'a fact saved before the ask fails (the ask did not save it)');
check(earlierSaveReasons({ ...good, earlierMessageId: undefined }).length === 1, 'no earlier message fails');
check(earlierSaveReasons({ ...good, items: [] }).length === 1, 'no memory fails');
// lib/gate.sh: J27 is a known row, in the gate exactly with UAT_EXPECT_MEMORY_SAVE=1, never in the DEMO SUBSET, and the
// other flags' functions are unchanged by it.
const HERE = path.dirname(fileURLToPath(import.meta.url));
const out = (script) => spawnSync('bash', ['-c', `set -Eeuo pipefail; source "${path.join(HERE, 'gate.sh')}"; ${script}`], { encoding: 'utf8' }).stdout.trim();
const has = (list, id) => ` ${list} `.includes(` ${id} `);
check(out('gate_memory_save_required 1') === 'J27' && out('gate_memory_save_required 0') === '' && out('gate_memory_save_required') === '', 'gate.sh: UAT_EXPECT_MEMORY_SAVE=1 adds J27, and only then');
check(out('gate_memory_save_uncounted 0') === 'J27' && out('gate_memory_save_uncounted') === 'J27' && out('gate_memory_save_uncounted 1') === '', 'gate.sh: J27 is uncounted exactly when its flag is off');
check(has(out('echo "$GATE_OPTIONAL_STEPS"'), 'J27') && has(out('echo "$GATE_DEMO_UNCOUNTED"'), 'J27') && !has(out('gate_demo_steps'), 'J27'), 'gate.sh: J27 is a known row and never in the DEMO SUBSET');
check(!has(out('gate_required_steps 1 1 1 1 1'), 'J27') && out('gate_uncounted 1 1 1 1 1') === '', "gate.sh: the other flags' functions (J15 shell tools included) don't bring J27 in or leave it out");
check(out('gate_teams_setup_required 1') === 'J26' && out('gate_teams_setup_uncounted 0') === 'J26' && !has(out('gate_memory_save_required 1'), 'J26') && !has(out('gate_memory_save_uncounted 0'), 'J26'), "gate.sh: J26's Teams-setup functions don't bring J27 in or leave it out, and the memory-save flag never touches J26");
// No id collision: J27 is the memory-save journey (it was J25 until browser access took that id); J15 is shell tools,
// J16 Users, and J17 to J25 the flag-gated user journeys (J24 the sandbox, J25 browser access).
const userIds = out('echo "$GATE_USER_JOURNEYS"').split(/\s+/).flatMap((entry) => (entry.split(':')[1] ?? '').split(','));
check(!userIds.includes('J27') && !has(out('echo "$GATE_UNWRITTEN_JOURNEYS"'), 'J27') && userIds.includes('J24') && userIds.includes('J25'), 'gate.sh: J27 is never a user journey (the sandbox journey is J24, browser access J25), and is not in GATE_UNWRITTEN_JOURNEYS');
check(out('echo "$GATE_OPTIONAL_STEPS"').split(/\s+/).filter((id) => id === 'J27' || id === 'J25' || id === 'J24' || id === 'J15').sort().join(' ') === 'J15 J24 J25 J27', 'gate.sh: J15, J24, J25 and J27 are each a known row exactly once');
check(['J24', 'J25'].every((id) => !has(out('gate_memory_save_required 1'), id) && !has(out('gate_memory_save_uncounted 0'), id)), "gate.sh: the memory-save flag never brings in the user journeys' J24 or J25");
if (failed) { console.error(`agent saves self-test: ${failed} failure(s)`); process.exit(1); }
console.log('agent saves self-test: J27 judging passes a correct gateway and fails a capped, misattributed or unsaved one');
