import { stripCssReferences } from '~/utils/mermaid';

/**
 * `url(` and 2,000 spaces with no `)`: a pattern that backtracks over the spaces takes over a
 * second on this, and minutes on a little more. Kept in its own file, and small, so that such a
 * pattern fails the budget here instead of stalling the run.
 */
const BUDGET_MS = 100;

it('reads url( and 2,000 spaces within the budget', () => {
  stripCssReferences('.a{fill:url(#g)}');
  const start = performance.now();
  const css = stripCssReferences(`.c{fill:url(${' '.repeat(2_000)}x`);

  expect(performance.now() - start).toBeLessThan(BUDGET_MS);
  expect(css).toBe('');
});
