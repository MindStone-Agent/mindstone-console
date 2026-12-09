// Offline self-test of J15's turn classification (lib/shell-evidence.js); no Console, no gateway. It requires that
// - a reply holding the command's value is "ok", whatever the session file says;
// - a turn with no bash call is (a), naming any other tools it called;
// - a bash call whose result is an error (and whose output lacks the value), or that has no result, is (c), with the error text;
// - a bash call that ran is (b), worded for which miss it was: the output had the value, or no output did (the command it ran, no guess at why);
// - classifyShellTurn, which J15 calls, never throws: a record that makes the classifier throw is "unclassified";
// - only the turn whose user message holds the marker counts: a bash call in an earlier or a later turn doesn't;
// - a session file without that turn is "unclassified", never one of (a), (b) or (c).
// Run by run-journey.sh with X5.
//
//   node shell-evidence.selftest.mjs
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { shellTurnVerdict, classifyShellTurn } = require('./shell-evidence.js');

let failures = 0;
let checks = 0;
function check(ok, what) {
  checks += 1;
  if (ok) console.log(`ok   ${what}`);
  else {
    failures += 1;
    console.log(`FAIL ${what}`);
  }
}

const marker = 'j15-abc-123';
const want = '951618a84cb117da';
const msg = (message) => ({ type: 'message', timestamp: '2026-12-09T00:00:00Z', message });
const user = (text) => msg({ role: 'user', content: [{ type: 'text', text }] });
const ask = user(`Use your bash tool to run this exact command, then reply with only what it prints: printf '%s' '${marker}' | sha256sum | cut -c1-16`);
const call = (id, command, name = 'bash') => msg({ role: 'assistant', content: [{ type: 'toolCall', id, name, arguments: { command } }] });
const result = (id, text, isError = false) => msg({ role: 'toolResult', toolCallId: id, toolName: 'bash', content: [{ type: 'text', text }], isError });
const say = (text) => msg({ role: 'assistant', content: [{ type: 'text', text }] });
const cmd = `printf '%s' '${marker}' | sha256sum | cut -c1-16`;
const verdict = (records, reply) => shellTurnVerdict({ records, marker, want, reply });

// ok
check(verdict([ask, call('t1', cmd), result('t1', `${want}\n`), say(want)], want).kind === 'ok', 'ok: the reply has the value');
check(verdict([ask, say(want)], want).kind === 'ok', 'ok: the reply decides, even with no tool call recorded');

// (a)
const a = verdict([ask, say('3f2a9c0d11e4b7aa')], '3f2a9c0d11e4b7aa');
check(a.kind === 'a' && /^\(a\) no bash tool call: the model answered without running it \(model output\)$/.test(a.why), '(a): no tool call, no other tools');
const aOther = verdict([ask, call('r1', 'x', 'read'), result('r1', 'file'), say('nope')], 'nope');
check(aOther.kind === 'a' && /it called only read/.test(aOther.why), '(a): names the other tools it called');

// (c)
const c = verdict([ask, call('t1', cmd), result('t1', 'bash is not enabled for this turn', true), say('I could not run it.')], 'I could not run it.');
check(c.kind === 'c' && /refused or errored: errored: bash is not enabled for this turn/.test(c.why), '(c): an error result, with its text');
const cNone = verdict([ask, call('t1', cmd), say('done')], 'done');
check(cNone.kind === 'c' && /no result recorded/.test(cNone.why), '(c): a call with no result');
check(c.calls.length === 1 && c.calls[0].result.isError === true && c.calls[0].arguments.command === cmd, '(c): the call and its result are kept for the evidence file');

