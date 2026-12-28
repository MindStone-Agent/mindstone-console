// Offline self-test of the reply wait (lib/reply-wait.js, console #198). Each case feeds a timeline of polls (what
// GET /api/agents/chat/status and GET /api/messages answered) through the same `createReplyWait().step`
// waitForReplyTo uses, and checks where the wait ends and the rule it names; the poll order, the status path and
// the evidence of a thrown wait are checked on the same functions waitForReplyTo calls. No dependencies.
//
//   node reply-wait.selftest.mjs [path/to/reply-wait.js]
//
// The optional path runs the cases against another copy of the module (lib/reply-wait.mutation.mjs runs each
// mutant that way; every one must fail a case named for it).
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const here = path.dirname(fileURLToPath(import.meta.url));
const modulePath = path.resolve(process.argv[2] ?? path.join(here, 'reply-wait.js'));
const { ENDED_BY, STATUS_HEADERS, statusPath, createReplyWait, pollOnce, describeEnd } = require(modulePath);

const ASK = 'Please create a skill for me and propose it for install.';
const userTurn = { messageId: 'u1', isCreatedByUser: true, text: ASK, createdAt: '2026-12-11T15:00:10.000Z' };
const reply = (text, extra = {}) => ({ messageId: 'r1', parentMessageId: 'u1', isCreatedByUser: false, text, createdAt: '2026-12-11T15:00:11.000Z', ...extra });
const running = { httpStatus: 200, json: { active: true, status: 'running' } };
const idle = { httpStatus: 200, json: { active: false } };
const poll = (messages, status, extra = {}) => ({ messagesStatus: 200, messages, status, userText: ASK, ...extra });

/** Runs polls in order until one is done; returns where and how the wait ended (or how it would at the limit). */
function runWait(polls) {
  const wait = createReplyWait();
  for (const [index, p] of polls.entries()) {
    const verdict = wait.step(p, index * 1_500);
    if (verdict.done) return { endedAt: index, endedBy: verdict.endedBy, verdict };
  }
  return { endedAt: undefined, endedBy: wait.last?.timeoutRule, verdict: wait.last };
}

const failures = [];
function check(name, condition, detail) {
  if (condition) console.log(`PASS ${name}`);
  else {
    failures.push(name);
    console.log(`FAIL ${name}: ${detail}`);
  }
}

// 1. REACHABLE, the disconnect snapshot: every viewer left mid-run, so the Console stored the reply unfinished
//    (request.js allSubscribersLeft), then the run ended and overwrote it finished. A poll can pair that stale
//    unfinished row with "no job running"; the next poll sees the finished row. It must end completed, never as an
//    unfinished end on the one straddling poll.
{
  const snapshot = reply('Here is the skill, and', { unfinished: true });
  const r = runWait([poll([userTurn, snapshot], running), poll([userTurn, snapshot], idle), poll([userTurn, reply('Here is the skill, and outputs. Done.')], idle)]);
  check(
    'case 1: a disconnect snapshot read with "no job running" on one poll is confirmed on the next, so the finished row ends it completed',
    r.endedAt === 2 && r.endedBy === ENDED_BY.completed,
    `ended at poll ${r.endedAt} by ${r.endedBy}`,
  );
}

// 1b. The poll order: the status first, then the messages (a status that says no job is running means the final
//     write is done, so the messages read after it are final), asked with the v2 generation protocol.
{
  const order = [];
  await pollOnce({ status: async () => { order.push('status'); return idle; }, messages: async () => { order.push('messages'); return []; } });
  check('case 1b: each poll reads the turn status before the messages', order.join(',') === 'status,messages', `order ${order.join(',')}`);
  check(
    'case 1c: the status is asked with generation protocol v2 (v1 deletes parked steers on a jobless read)',
    /\?generationProtocolVersion=2$/.test(statusPath('c 1')) && statusPath('c 1').includes('/api/agents/chat/status/c%201') && STATUS_HEADERS['X-LibreChat-Generation-Protocol'] === '2',
    `${statusPath('c 1')} ${JSON.stringify(STATUS_HEADERS)}`,
  );
}

