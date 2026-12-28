// When a sent message's reply is done (console #198): the harness waits for the turn's end as the Console's own
// generation state says, and names the rule that ended each wait.
//
// Each poll reads GET /api/agents/chat/status/<conversation> FIRST, then GET /api/messages/<conversation>
// (`pollOnce`). A status read at t0 that says no job is running means any terminal write finished before t0, so
// the messages read after it can't be an older snapshot (the Console writes an unfinished reply row mid-run when
// every viewer disconnects, request.js allSubscribersLeft, and overwrites it at the end).
//
// The status answer (always asked with generationProtocolVersion=2, as the real client asks: v1 deletes parked
// steers on a jobless read):
// - 200 `active: false`: no job running (a finished job's record is deleted, so this is the usual answer);
// - 200 `active: true` (running, or paused on a live approval prompt), or 503 SERVER_NOT_READY (the terminal write
//   is still in progress): not done;
// - anything else (404, another error, a body without a boolean `active`): not done, fail closed; the wait ends at
//   its limit naming the answer, never as a pass.
//
// The turn is THIS one: the user row with the sent text that wasn't there before the send (`priorUserIds`), the
// newest such; without text, the conversation's first user turn. Its reply is the newest assistant row whose
// parent is that turn (by createdAt; the number found is reported).
//
// The rules that end a wait:
// - completed: no job running, the reply stored and not unfinished;
// - ended-unfinished / stopped / error: no job running and the reply stored unfinished, seen on two polls in a row
//   (the same reply, the same rule). With the status read first, one poll can't pair a stale row with "no job
//   running", so the second poll is an extra layer, not the fix. `stopped` when the job record says aborted (that
//   includes an approval prompt that expired: the status route doesn't say why a job aborted, and the record it reads
//   can belong to a newer job on the same conversation); `error` when it says error. A finished job's record is
//   usually gone already, so most such turns end as `ended-unfinished` (a Stop, a disconnect, or an error the Console
//   stored no error row for: it stores none when a partial row exists);
// - timeout-active (the turn still running or finishing at the limit), timeout-no-reply, timeout-status (the status
//   answer unreadable);
// - stall: a call threw (a STALL, a token failure, a closed page), or the turns before the send couldn't be read:
//   `describeEnd` records it with the error's class and its message, redacted as `redact` says.
// Pure, so lib/reply-wait.selftest.mjs runs the same code offline.

const ENDED_BY = Object.freeze({
  completed: 'completed',
  endedUnfinished: 'ended-unfinished',
  stopped: 'stopped',
  error: 'error',
  timeoutActive: 'timeout-active',
  timeoutNoReply: 'timeout-no-reply',
  timeoutStatus: 'timeout-status',
  stall: 'stall',
});

/** The status route, asked the way the Console's own client asks (generation protocol v2). */
function statusPath(conversationId) {
  return `/api/agents/chat/status/${encodeURIComponent(conversationId)}?generationProtocolVersion=2`;
}
const STATUS_HEADERS = Object.freeze({ 'X-LibreChat-Generation-Protocol': '2' });

/** What the status answer says: running (with the job's status), idle (with the ended job's status, if any), finishing, or unreadable. */
function readStatus(status) {
  if (!status || typeof status.httpStatus !== 'number') return { kind: 'unreadable', why: 'no status answer' };
  const body = status.json && typeof status.json === 'object' ? status.json : undefined;
  if (status.httpStatus === 503 && body?.code === 'SERVER_NOT_READY') return { kind: 'finishing' };
  if (status.httpStatus !== 200) return { kind: 'unreadable', why: `GET /api/agents/chat/status answered ${status.httpStatus}` };
  if (typeof body?.active !== 'boolean') return { kind: 'unreadable', why: 'GET /api/agents/chat/status answered 200 without a boolean "active"' };
  const job = typeof body.status === 'string' ? body.status : undefined;
  return body.active ? { kind: 'running', job: job ?? 'active' } : { kind: 'idle', job };
}

