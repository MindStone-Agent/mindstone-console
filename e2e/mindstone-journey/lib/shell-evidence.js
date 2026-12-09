/**
 * J15 (shell tools): what happened in the turn where the agent was asked to run a command, from the Pi session
 * file of that turn, so a wrong reply is classified from evidence and not from screenshots. Shared with
 * lib/shell-evidence.selftest.mjs.
 *
 * A Pi session file is JSONL. Its `{ type: "message", message }` lines hold the turn: the user's message, the
 * assistant's messages (whose content has `{ type: "toolCall", id, name, arguments }` blocks) and one
 * `{ role: "toolResult", toolCallId, toolName, content, isError }` message per call. Shell tools give the agent
 * Pi's built-in `bash` tool, in the sandbox or on the server.
 *
 * shellTurnVerdict sorts the turn into one of:
 * - "ok": the reply has the command's value;
 * - "a": no bash tool call, so the model answered without running it (model output);
 * - "b": the tool ran and the reply doesn't have the value: either its output has it and the reply left it out, or
 *   no command it ran printed it (the command and its output are quoted, without a guess at why);
 * - "c": every bash call was refused or errored (or has no result), and none printed the value, with the reason;
 * - "unclassified": the turn isn't in the session file, so nothing can be said.
 * It never decides pass or fail: J15 fails on the reply alone, in every case but "ok".
 */

const TOOL = 'bash';
const CLIP = 300;

/** One line, at most CLIP characters, so a reason fits in the results row. */
function clip(value) {
  const text = String(value ?? '').replace(/\s+/g, ' ').trim();
  return text.length > CLIP ? `${text.slice(0, CLIP)}…` : text;
}

/** A message's text: a string, or the text blocks of a content array. */
function textOf(content) {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content
    .filter((block) => block && block.type === 'text' && typeof block.text === 'string')
    .map((block) => block.text)
    .join('\n');
}

/**
 * The turn's messages: from the last user message holding `marker` up to the next user message. Undefined when no
 * user message holds it.
 */
function turnMessages(records, marker) {
  const messages = (Array.isArray(records) ? records : [])
    .map((record) => (record && record.type === 'message' && record.message && typeof record.message === 'object' ? record.message : undefined))
    .filter(Boolean);
  let start = -1;
  messages.forEach((message, i) => {
    if (message.role === 'user' && marker && textOf(message.content).includes(marker)) start = i;
  });
  if (start < 0) return undefined;
  const next = messages.findIndex((message, i) => i > start && message.role === 'user');
  return messages.slice(start, next < 0 ? undefined : next);
}

/**
 * `records`: the session file's parsed lines. `marker`: text only this turn's user message holds (J15's nonce).
 * `want`: the command's value. `reply`: the reply the Console stored. Returns the kind, the reason in one line, every
 * bash call with its result, and the names of any other tools the turn called.
 */
function shellTurnVerdict({ records, marker, want, reply }) {
  const turn = turnMessages(records, marker);
  if (!turn) {
    return {
      kind: 'unclassified',
      why: `the Pi session file has no user message holding ${marker}, so the turn can't be classified`,
      calls: [],
      otherTools: [],
    };
  }
  const results = new Map();
  for (const message of turn) if (message.role === 'toolResult' && message.toolCallId) results.set(message.toolCallId, message);
  const calls = [];
  const otherTools = [];
  for (const message of turn) {
    if (message.role !== 'assistant' || !Array.isArray(message.content)) continue;
    for (const block of message.content) {
      if (!block || block.type !== 'toolCall') continue;
      if (block.name !== TOOL) {
        otherTools.push(String(block.name));
        continue;
      }
      const result = results.get(block.id);
      calls.push({
        id: block.id,
        arguments: block.arguments ?? null,
        result: result ? { isError: result.isError === true, output: textOf(result.content) } : null,
      });
    }
  }
  const text = String(reply ?? '');
  const base = { calls, otherTools };
  if (want && text.includes(want)) return { kind: 'ok', why: `the reply has the command's value ${want}`, ...base };
  if (!calls.length) {
    const others = otherTools.length ? `; it called only ${otherTools.join(', ')}` : '';
    return { kind: 'a', why: `(a) no ${TOOL} tool call: the model answered without running it (model output)${others}`, ...base };
  }
  // A call ran if it succeeded, or if its output holds the value anyway (a command that printed it, then exited
  // non-zero): that output came from running it, so it isn't (c).
  const ran = calls.filter((call) => call.result && (!call.result.isError || (want && call.result.output.includes(want))));
  if (!ran.length) {
    const reasons = calls.map((call) => (call.result ? `errored: ${clip(call.result.output) || 'no output'}` : 'no result recorded'));
    return { kind: 'c', why: `(c) the ${TOOL} tool was refused or errored: ${reasons.join('; ')}`, ...base };
  }
  const right = ran.find((call) => call.result.output.includes(want));
  const shown = right ?? ran[ran.length - 1];
  const command = clip(shown.arguments && typeof shown.arguments === 'object' ? shown.arguments.command : shown.arguments);
  const seen = `output "${clip(shown.result.output)}", reply "${clip(text)}"`;
  // Two different misses: the tool printed the value and the reply left it out, or no command it ran printed it
  // (why not, the row doesn't guess: the command and its output are quoted).
  const why = right
    ? `(b) the ${TOOL} tool's output has ${want} but the reply doesn't: ${seen}`
    : `(b) the ${TOOL} tool ran, but no output holds ${want} (the command it ran: ${command || 'none recorded'}): ${seen}`;
  return { kind: 'b', why, ...base };
}

/**
 * shellTurnVerdict that never throws: a record malformed enough to throw is evidence that can't be read, so it is
 * "unclassified", never a verdict. J15 calls this one.
 */
function classifyShellTurn(args) {
  try {
    return shellTurnVerdict(args);
  } catch (error) {
    return {
      kind: 'unclassified',
      why: `the gateway's record couldn't be classified: ${clip(error instanceof Error ? error.message : safeString(error))}`,
      calls: [],
      otherTools: [],
    };
  }
}

/** String(value), or a placeholder for a value whose conversion throws. */
function safeString(value) {
  try {
    return String(value);
  } catch {
    return '(unprintable)';
  }
}

module.exports = { TOOL, shellTurnVerdict, classifyShellTurn, turnMessages, textOf };