// 1d. SYNTHETIC GUARD (not a state the Console produces: it stores no finished row while its job runs): a finished
//     row with the job still running is not done until the job ends.
{
  const polls = [];
  for (let i = 0; i < 10; i += 1) polls.push(poll([userTurn, reply('Here is the skill.')], running));
  polls.push(poll([userTurn, reply('Here is the skill.')], idle));
  const r = runWait(polls);
  check('case 1d (synthetic guard): a finished row while the job runs is not done until the job ends', r.endedAt === 10 && r.endedBy === ENDED_BY.completed, `ended at poll ${r.endedAt} by ${r.endedBy}`);
}

// 2. A completed reply: stored finished, no job running. Done at once, completed.
{
  const r = runWait([poll([userTurn], running), poll([userTurn, reply('Done.')], idle)]);
  check('case 2: a completed reply is done, ended by "completed"', r.endedAt === 1 && r.endedBy === ENDED_BY.completed, `ended at ${r.endedAt} by ${r.endedBy}`);
}

// 3. The terminal write still in progress (503 SERVER_NOT_READY): not done, then done once it answers idle.
{
  const notReady = { httpStatus: 503, json: { code: 'SERVER_NOT_READY' } };
  const r = runWait([poll([userTurn, reply('Done.')], notReady), poll([userTurn, reply('Done.')], notReady), poll([userTurn, reply('Done.')], idle)]);
  check('case 3: 503 SERVER_NOT_READY is not done', r.endedAt === 2 && r.endedBy === ENDED_BY.completed, `ended at ${r.endedAt} by ${r.endedBy}`);
  const limit = runWait([poll([userTurn, reply('Done.')], notReady)]);
  check('case 3b: still finishing at the limit ends as "timeout-active"', limit.endedAt === undefined && limit.endedBy === ENDED_BY.timeoutActive, `ended at ${limit.endedAt} by ${limit.endedBy}`);
}

// 4. An unfinished end, on two polls in a row: "ended-unfinished" with no job record (the usual case: a finished
//    job's record is deleted), "stopped" when the job record says aborted, "error" when it says error.
{
  const cut = reply('Here is the skill, and outputs', { unfinished: true });
  const r = runWait([poll([userTurn, cut], idle), poll([userTurn, cut], idle)]);
  check('case 4: an unfinished reply with no job running, on two polls, ends as "ended-unfinished"', r.endedAt === 1 && r.endedBy === ENDED_BY.endedUnfinished, `ended at ${r.endedAt} by ${r.endedBy}`);
  const aborted = { httpStatus: 200, json: { active: false, status: 'aborted' } };
  const s = runWait([poll([userTurn, cut], aborted), poll([userTurn, cut], aborted)]);
  check('case 4b: with the job record saying aborted, it ends as "stopped"', s.endedAt === 1 && s.endedBy === ENDED_BY.stopped, `ended at ${s.endedAt} by ${s.endedBy}`);
  const errored = { httpStatus: 200, json: { active: false, status: 'error' } };
  const e = runWait([poll([userTurn, cut], errored), poll([userTurn, cut], errored)]);
  check('case 4c: with the job record saying error, it ends as "error"', e.endedAt === 1 && e.endedBy === ENDED_BY.error, `ended at ${e.endedAt} by ${e.endedBy}`);
  // The confirmation needs the same rule on both polls: the job record saying aborted, then gone, is two rules.
  const flip = runWait([poll([userTurn, cut], aborted), poll([userTurn, cut], idle), poll([userTurn, cut], idle)]);
  check('case 4d: an unfinished end whose rule changes between polls (aborted, then no job record) is confirmed only by two polls of the same rule', flip.endedAt === 2 && flip.endedBy === ENDED_BY.endedUnfinished, `ended at ${flip.endedAt} by ${flip.endedBy}`);
  // ... and the same reply on both polls: a snapshot under the fallback id, then one under the reply's own id.
  const fallback = reply('Here is', { messageId: 'u1_', unfinished: true, createdAt: '2026-12-11T15:00:11.000Z' });
  const ownId = reply('Here is the skill, and', { messageId: 'r1', unfinished: true, createdAt: '2026-12-11T15:00:20.000Z' });
  const moved = runWait([poll([userTurn, fallback], idle), poll([userTurn, fallback, ownId], idle), poll([userTurn, fallback, ownId], idle)]);
  check('case 4e: an unfinished end whose reply changes between polls is confirmed only by two polls of the same reply', moved.endedAt === 2 && moved.verdict.reply.messageId === 'r1', `ended at ${moved.endedAt} with ${moved.verdict?.reply?.messageId}`);
}