/** The newest of `rows` by createdAt (a row without one counts as oldest; ties keep the later row). */
function newest(rows) {
  let best;
  for (const row of rows) {
    if (!best || String(row.createdAt ?? '') >= String(best.createdAt ?? '')) best = row;
  }
  return best;
}

/**
 * One poll's verdict.
 * @param {{
 *   messages?: Array<{ messageId: string, parentMessageId?: string, isCreatedByUser?: boolean, unfinished?: boolean, text: string, errorText?: string, createdAt?: string }>,
 *   messagesStatus?: number,
 *   userText?: string,
 *   priorUserIds?: string[],
 *   status?: { httpStatus: number, json?: unknown },
 * }} poll
 * @returns {{ done: boolean, endedBy?: string, user?: object, reply?: object, replies: number, state: string, timeoutRule: string }}
 */
function replyWaitVerdict(poll) {
  const status = readStatus(poll.status);
  const messages = poll.messagesStatus === 200 && Array.isArray(poll.messages) ? poll.messages : undefined;
  const prior = new Set(poll.priorUserIds ?? []);
  let user;
  if (poll.userText === undefined) {
    user = (messages ?? []).find((m) => m.isCreatedByUser);
  } else {
    user = newest((messages ?? []).filter((m) => m.isCreatedByUser && m.text === poll.userText && !prior.has(m.messageId)));
  }
  const replies = user ? (messages ?? []).filter((m) => !m.isCreatedByUser && m.parentMessageId === user.messageId) : [];
  const reply = newest(replies);
  const replyState = !messages
    ? `GET /api/messages answered ${poll.messagesStatus ?? 'nothing'}`
    : !user
      ? 'this turn\'s user row not stored'
      : !reply
        ? 'no reply stored'
        : reply.unfinished
          ? 'the reply stored unfinished'
          : 'the reply stored finished';
  const base = { user, reply, replies: replies.length };
  if (status.kind === 'unreadable') {
    return { ...base, done: false, state: `${replyState}; the turn's state unknown: ${status.why}`, timeoutRule: ENDED_BY.timeoutStatus };
  }
  if (status.kind === 'running' || status.kind === 'finishing') {
    const turn = status.kind === 'running' ? `the turn still running (job ${status.job})` : 'the turn ending (its terminal write not done yet)';
    return { ...base, done: false, state: `${replyState}; ${turn}`, timeoutRule: ENDED_BY.timeoutActive };
  }
  const idle = `no turn running${status.job ? ` (job ${status.job})` : ''}`;
  if (!user || !reply) return { ...base, done: false, state: `${replyState}; ${idle}`, timeoutRule: ENDED_BY.timeoutNoReply };
  if (!reply.unfinished) return { ...base, done: true, endedBy: ENDED_BY.completed, state: `${replyState}; ${idle}`, timeoutRule: ENDED_BY.completed };
  const endedBy = status.job === 'aborted' ? ENDED_BY.stopped : status.job === 'error' ? ENDED_BY.error : ENDED_BY.endedUnfinished;
  return { ...base, done: true, endedBy, state: `${replyState}; ${idle}`, timeoutRule: endedBy };
}

/**
 * The wait's state across polls, as waitForReplyTo keeps it. `step` takes each poll and returns its verdict;
 * an unfinished end must be seen on two polls in a row (the same reply, the same rule) before it ends the wait.
 */
function createReplyWait() {
  let last;
  let previous;
  return {
    step(poll, _nowMs) {
      let verdict = replyWaitVerdict(poll);
      if (verdict.done && verdict.endedBy !== ENDED_BY.completed) {
        const confirmed = previous?.endedBy === verdict.endedBy && previous?.reply?.messageId === verdict.reply?.messageId;
        if (!confirmed) verdict = { ...verdict, done: false, state: `${verdict.state}; ended unfinished on one poll, confirming on the next` };
      }
      previous = replyWaitVerdict(poll);
      last = verdict;
      return verdict;
    },
    get last() {
      return last;
    },
  };
}

