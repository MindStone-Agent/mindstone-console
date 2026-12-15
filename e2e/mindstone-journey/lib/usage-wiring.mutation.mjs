// Mutation check for J14's wiring (lib/usage-wiring.selftest.mjs, console #220): the spec is broken one way at a time in a
// temporary copy, and the self-test run against that copy must fail on the case named for the break. The breaks include
// the ones an independent reviewer made by hand (the empty state calls removed, U4 back to the bare download wait, the alert
// filter dropped, a wrong column, a wrong test id, a fixed role). A break that doesn't apply exactly once is a failure of this
// check, never a kill, and so is a self-test that fails some other way. The working tree is never changed. No dependencies.
//
//   node usage-wiring.mutation.mjs
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const source = fs.readFileSync(path.join(here, '..', 'journey.spec.ts'), 'utf8');
const selftest = path.join(here, 'usage-wiring.selftest.mjs');

/** A break: every `find` occurs exactly once; `replaceAll` is for the four call sites. */
const MUTANTS = [
  {
    name: 'every empty-state check call removed (the empty-state check is gone from J14)',
    kills: 'wire 7: U1',
    edits: [
      { find: "    await expectRowsNotFalselyEmpty(page, 'U1 (All time)');\n" },
      { find: "    await expectRowsNotFalselyEmpty(page, 'U2 (weeks, All time)');\n" },
      { find: "    await expectRowsNotFalselyEmpty(page, 'U4 (days, All time)');\n" },
      { find: "    await expectRowsNotFalselyEmpty(page, 'U7 (All time)');\n" },
    ],
  },
  {
    name: 'all four empty-state check calls commented out',
    kills: 'wire 7: U1',
    edits: [
      {
        find: "    await expectRowsNotFalselyEmpty(page, 'U1 (All time)');\n",
        replace: "    // await expectRowsNotFalselyEmpty(page, 'U1 (All time)');\n",
      },
      {
        find: "    await expectRowsNotFalselyEmpty(page, 'U2 (weeks, All time)');\n",
        replace: "    // await expectRowsNotFalselyEmpty(page, 'U2 (weeks, All time)');\n",
      },
      {
        find: "    await expectRowsNotFalselyEmpty(page, 'U4 (days, All time)');\n",
        replace: "    // await expectRowsNotFalselyEmpty(page, 'U4 (days, All time)');\n",
      },
      {
        find: "    await expectRowsNotFalselyEmpty(page, 'U7 (All time)');\n",
        replace: "    // await expectRowsNotFalselyEmpty(page, 'U7 (All time)');\n",
      },
    ],
  },
  {
    name: "U1's empty-state check call is not awaited",
    kills: 'wire 7: U1',
    edits: [
      {
        find: "await expectRowsNotFalselyEmpty(page, 'U1 (All time)')",
        replace: "void expectRowsNotFalselyEmpty(page, 'U1 (All time)')",
      },
    ],
  },
  {
    name: 'U4 back to a bare download wait written with backticks, the old call kept in a comment',
    kills: 'wire 1:',
    edits: [
      {
        find: "    const download = await downloadOrRefusal(\n      page,\n      'csv',\n      page.getByRole('button', { name: 'Export CSV', exact: true }),\n    );",
        replace:
          "    // was: downloadOrRefusal(page, 'csv', page.getByRole('button', { name: 'Export CSV', exact: true }))\n    const [download] = await Promise.all([\n      page.waitForEvent(`download`, { timeout: 60_000 }),\n      page.getByRole('button', { name: 'Export CSV', exact: true }).click(),\n    ]);",
      },
    ],
  },
  {
    name: 'the role="alert" selector kept only in a comment, the waiter without it',
    kills: 'wire 4:',
    edits: [
      {
        find: '  const alert = p\n    .locator(\'[data-testid="ms-usage-export-note"][role="alert"]\')',
        replace:
          '  // [data-testid="ms-usage-export-note"][role="alert"]\n  const alert = p\n    .locator(\'[data-testid="ms-usage-export-note"]\')',
      },
    ],
  },
  {
    name: 'the wait for rows or the empty state skipped',
    kills: 'wire 8:',
    edits: [
      {
        find: "  await expect(\n    p.getByTestId('ms-usage-groups').or(empty),",
        replace: "  await expect(\n    p.getByTestId('ms-usage-groups'),",
      },
    ],
  },
  {
    name: 'only U2 loses its empty-state check call',
    kills: 'wire 7: U2',
    edits: [{ find: "    await expectRowsNotFalselyEmpty(page, 'U2 (weeks, All time)');\n" }],
  },
  {
    name: "U1's call is named for another step",
    kills: 'wire 7: U1',
    edits: [
      {
        find: "expectRowsNotFalselyEmpty(page, 'U1 (All time)')",
        replace: "expectRowsNotFalselyEmpty(page, 'U3 (All time)')",
      },
    ],
  },
  {
    name: 'U4 back to the bare download wait (the pre-#220 behaviour)',
    kills: 'wire 1:',
    edits: [
      {
        find: "    const download = await downloadOrRefusal(\n      page,\n      'csv',\n      page.getByRole('button', { name: 'Export CSV', exact: true }),\n    );",
        replace:
          "    const [download] = await Promise.all([\n      page.waitForEvent('download', { timeout: 60_000 }),\n      page.getByRole('button', { name: 'Export CSV', exact: true }).click(),\n    ]);",
      },
    ],
  },
  {
    name: 'U8 back to the bare download wait',
    kills: 'wire 1:',
    edits: [
      {
        find: 'const download = await downloadOrRefusal(page, format, page.getByTestId(button));',
        replace:
          "const [download] = await Promise.all([page.waitForEvent('download', { timeout: 60_000 }), page.getByTestId(button).click()]);",
      },
    ],
  },
  {
    name: 'the alert filter dropped from the waiter (a success note can win the race)',
    kills: 'wire 4:',
    edits: [
      {
        find: '[data-testid="ms-usage-export-note"][role="alert"]',
        replace: '[data-testid="ms-usage-export-note"]',
      },
    ],
  },
  {
    name: "the note's role read as a fixed 'alert'",
    kills: 'wire 5:',
    edits: [{ find: "role: await note.first().getAttribute('role'),", replace: "role: 'alert'," }],
  },
  {
    name: 'a failed outcome no longer throws',
    kills: 'wire 6:',
    edits: [
      { find: "if (outcome.kind !== 'downloaded') throw new Error(outcome.message);", replace: '' },
    ],
  },
  {
    name: 'a wrong calls column in the price table read',
    kills: 'wire 9:',
    edits: [
      {
        find: "table.locator('tbody tr td:nth-child(2)')",
        replace: "table.locator('tbody tr td:nth-child(5)')",
      },
    ],
  },
  {
    name: 'a wrong price table test id',
    kills: 'wire 9:',
    edits: [
      {
        find: "const table = p.getByTestId('ms-prices-table');",
        replace: "const table = p.getByTestId('ms-prices-tablex');",
      },
    ],
  },
  {
    name: 'a wrong empty-state test id',
    kills: 'wire 8:',
    edits: [
      {
        find: "const empty = p.getByTestId('ms-usage-empty');",
        replace: "const empty = p.getByTestId('ms-usage-emptyx');",
      },
    ],
  },
  {
    name: 'the verdict is not told whether the price table was on screen',
    kills: 'wire 10:',
    edits: [{ find: '    priceTable,\n    priceError,', replace: '    priceError,' }],
  },
  {
    name: 'the verdict is computed but never expected',
    kills: 'wire 10:',
    edits: [
      {
        find: "expect(verdict.ok, `${what}: ${verdict.ok ? '' : verdict.why}`).toBe(true);",
        replace: '',
      },
    ],
  },
];

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'usage-wiring-mutation-'));
let killed = 0;
const bad = [];
try {
  for (const mutant of MUTANTS) {
    let mutated = source;
    let problem = '';
    for (const edit of mutant.edits) {
      const count = mutated.split(edit.find).length - 1;
      if (count !== 1) {
        problem = `the text to change occurs ${count} times: ${edit.find.slice(0, 60)}`;
        break;
      }
      mutated = mutated.replace(edit.find, () => edit.replace ?? '');
    }
    if (problem) {
      bad.push(`${mutant.name} (${problem})`);
      continue;
    }
    const file = path.join(dir, `m${killed + bad.length}.spec.ts`);
    fs.writeFileSync(file, mutated);
    const run = spawnSync(process.execPath, [selftest, file], { encoding: 'utf8' });
    const out = `${run.stdout}${run.stderr}`;
    const named = out.split('\n').some((line) => line.startsWith(`FAIL ${mutant.kills}`));
    if (run.status === 1 && named && out.includes('Usage wiring self-test failed')) {
      killed += 1;
      console.log(`killed: ${mutant.name} [FAIL ${mutant.kills}]`);
    } else {
      bad.push(
        `${mutant.name} (${run.status === 0 ? 'survived' : `failed, but not on "${mutant.kills}": ${out.split('\n').find((l) => l.startsWith('FAIL') || /Error/.test(l)) ?? `exit ${run.status}`}`})`,
      );
      console.log(`NOT KILLED: ${bad[bad.length - 1]}`);
    }
  }
} finally {
  fs.rmSync(dir, { recursive: true, force: true });
}
if (bad.length) {
  console.log(`Usage wiring mutation check failed: ${killed} killed, ${bad.length} not.`);
  for (const line of bad) console.log(`  - ${line}`);
  process.exit(1);
}
console.log(`Usage wiring mutation check passed: all ${killed} breaks killed by name.`);