// 5. Fail closed on the status answer: 404, a 500, a 200 without a boolean "active", a 200 that isn't JSON, and no
//    answer at all are never done, even with a finished reply stored; at the limit the wait names the answer.
{
  const unreadable = [
    ['404', { httpStatus: 404, json: { error: 'Not Found' } }, 'answered 404'],
    ['500', { httpStatus: 500, json: { error: 'boom' } }, 'answered 500'],
    ['a 200 without "active"', { httpStatus: 200, json: { streamId: 'x' } }, 'without a boolean "active"'],
    ['a 200 with "active" as a string', { httpStatus: 200, json: { active: 'false' } }, 'without a boolean "active"'],
    ['a 200 that is not JSON', { httpStatus: 200, json: '<html>' }, 'without a boolean "active"'],
    ['no answer', undefined, 'no status answer'],
  ];
  for (const [name, status, why] of unreadable) {
    const r = runWait([poll([userTurn, reply('Done.')], status), poll([userTurn, reply('Done.')], status)]);
    check(
      `case 5: status ${name} is never done; the limit ends it as "timeout-status", naming the answer`,
      r.endedAt === undefined && r.endedBy === ENDED_BY.timeoutStatus && r.verdict.state.includes(why),
      `ended at ${r.endedAt} by ${r.endedBy}: ${r.verdict?.state}`,
    );
  }
}

// 6. REACHABLE, the same-text race: the wait starts the moment the message is sent, so the first polls can run
//    before this turn's user row is stored, with no job yet (the jobless status answers inactive).
{
  const earlierUser = { messageId: 'u0', isCreatedByUser: true, text: ASK, createdAt: '2026-12-11T14:59:00.000Z' };
  const earlierReply = { messageId: 'r0', parentMessageId: 'u0', isCreatedByUser: false, text: 'An earlier answer.', createdAt: '2026-12-11T14:59:01.000Z' };
  // (a) An earlier turn with the SAME text, finished, stored before the send: never this turn.
  const r = runWait([
    poll([earlierUser, earlierReply], idle, { priorUserIds: ['u0'] }),
    poll([earlierUser, earlierReply], idle, { priorUserIds: ['u0'] }),
    poll([earlierUser, earlierReply], idle, { priorUserIds: ['u0'] }),
    poll([earlierUser, earlierReply, userTurn], running, { priorUserIds: ['u0'] }),
    poll([earlierUser, earlierReply, userTurn, reply('Now.')], idle, { priorUserIds: ['u0'] }),
  ]);
  check(
    'case 6: an earlier turn with the same text, stored before the send, is never this turn (not done until this turn\'s reply)',
    r.endedAt === 4 && r.endedBy === ENDED_BY.completed && r.verdict.reply.messageId === 'r1',
    `ended at ${r.endedAt} by ${r.endedBy} with ${r.verdict?.reply?.messageId}`,
  );
  // (b) An earlier turn with OTHER text (a fresh conversation, nothing known before the send), this turn not stored.
  const other = runWait([poll([{ ...earlierUser, text: 'Hello' }, earlierReply], idle)]);
  check('case 6b: a turn with other text is never this turn; no reply yet ends as "timeout-no-reply"', other.endedAt === undefined && other.endedBy === ENDED_BY.timeoutNoReply, `ended at ${other.endedAt} by ${other.endedBy}`);
  // (c) A reply to another user turn.
  const elsewhere = runWait([poll([userTurn, { messageId: 'r9', parentMessageId: 'u9', isCreatedByUser: false, text: 'Another turn.' }], idle)]);
  check('case 6c: a reply to another user turn is not matched', elsewhere.endedAt === undefined && elsewhere.endedBy === ENDED_BY.timeoutNoReply, `ended at ${elsewhere.endedAt} by ${elsewhere.endedBy}`);
  // (d) Two replies under this turn (a regenerate, or a snapshot under a fallback id): the newest by createdAt.
  const older = { messageId: 'r1_', parentMessageId: 'u1', isCreatedByUser: false, text: 'Here is', unfinished: true, createdAt: '2026-12-11T15:00:11.000Z' };
  const newer = { messageId: 'r1', parentMessageId: 'u1', isCreatedByUser: false, text: 'Here is the whole reply.', createdAt: '2026-12-11T15:00:30.000Z' };
  const two = runWait([poll([userTurn, older, newer], idle)]);
  check('case 6d: of two replies under this turn, the newest by createdAt is the one, and both are counted', two.endedAt === 0 && two.verdict.reply.messageId === 'r1' && two.verdict.replies === 2, `ended at ${two.endedAt} with ${two.verdict?.reply?.messageId} (${two.verdict?.replies})`);
}

