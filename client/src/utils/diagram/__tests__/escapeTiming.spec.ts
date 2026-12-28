import { isInstallSource, findRemoteDiagramSources } from '../sources';

/**
 * Ten escapes in a row: a pattern that backtracks over CSS escapes takes about a second on this,
 * and minutes on a little more. Kept in its own file, and small, so that such a pattern fails the
 * budget here instead of stalling the run.
 */
const BUDGET_MS = 100;

it('reads ten escapes in a row within the budget', () => {
  findRemoteDiagramSources('flowchart TD\n  A --> B\n  %% url(x)', isInstallSource);
  const text = `flowchart TD\n  A --> B\n  %% ${'\\abcdef'.repeat(10)}`;
  const start = performance.now();
  findRemoteDiagramSources(text, isInstallSource);

  expect(performance.now() - start).toBeLessThan(BUDGET_MS);
});