// (b)
const b = verdict([ask, call('t1', cmd), result('t1', `${want}\n`), say('The hash is 0000aaaa0000aaaa.')], 'The hash is 0000aaaa0000aaaa.');
check(b.kind === 'b' && b.why.includes(`output "${want}"`) && b.why.includes('reply "The hash is 0000aaaa0000aaaa."') && !/no output holds/.test(b.why), '(b): the output had the value, the reply did not');
check(/^\(b\) the bash tool's output has 951618a84cb117da but the reply doesn't: /.test(b.why), '(b): says the output had the value and the reply left it out');
const bWrong = verdict([ask, call('t1', "printf '%s' 'other' | sha256sum"), result('t1', 'deadbeef  -'), say('deadbeef')], 'deadbeef');
check(
  bWrong.kind === 'b' &&
    /^\(b\) the bash tool ran, but no output holds 951618a84cb117da \(the command it ran: printf '%s' 'other' \| sha256sum\)/.test(bWrong.why) &&
    !/wasn't the one asked for/.test(bWrong.why) &&
    !/differs from the reply/.test(bWrong.why),
  '(b): no output has the value: names the command it ran, and claims no cause (not another command, not output and reply differing)',
);
const bMixed = verdict([ask, call('t1', cmd), result('t1', 'timeout', true), call('t2', cmd), result('t2', want), say('x')], 'x');
check(bMixed.kind === 'b' && bMixed.calls.length === 2, '(b): one call errored and a retry ran: it ran, so (b), not (c)');
const bErrored = verdict([ask, call('t1', cmd), result('t1', `${want}\nexit status 1`, true), say('It failed.')], 'It failed.');
check(bErrored.kind === 'b' && /output has 951618a84cb117da but the reply doesn't/.test(bErrored.why), '(b): an errored call whose output has the value ran: (b), not (c)');

// The turn, and only the turn
const earlier = [user('an earlier turn'), call('e1', cmd), result('e1', want), say(want)];
check(verdict([...earlier, ask, say('wrong')], 'wrong').kind === 'a', "turn: an earlier turn's bash call doesn't count");
const later = [user('a later turn'), call('l1', cmd), result('l1', want)];
check(verdict([ask, say('wrong'), ...later], 'wrong').kind === 'a', "turn: a later turn's bash call doesn't count");
check(verdict([ask, say('first'), ask, call('t9', cmd), result('t9', want), say('second')], 'second').kind === 'b', 'turn: the last user message holding the marker is the turn');

// unclassified
const u = verdict([user('something else'), say('x')], 'x');
check(u.kind === 'unclassified' && /no user message holding j15-abc-123/.test(u.why), 'unclassified: the turn is not in the file');
check(verdict([], 'x').kind === 'unclassified' && verdict(undefined, 'x').kind === 'unclassified', 'unclassified: an empty or missing file');
check(shellTurnVerdict({ records: [ask, say('x')], marker: '', want, reply: 'x' }).kind === 'unclassified', 'unclassified: no marker never matches every turn');
check(verdict([{ type: 'model_change', provider: 'p' }, 'not an object', null, ask, say('x')], 'x').kind === 'a', 'records that are not messages are skipped');

// J15 calls classifyShellTurn, which never throws: a record that makes the classifier throw is "unclassified".
const hostile = msg({ role: 'assistant', content: [{ type: 'toolCall', id: 'h1', name: { toString: 1, valueOf: 1 } }] });
let threw = false;
try {
  verdict([ask, hostile, say('x')], 'x');
} catch {
  threw = true;
}
check(threw, 'control: that record makes shellTurnVerdict itself throw');
let safe;
try {
  safe = classifyShellTurn({ records: [ask, hostile, say('x')], marker, want, reply: 'x' });
} catch (error) {
  safe = { kind: 'threw', why: String(error) };
}
check(safe.kind === 'unclassified' && /couldn't be classified/.test(safe.why), "classifyShellTurn: a record that throws is unclassified, it doesn't throw");
check(classifyShellTurn({ records: [ask, call('t1', cmd), result('t1', want), say(want)], marker, want, reply: want }).kind === 'ok', 'classifyShellTurn: otherwise the same verdict');

console.log(`shell evidence self-test: ${checks - failures}/${checks} checks passed${failures ? `, ${failures} FAILED` : ''}`);
process.exit(failures ? 1 : 0);