// 7. The first-turn path (no user text): the conversation's first user turn and its reply.
{
  const r = runWait([{ messagesStatus: 200, messages: [userTurn, reply('Hi.')], status: idle, userText: undefined }]);
  check('case 7: without user text, the first user turn\'s reply is used', r.endedAt === 0 && r.verdict.reply.messageId === 'r1', `ended at ${r.endedAt}`);
}

// 8. Messages unreadable, or the turn still running at the limit, end by their own rule.
{
  const r = runWait([poll(undefined, idle, { messagesStatus: 500 })]);
  check('case 8: messages not readable and no job: "timeout-no-reply", naming the answer', r.endedBy === ENDED_BY.timeoutNoReply && r.verdict.state.includes('answered 500'), `${r.endedBy}: ${r.verdict?.state}`);
  const active = runWait([poll([userTurn, reply('Here is', { unfinished: true })], running)]);
  check('case 8b: still running at the limit (a disconnect snapshot stored) ends as "timeout-active", with the job\'s state', active.endedBy === ENDED_BY.timeoutActive && active.verdict.state.includes('job running'), `${active.endedBy}: ${active.verdict?.state}`);
  const paused = runWait([poll([userTurn, reply('Here is', { unfinished: true })], { httpStatus: 200, json: { active: true, status: 'requires_action' } })]);
  check('case 8c: a job paused on an approval prompt is not done ("timeout-active", job requires_action)', paused.endedAt === undefined && paused.endedBy === ENDED_BY.timeoutActive && paused.verdict.state.includes('requires_action'), `${paused.endedBy}: ${paused.verdict?.state}`);
}