/** One poll: the turn's status first, then the messages (the order is the rule, see above). */
async function pollOnce(read) {
  const status = await read.status();
  const messages = await read.messages();
  return { status, messages };
}

/**
 * An error's message with these redacted, then cut to 300 characters:
 * - `Bearer <token>` and `Basic <credentials>`, in any case;
 * - cookies: a `Cookie:` or `Set-Cookie:` value to the end of its line, and `connect.sid=...`;
 * - JWTs (`eyJ....`);
 * - the value after `token`, `key`, `secret`, `password` or `authorization` and `:` or `=` (8 characters or more);
 * - unlabelled key-like strings: `sk-`/`pk-`/`rk-` keys, 32 or more hex digits in a row, and 40 or more base64-like
 *   characters in a row (a UUID, with its dashes, is not one).
 * Anything else is left as written.
 */
function redact(text) {
  return String(text)
    .replace(/\b(bearer|basic)\s+[A-Za-z0-9._~+/=-]+/gi, '$1 [redacted]')
    .replace(/\b((?:set-)?cookie\s*:)[^\r\n]*/gi, '$1 [redacted]')
    .replace(/\bconnect\.sid=[^\s;,"']+/gi, 'connect.sid=[redacted]')
    .replace(/eyJ[A-Za-z0-9_-]{6,}\.[A-Za-z0-9_-]{6,}\.[A-Za-z0-9_-]*/g, '[redacted-jwt]')
    .replace(/((?:token|key|secret|password|authorization)["']?\s*[:=]\s*["']?)[^\s"',;&]{8,}/gi, '$1[redacted]')
    .replace(/\b(?:sk|pk|rk)-[A-Za-z0-9_-]{12,}/g, '[redacted-key]')
    .replace(/\b[A-Fa-f0-9]{32,}\b/g, '[redacted-hex]')
    .replace(/[A-Za-z0-9+/_]{40,}={0,2}/g, '[redacted-secret]')
    .slice(0, 300);
}

/**
 * The evidence for one wait, as one JSON line: the turn, the conversation, the ids, the rule, the state, the status
 * answer that ended it (its deciding fields only, never the reply's content) and when, and for a throw the error's
 * class and redacted message.
 */
function describeEnd(input) {
  const status = input.lastStatus;
  const body = status?.json && typeof status.json === 'object' ? status.json : undefined;
  return {
    turn: input.turn === undefined ? null : String(input.turn).slice(0, 120),
    conversationId: input.conversationId ?? null,
    userMessageId: input.verdict?.user?.messageId ?? null,
    replyMessageId: input.verdict?.reply?.messageId ?? null,
    replies: input.verdict?.replies ?? 0,
    endedBy: input.error ? ENDED_BY.stall : input.endedBy,
    state: input.state ?? input.verdict?.state ?? 'no poll answered',
    status: status
      ? {
          httpStatus: status.httpStatus,
          ...(body && 'active' in body ? { active: body.active } : {}),
          ...(typeof body?.status === 'string' ? { job: body.status } : {}),
          ...(typeof body?.code === 'string' ? { code: body.code } : {}),
          ...(body === undefined && typeof status.json === 'string' ? { body: redact(status.json).slice(0, 80) } : {}),
        }
      : null,
    statusAt: input.lastStatusAt || null,
    ...(input.error
      ? { errorClass: (input.error && input.error.name) || typeof input.error, errorMessage: redact(input.error && input.error.message !== undefined ? input.error.message : input.error) }
      : {}),
    startedAt: input.startedAt ?? null,
    endedAt: input.endedAt ?? null,
    polls: input.polls ?? 0,
  };
}

module.exports = { ENDED_BY, STATUS_HEADERS, statusPath, readStatus, replyWaitVerdict, createReplyWait, pollOnce, redact, describeEnd };
