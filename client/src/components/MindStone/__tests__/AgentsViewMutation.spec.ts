/**
 * Runs scripts/mindstone-agents-view-mutation.mjs (console #203) end to end: every mutant in the
 * Agents page mutation script must apply, parse, and be killed by the named test's assertion, so a
 * test run carries the kill table and not just the unmutated suites. The script restores every file
 * it mutates, and this spec is run on its own (the script edits source files while it runs).
 */
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';

jest.setTimeout(300000);

const ROOT = join(__dirname, '..', '..', '..', '..', '..');
const MUTANTS = ['A1', 'A2', 'A3', 'A4', 'A5', 'A6', 'A7', 'A8', 'A9', 'A10', 'A11'];

describe('Agents page mutation script (console #203)', () => {
  it('runs every mutant and kills each with its named test assertion', () => {
    const run = spawnSync(
      process.execPath,
      [join(ROOT, 'scripts', 'mindstone-agents-view-mutation.mjs')],
      { cwd: ROOT, encoding: 'utf8', timeout: 280000 },
    );
    const output = `${run.stdout ?? ''}\n${run.stderr ?? ''}`;

    expect(run.error).toBeUndefined();
    expect(run.status).toBe(0);
    expect(output).toContain('ok control: every named test passes on the unmutated code');
    for (const id of MUTANTS) {
      expect(output).toContain(`ok ${id} `);
      expect(output).toContain(`killed by "`);
    }
    expect(output).toContain('mutation check: all 11 mutants killed');
  });
});
