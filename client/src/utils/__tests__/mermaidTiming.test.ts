import { sanitizeMermaidSvg, stripCssReferences } from '~/utils/mermaid';

/**
 * The sanitizer reads every style text and attribute of the SVG mermaid returns, so its time has
 * to grow in proportion to the text. Each input here is built to make a pattern that backtracks
 * take seconds or minutes; each must be read well inside the budget.
 */
const BUDGET_MS = 100;

const fill = (unit: string, length: number) =>
  unit.repeat(Math.ceil(length / unit.length)).slice(0, length);

function timed<T>(run: () => T) {
  const start = performance.now();
  const value = run();
  return { ms: performance.now() - start, value };
}

beforeAll(() => {
  sanitizeMermaidSvg(
    '<svg xmlns="http://www.w3.org/2000/svg"><style>.a{fill:url(#g)}</style></svg>',
  );
});

describe('time the sanitizer takes', () => {
  it('sanitizes a style with url( and 6,000 spaces within the budget, and drops it', () => {
    const svg = `<svg xmlns="http://www.w3.org/2000/svg"><style>.c{fill:url(${' '.repeat(6_000)}x</style><rect class="c" width="5" height="5"></rect></svg>`;
    const { ms, value } = timed(() => sanitizeMermaidSvg(svg));

    expect(ms).toBeLessThan(BUDGET_MS);
    expect(value).not.toContain('url(');
    expect(value).toContain('<rect');
  });

  it.each([10_000, 100_000])('reads %d characters of each slow form within the budget', (size) => {
    for (const css of [
      `.c{fill:url(${' '.repeat(size)}x`,
      fill('url(', size),
      fill('url("', size),
      fill("url('", size),
      fill('@import ', size),
      fill('.c{fill:url(//remote.example/p.svg#g)} ', size),
      fill('.c{fill:url(#g)} ', size),
    ]) {
      const { ms } = timed(() => stripCssReferences(css));
      expect({ form: css.slice(0, 16), ms: ms < BUDGET_MS ? 'in budget' : ms }).toEqual({
        form: css.slice(0, 16),
        ms: 'in budget',
      });
    }
  });
});
