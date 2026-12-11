// Mutation check for the reply wait (lib/reply-wait.js, console #198): each rule is broken in a temporary copy
// of the module, and lib/reply-wait.selftest.mjs run against that copy must fail on the case named for the
// mutant. A mutant that doesn't parse is a failure of this check, never a kill, and so is a self-test that
// fails some other way. The working tree is never changed. No dependencies.
//
//   node reply-wait.mutation.mjs
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const source = fs.readFileSync(path.join(here, 'reply-wait.js'), 'utf8');
const selftest = path.join(here, 'reply-wait.selftest.mjs');

const MUTANTS = [
  {
    name: "the old rule restored (the last same-text turn, a finished reply unchanged for 2 s is done, the status ignored)",
    kills: "case 6:",
    find: "    step(poll, _nowMs) {\n      let verdict = replyWaitVerdict(poll);\n      if (verdict.done && verdict.endedBy !== ENDED_BY.completed) {\n        const confirmed = previous?.endedBy === verdict.endedBy && previous?.reply?.messageId === verdict.reply?.messageId;\n        if (!confirmed) verdict = { ...verdict, done: false, state: `${verdict.state}; ended unfinished on one poll, confirming on the next` };\n      }\n      previous = replyWaitVerdict(poll);\n      last = verdict;\n      return verdict;\n    },",
    replace: "    step(poll, nowMs) {\n      const users = (poll.messages ?? []).filter((m) => m.isCreatedByUser && (poll.userText === undefined || m.text === poll.userText));\n      const user = poll.userText === undefined ? users[0] : users[users.length - 1];\n      const r = user && (poll.messages ?? []).find((m) => !m.isCreatedByUser && m.parentMessageId === user.messageId);\n      last = { done: false, user, reply: r, replies: r ? 1 : 0, state: 'the old rule', timeoutRule: ENDED_BY.timeoutNoReply };\n      if (r && !r.unfinished) {\n        const sig = `${r.errorText}|${r.text}`;\n        if (sig === this.seen && nowMs - this.since > 2_000) return (last = { ...last, done: true, endedBy: ENDED_BY.completed });\n        if (sig !== this.seen) { this.seen = sig; this.since = nowMs; }\n      }\n      return last;\n    },",
  },
  {
    name: "an unfinished end on one poll ends the wait (no confirmation)",
    kills: "case 1:",
    find: "const confirmed = previous?.endedBy === verdict.endedBy && previous?.reply?.messageId === verdict.reply?.messageId;",
    replace: "const confirmed = true;",
  },
  {
    name: "the poll reads the messages before the status",
    kills: "case 1b:",
    find: "  const status = await read.status();\n  const messages = await read.messages();",
    replace: "  const messages = await read.messages();\n  const status = await read.status();",
  },
  {
    name: "the status is asked with the legacy protocol (no v2 marker)",
    kills: "case 1c:",
    find: "return `/api/agents/chat/status/${encodeURIComponent(conversationId)}?generationProtocolVersion=2`;",
    replace: "return `/api/agents/chat/status/${encodeURIComponent(conversationId)}`;",
  },
  {
    name: "a status without a boolean \"active\" reads as no turn running",
    kills: "case 5: status a 200 without \"active\"",
    find: "if (typeof body?.active !== 'boolean') return { kind: 'unreadable', why: 'GET /api/agents/chat/status answered 200 without a boolean \"active\"' };",
    replace: "if (typeof body?.active !== 'boolean') return { kind: 'idle' };",
  },
  {
    name: "a status that is not 200 (404, an error) reads as no turn running",
    kills: "case 5: status 404",
    find: "if (status.httpStatus !== 200) return { kind: 'unreadable', why: `GET /api/agents/chat/status answered ${status.httpStatus}` };",
    replace: "if (status.httpStatus !== 200) return { kind: 'idle' };",
  },
  {
    name: "no status answer reads as no turn running",
    kills: "case 5: status no answer",
    find: "if (!status || typeof status.httpStatus !== 'number') return { kind: 'unreadable', why: 'no status answer' };",
    replace: "if (!status || typeof status.httpStatus !== 'number') return { kind: 'idle' };",
  },
  {
    name: "503 SERVER_NOT_READY reads as no turn running",
    kills: "case 3:",
    find: "if (status.httpStatus === 503 && body?.code === 'SERVER_NOT_READY') return { kind: 'finishing' };",
    replace: "if (status.httpStatus === 503 && body?.code === 'SERVER_NOT_READY') return { kind: 'idle' };",
  },
  {
    name: "a job paused on an approval prompt reads as no turn running",
    kills: "case 8c:",
    find: "return body.active ? { kind: 'running',",
    replace: "return body.active && body.status !== 'requires_action' ? { kind: 'running',",
  },
  {
    name: "an unfinished reply ends the wait as completed",
    kills: "case 4:",
    find: "  if (!reply.unfinished) return { ...base, done: true, endedBy: ENDED_BY.completed,",
    replace: "  if (true) return { ...base, done: true, endedBy: ENDED_BY.completed,",
  },
  {
    name: "an aborted job's unfinished end isn't named stopped",
    kills: "case 4b:",
    find: "status.job === 'aborted' ? ENDED_BY.stopped",
    replace: "status.job === 'x-aborted' ? ENDED_BY.stopped",
  },
  {
    name: "an errored job's unfinished end isn't named error",
    kills: "case 4c:",
    find: "status.job === 'error' ? ENDED_BY.error",
    replace: "status.job === 'x-error' ? ENDED_BY.error",
  },
  {
    name: "the turn match dropped: a user turn stored before the send can be this one",
    kills: "case 6:",
    find: " && !prior.has(m.messageId)",
    replace: "",
  },
  {
    name: "the text match dropped: any new user turn is this one",
    kills: "case 6b:",
    find: "m.isCreatedByUser && m.text === poll.userText && !prior.has(m.messageId)",
    replace: "m.isCreatedByUser && !prior.has(m.messageId)",
  },
  {
    name: "the first reply under the turn wins, not the newest",
    kills: "case 6d:",
    find: "  const reply = newest(replies);",
    replace: "  const reply = replies[0];",
  },
  {
    name: "a thrown wait records no error class or message",
    kills: "case 9:",
    find: "    ...(input.error\n",
    replace: "    ...(false\n",
  },
  {
    name: "the recorded error message keeps credentials",
    kills: "case 9b:",
    find: "  return String(text)\n    .replace(",
    replace: "  return String(text).slice(0, 300);\n  void String(text)\n    .replace(",
  },
  {
    name: "the confirmation doesn't need the same rule on both polls",
    kills: "case 4d:",
    find: "const confirmed = previous?.endedBy === verdict.endedBy && previous?.reply?.messageId === verdict.reply?.messageId;",
    replace: "const confirmed = previous?.done === true && previous?.reply?.messageId === verdict.reply?.messageId;",
  },
  {
    name: "the confirmation doesn't need the same reply on both polls",
    kills: "case 4e:",
    find: "const confirmed = previous?.endedBy === verdict.endedBy && previous?.reply?.messageId === verdict.reply?.messageId;",
    replace: "const confirmed = previous?.endedBy === verdict.endedBy;",
  },
  {
    name: "bearer and basic are redacted only as \"Bearer\" and \"Basic\"",
    kills: "case 9b: lowercase bearer",
    find: ".replace(/\\b(bearer|basic)\\s+[A-Za-z0-9._~+/=-]+/gi, '$1 [redacted]')",
    replace: ".replace(/\\b(Bearer|Basic)\\s+[A-Za-z0-9._~+/=-]+/g, '$1 [redacted]')",
  },
  {
    name: "cookie headers aren't redacted",
    kills: "case 9b: a Cookie header",
    find: ".replace(/\\b((?:set-)?cookie\\s*:)[^\\r\\n]*/gi, '$1 [redacted]')",
    replace: "",
  },
];

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'reply-wait-mutation-'));
let killed = 0;
const bad = [];
try {
  for (const mutant of MUTANTS) {
    const count = source.split(mutant.find).length - 1;
    if (count !== 1) {
      bad.push(`${mutant.name} (the text to change occurs ${count} times)`);
      continue;
    }
    const file = path.join(dir, `m${killed + bad.length}.js`);
    fs.writeFileSync(file, source.replace(mutant.find, mutant.replace));
    if (spawnSync(process.execPath, ['--check', file]).status !== 0) {
      bad.push(`${mutant.name} (does not parse)`);
      continue;
    }
    const run = spawnSync(process.execPath, [selftest, file], { encoding: 'utf8' });
    const out = `${run.stdout}${run.stderr}`;
    const named = out.split('\n').some((line) => line.startsWith(`FAIL ${mutant.kills}`));
    if (run.status === 1 && named && out.includes('Reply wait self-test failed')) {
      killed += 1;
      console.log(`killed: ${mutant.name} [FAIL ${mutant.kills}]`);
    } else {
      bad.push(`${mutant.name} (${run.status === 0 ? 'survived' : `failed, but not on "${mutant.kills}": ${out.split('\n').find((l) => l.startsWith('FAIL') || /Error/.test(l)) ?? `exit ${run.status}`}`})`);
      console.log(`NOT KILLED: ${bad[bad.length - 1]}`);
    }
  }
} finally {
  fs.rmSync(dir, { recursive: true, force: true });
}
if (bad.length) {
  console.log(`Reply wait mutation check failed: ${killed} killed, ${bad.length} not.`);
  for (const line of bad) console.log(`  - ${line}`);
  process.exit(1);
}
console.log(`Reply wait mutation check passed: all ${killed} mutants killed by name.`);