// 9. A wait that threw (a STALL, a token failure, a closed page) is still recorded: rule "stall", the error's class
//    and message with credentials redacted, the last state and status, and the polls so far.
{
  const stallError = Object.assign(new Error('STALL: GET /api/messages/c1 got no answer in 30s (Authorization: Bearer eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.abcdefghij token=supersecretvalue123)'), { name: 'StallError' });
  const record = describeEnd({ turn: ASK, conversationId: 'c1', verdict: { user: userTurn, reply: undefined, replies: 0, state: 'no reply stored; the turn still running (job running)' }, endedBy: 'stall', lastStatus: running, lastStatusAt: '2026-12-11T15:00:12.000Z', startedAt: '2026-12-11T15:00:10.000Z', endedAt: '2026-12-11T15:00:45.000Z', polls: 3, error: stallError });
  const json = JSON.stringify(record);
  check(
    'case 9: a thrown wait is recorded as "stall", with the error\'s class and message, the last status and the polls',
    record.endedBy === ENDED_BY.stall && record.errorClass === 'StallError' && record.errorMessage.startsWith('STALL: GET /api/messages/c1') && record.status?.active === true && record.statusAt === '2026-12-11T15:00:12.000Z' && record.polls === 3 && record.userMessageId === 'u1',
    json,
  );
  check(
    'case 9b: the recorded error message carries no credential (bearer token, JWT, key=value secret)',
    !/eyJhbGci|supersecretvalue123/.test(json) && json.includes('[redacted'),
    json,
  );
  const leaks = [
    ['lowercase bearer', 'authorization: bearer lowercasetokenvalue1', 'lowercasetokenvalue1'],
    ['Basic auth', 'Authorization: Basic dXNlcjpzZWNyZXRwYXNz', 'dXNlcjpzZWNyZXRwYXNz'],
    ['a Cookie header', 'Cookie: session=cookievalue42; other=x', 'cookievalue42'],
    ['connect.sid', 'sent connect.sid=s%3Asidvalue99.sig', 'sidvalue99'],
    ['an sk- key', 'used sk-proj-ABCDEFGHIJKLMNOP1234', 'ABCDEFGHIJKLMNOP1234'],
    ['a hex secret', 'value 0123456789abcdef0123456789abcdef', '0123456789abcdef0123456789abcdef'],
    ['a base64-like secret', 'blob QUJDREVGR0hJSktMTU5PUFFSU1RVVldYWVowMTIzNDU2Nzg5', 'QUJDREVGR0hJSktMTU5PUFFSU1RVVldYWVowMTIzNDU2Nzg5'],
  ];
  for (const [name, message, secret] of leaks) {
    const leaked = JSON.stringify(describeEnd({ turn: ASK, conversationId: 'c1', endedBy: 'stall', polls: 0, error: new Error(message) }));
    check(`case 9b: ${name} is redacted from the recorded message`, !leaked.includes(secret) && leaked.includes('[redacted'), leaked);
  }
  const uuid = describeEnd({ turn: ASK, conversationId: 'c1', endedBy: 'stall', polls: 0, error: new Error('STALL: GET /api/messages/3fa85f64-5717-4562-b3fc-2c963f66afa6 got no answer in 30s') });
  check('case 9b: a conversation id (a UUID) in the message is kept', String(uuid.errorMessage ?? '').includes('3fa85f64-5717-4562-b3fc-2c963f66afa6'), JSON.stringify(uuid));
  const plain = describeEnd({ turn: ASK, conversationId: 'c1', verdict: undefined, endedBy: 'stall', polls: 0, error: new TypeError('page closed') });
  check('case 9c: any thrown error (a closed page) is recorded as "stall" with its class', plain.endedBy === ENDED_BY.stall && plain.errorClass === 'TypeError' && plain.errorMessage === 'page closed' && plain.state === 'no poll answered', JSON.stringify(plain));
  const before = describeEnd({ turn: ASK, conversationId: 'c1', endedBy: 'stall', state: "before the send: the conversation's earlier turns could not be read", polls: 0, error: new Error('GET /api/messages answered 500') });
  check('case 9e: a failure before the send is recorded as "stall" with its own state', before.endedBy === ENDED_BY.stall && String(before.state).startsWith('before the send') && before.errorMessage === 'GET /api/messages answered 500', JSON.stringify(before));
  const done = describeEnd({ turn: ASK, conversationId: 'c1', verdict: { user: userTurn, reply: reply('x'), replies: 1, state: 's' }, endedBy: 'completed', lastStatus: idle, polls: 2 });
  check('case 9d: a completed wait records its rule and reply id, and no error fields', done.endedBy === 'completed' && done.replyMessageId === 'r1' && !('errorClass' in done), JSON.stringify(done));
}

if (failures.length) {
  console.log(`Reply wait self-test failed: ${failures.length} case(s).`);
  process.exit(1);
}
console.log('Reply wait self-test passed.');
