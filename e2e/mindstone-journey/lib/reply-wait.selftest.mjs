// Offline self-test of the reply wait (lib/reply-wait.js, console #198): a step that sends a message waits for
// the turn's real end, read from the Console's generation state, never for the reply's text to go quiet.
// Each case feeds a timeline of polls (what GET /api/messages and GET /api/agents/chat/status answered, and
// when) through the same `createReplyWait().step` waitForReplyTo uses, and checks where the wait ends and the
// rule it names. No dependencies.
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
const { ENDED_BY, createReplyWait } = require(modulePath);

const ASK = 'Please create a skill for me and propose it for install.';
const userTurn = { messageId: 'u1', isCreatedByUser: true, text: ASK };
const reply = (text, extra = {}) => ({ messageId: 'r1', parentMessageId: 'u1', isCreatedByUser: false, text, ...extra });
const running = { httpStatus: 200, json: { active: true, status: 'running' } };
const idle = { httpStatus: 200, json: { active: false } };
const poll = (at, messages, status, extra = {}) => ({ at, messagesStatus: 200, messages, status, userText: ASK, ...extra });

/** Runs polls in order until one is done; returns where and how the wait ended (or how it would at the limit). */
function runWait(polls) {
  const wait = createReplyWait();
  for (const [index, p] of polls.entries()) {
    const verdict = wait.step(p, p.at);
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

// 1. The hidden-proposal pause: the reply's text is stored and unchanged for ten polls over 15 s, but the job is
//    still running (the gateway holds back a proposal block). Not done until the job is no longer active.
{
  const shown = reply('Here is the skill, drafted to your spec.');
  const polls = [];
  for (let i = 0; i < 10; i += 1) polls.push(poll(i * 1_500, [userTurn, shown], running));
  polls.push(poll(15_000, [userTurn, reply('Here is the skill, drafted to your spec.\n\n(Waiting for your approval on the Approvals page.)')], idle));
  const r = runWait(polls);
  check(
    'case 1: a reply whose text is quiet while its turn still runs (a held proposal) is not done until the job ends',
    r.endedAt === 10 && r.endedBy === ENDED_BY.completed && r.verdict.reply.text.includes('Waiting for your approval'),
    `ended at poll ${r.endedAt} by ${r.endedBy}`,
  );
}

// 2. A completed reply: stored finished, no job running. Done at once, completed.
{
  const r = runWait([poll(0, [userTurn], running), poll(1_500, [userTurn, reply('Done.')], idle)]);
  check('case 2: a completed reply is done, ended by "completed"', r.endedAt === 1 && r.endedBy === ENDED_BY.completed, `ended at ${r.endedAt} by ${r.endedBy}`);
}

// 3. The terminal write still in progress (503 SERVER_NOT_READY): not done, then done once it answers idle.
{
  const notReady = { httpStatus: 503, json: { code: 'SERVER_NOT_READY' } };
  const r = runWait([poll(0, [userTurn, reply('Done.')], notReady), poll(1_500, [userTurn, reply('Done.')], notReady), poll(3_000, [userTurn, reply('Done.')], idle)]);
  check('case 3: 503 SERVER_NOT_READY is not done', r.endedAt === 2 && r.endedBy === ENDED_BY.completed, `ended at ${r.endedAt} by ${r.endedBy}`);
  const limit = runWait([poll(0, [userTurn, reply('Done.')], notReady)]);
  check('case 3b: still finishing at the limit ends as "timeout-active"', limit.endedAt === undefined && limit.endedBy === ENDED_BY.timeoutActive, `ended at ${limit.endedAt} by ${limit.endedBy}`);
}

// 4. A stopped turn: the reply stored unfinished and no job running. The wait ends at once, as "stopped".
{
  const r = runWait([poll(0, [userTurn, reply('Here is the skill, and outputs', { unfinished: true })], running), poll(1_500, [userTurn, reply('Here is the skill, and outputs', { unfinished: true })], idle)]);
  check('case 4: an unfinished reply with no job running ends the wait as "stopped"', r.endedAt === 1 && r.endedBy === ENDED_BY.stopped, `ended at ${r.endedAt} by ${r.endedBy}`);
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
    const r = runWait([poll(0, [userTurn, reply('Done.')], status), poll(1_500, [userTurn, reply('Done.')], status)]);
    check(
      `case 5: status ${name} is never done; the limit ends it as "timeout-status", naming the answer`,
      r.endedAt === undefined && r.endedBy === ENDED_BY.timeoutStatus && r.verdict.state.includes(why),
      `ended at ${r.endedAt} by ${r.endedBy}: ${r.verdict?.state}`,
    );
  }
}

// 6. Another turn's reply is never this one's: an earlier turn with the same text (the last one is used), a reply
//    to another user turn, and a different conversation's rows.
{
  const earlierUser = { messageId: 'u0', isCreatedByUser: true, text: ASK };
  const earlierReply = { messageId: 'r0', parentMessageId: 'u0', isCreatedByUser: false, text: 'An earlier answer.' };
  const r = runWait([poll(0, [earlierUser, earlierReply, userTurn], idle)]);
  check('case 6: an earlier turn\'s reply is not this turn\'s; no reply stored ends as "timeout-no-reply"', r.endedAt === undefined && r.endedBy === ENDED_BY.timeoutNoReply, `ended at ${r.endedAt} by ${r.endedBy}`);
  const other = runWait([poll(0, [userTurn, { messageId: 'r9', parentMessageId: 'u9', isCreatedByUser: false, text: 'Another turn.' }], idle)]);
  check('case 6b: a reply to another user turn is not matched', other.endedAt === undefined && other.endedBy === ENDED_BY.timeoutNoReply, `ended at ${other.endedAt} by ${other.endedBy}`);
  const both = runWait([poll(0, [earlierUser, earlierReply, userTurn, reply('Now.')], idle)]);
  check('case 6c: with both turns stored, the last one\'s reply is the one returned', both.endedAt === 0 && both.verdict.reply.messageId === 'r1', `ended at ${both.endedAt} with ${both.verdict?.reply?.messageId}`);
}

// 7. The first-turn path (no user text): the conversation's first user turn and its reply.
{
  const r = runWait([{ at: 0, messagesStatus: 200, messages: [userTurn, reply('Hi.')], status: idle, userText: undefined }]);
  check('case 7: without user text, the first user turn\'s reply is used', r.endedAt === 0 && r.verdict.reply.messageId === 'r1', `ended at ${r.endedAt}`);
}

// 8. Messages unreadable, or the turn still running at the limit, end by their own rule.
{
  const r = runWait([poll(0, undefined, idle, { messagesStatus: 500 })]);
  check('case 8: messages not readable and no job: "timeout-no-reply", naming the answer', r.endedBy === ENDED_BY.timeoutNoReply && r.verdict.state.includes('answered 500'), `${r.endedBy}: ${r.verdict?.state}`);
  const active = runWait([poll(0, [userTurn, reply('Here is')], running)]);
  check('case 8b: still running at the limit ends as "timeout-active", with the job\'s state', active.endedBy === ENDED_BY.timeoutActive && active.verdict.state.includes('job running'), `${active.endedBy}: ${active.verdict?.state}`);
  const paused = runWait([poll(0, [userTurn, reply('Here is')], { httpStatus: 200, json: { active: true, status: 'requires_action' } })]);
  check('case 8c: a job paused on an approval prompt is not done ("timeout-active", job requires_action)', paused.endedAt === undefined && paused.endedBy === ENDED_BY.timeoutActive && paused.verdict.state.includes('requires_action'), `${paused.endedBy}: ${paused.verdict?.state}`);
}

if (failures.length) {
  console.log(`Reply wait self-test failed: ${failures.length} case(s).`);
  process.exit(1);
}
console.log('Reply wait self-test passed.');
