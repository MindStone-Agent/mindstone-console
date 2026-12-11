// When a sent message's reply is done (console #198): the harness waits for the turn's real end, never for the
// reply's text to stop changing. A proposal block the gateway holds back makes the visible text go quiet while the
// turn is still running, and a step that moves on then (navigates, reads Approvals) disconnects and stops it.
//
// Done is read from the Console server's own generation state, GET /api/agents/chat/status/<conversation>:
// - `active: false` (no running job; a finished job's record is deleted, so this is the usual answer) with the
//   reply stored and not unfinished: the turn COMPLETED;
// - `active: false` with the reply stored unfinished (a Stop or a disconnect wrote it): the turn was STOPPED;
// - `active: true` (running, or paused on a live approval prompt), or 503 SERVER_NOT_READY (the terminal write is
//   still in progress): not done;
// - any other answer (404, another error, a body without a boolean `active`): not done, fail closed. The wait then
//   ends at its limit naming the status answer; an unreadable status never passes a step.
//
// The verdict names the rule that ended the wait, so a failing step says why: completed, stopped, timeout-active,
// timeout-no-reply or timeout-status. Pure, so lib/reply-wait.selftest.mjs runs the same code offline.

const ENDED_BY = Object.freeze({
  completed: 'completed',
  stopped: 'stopped',
  timeoutActive: 'timeout-active',
  timeoutNoReply: 'timeout-no-reply',
  timeoutStatus: 'timeout-status',
});

/** What the status answer says: running (with the job's status), idle, finishing, or unreadable (with why). */
function readStatus(status) {
  if (!status || typeof status.httpStatus !== 'number') return { kind: 'unreadable', why: 'no status answer' };
  const body = status.json && typeof status.json === 'object' ? status.json : undefined;
  if (status.httpStatus === 503 && body?.code === 'SERVER_NOT_READY') return { kind: 'finishing' };
  if (status.httpStatus !== 200) return { kind: 'unreadable', why: `GET /api/agents/chat/status answered ${status.httpStatus}` };
  if (typeof body?.active !== 'boolean') return { kind: 'unreadable', why: 'GET /api/agents/chat/status answered 200 without a boolean "active"' };
  return body.active ? { kind: 'running', job: typeof body.status === 'string' ? body.status : 'active' } : { kind: 'idle' };
}

/**
 * One poll's verdict.
 * @param {{
 *   messages?: Array<{ messageId: string, parentMessageId?: string, isCreatedByUser?: boolean, unfinished?: boolean, text: string, errorText?: string }>,
 *   messagesStatus?: number,
 *   userText?: string,
 *   status?: { httpStatus: number, json?: unknown },
 * }} poll `userText` undefined means the conversation's first user turn.
 * @returns {{ done: boolean, endedBy?: string, user?: object, reply?: object, state: string, timeoutRule: string }}
 *   `timeoutRule`: the rule the wait ends by if its limit comes on this poll.
 */
function replyWaitVerdict(poll) {
  const status = readStatus(poll.status);
  const messages = poll.messagesStatus === 200 && Array.isArray(poll.messages) ? poll.messages : undefined;
  const users = (messages ?? []).filter((m) => m.isCreatedByUser && (poll.userText === undefined || m.text === poll.userText));
  const user = poll.userText === undefined ? users[0] : users[users.length - 1];
  const reply = user && (messages ?? []).find((m) => !m.isCreatedByUser && m.parentMessageId === user.messageId);
  const replyState = !messages
    ? `GET /api/messages answered ${poll.messagesStatus ?? 'nothing'}`
    : !user
      ? 'the user turn not stored'
      : !reply
        ? 'no reply stored'
        : reply.unfinished
          ? 'the reply stored unfinished'
          : 'the reply stored finished';
  if (status.kind === 'unreadable') {
    return { done: false, user, reply, state: `${replyState}; the turn's state unknown: ${status.why}`, timeoutRule: ENDED_BY.timeoutStatus };
  }
  if (status.kind === 'running' || status.kind === 'finishing') {
    const turn = status.kind === 'running' ? `the turn still running (job ${status.job})` : 'the turn ending (its terminal write not done yet)';
    return { done: false, user, reply, state: `${replyState}; ${turn}`, timeoutRule: ENDED_BY.timeoutActive };
  }
  // No job is running: the stored rows are the turn's last word.
  if (!user || !reply) return { done: false, user, reply, state: `${replyState}; no turn running`, timeoutRule: ENDED_BY.timeoutNoReply };
  return {
    done: true,
    endedBy: reply.unfinished ? ENDED_BY.stopped : ENDED_BY.completed,
    user,
    reply,
    state: `${replyState}; no turn running`,
    timeoutRule: reply.unfinished ? ENDED_BY.stopped : ENDED_BY.completed,
  };
}

/**
 * The wait's state across polls, as waitForReplyTo keeps it: `step` takes each poll (and the time it was read)
 * and returns that poll's verdict; `last` is the latest, for the message when the limit comes. Done is decided
 * by `replyWaitVerdict` alone: no text-quiet timer (the rule #198 removed).
 */
function createReplyWait() {
  let last;
  return {
    step(poll, _nowMs) {
      last = replyWaitVerdict(poll);
      return last;
    },
    get last() {
      return last;
    },
  };
}

module.exports = { ENDED_BY, readStatus, replyWaitVerdict, createReplyWait };
