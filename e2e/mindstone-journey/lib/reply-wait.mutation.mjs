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
    name: 'the old rule restored: a finished reply whose text is unchanged for 2 s is done, the status ignored',
    kills: 'case 1:',
    find: '    step(poll, _nowMs) {\n      last = replyWaitVerdict(poll);\n      return last;\n    },',
    replace: [
      '    step(poll, nowMs) {',
      '      last = replyWaitVerdict(poll);',
      '      const r = last.reply;',
      '      if (r && !r.unfinished && !r.errorText) {',
      '        if (r.text === this.seen && nowMs - this.since > 2_000) return (last = { ...last, done: true, endedBy: ENDED_BY.completed });',
      '        if (r.text !== this.seen) { this.seen = r.text; this.since = nowMs; }',
      '      }',
      '      return last;',
      '    },',
    ].join('\n'),
  },
  {
    name: 'a status without a boolean "active" reads as no turn running',
    kills: 'case 5: status a 200 without "active"',
    find: "if (typeof body?.active !== 'boolean') return { kind: 'unreadable', why: 'GET /api/agents/chat/status answered 200 without a boolean \"active\"' };",
    replace: "if (typeof body?.active !== 'boolean') return { kind: 'idle' };",
  },
  {
    name: 'a status that is not 200 (404, an error) reads as no turn running',
    kills: 'case 5: status 404',
    find: "if (status.httpStatus !== 200) return { kind: 'unreadable', why: `GET /api/agents/chat/status answered ${status.httpStatus}` };",
    replace: "if (status.httpStatus !== 200) return { kind: 'idle' };",
  },
  {
    name: 'no status answer reads as no turn running',
    kills: 'case 5: status no answer',
    find: "if (!status || typeof status.httpStatus !== 'number') return { kind: 'unreadable', why: 'no status answer' };",
    replace: "if (!status || typeof status.httpStatus !== 'number') return { kind: 'idle' };",
  },
  {
    name: '503 SERVER_NOT_READY reads as no turn running',
    kills: 'case 3:',
    find: "if (status.httpStatus === 503 && body?.code === 'SERVER_NOT_READY') return { kind: 'finishing' };",
    replace: "if (status.httpStatus === 503 && body?.code === 'SERVER_NOT_READY') return { kind: 'idle' };",
  },
  {
    name: 'a job paused on an approval prompt reads as no turn running',
    kills: 'case 8c:',
    find: "return body.active ? { kind: 'running',",
    replace: "return body.active && body.status !== 'requires_action' ? { kind: 'running',",
  },
  {
    name: 'an unfinished reply ends the wait as completed',
    kills: 'case 4:',
    find: '    endedBy: reply.unfinished ? ENDED_BY.stopped : ENDED_BY.completed,',
    replace: '    endedBy: ENDED_BY.completed,',
  },
  {
    name: 'the first user turn with the text is used, not the last',
    kills: 'case 6c:',
    find: 'const user = poll.userText === undefined ? users[0] : users[users.length - 1];',
    replace: 'const user = users[0];',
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
