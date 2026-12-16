import { MAX_DIAGRAM_TEXT, isInstallSource, findRemoteDiagramSources } from '../sources';

/**
 * The text check runs on every reply as it streams, so its time has to grow in proportion to the
 * text. Each input here is built to make a slower reading (a regex that backtracks, or a search
 * that starts again from each match) take seconds; each must be read well inside the budget.
 */
const BUDGET_MS = 100;
const HEAD = 'flowchart TD\n  A --> B\n  %% ';

/** `unit` repeated to exactly `length` characters. */
const fill = (unit: string, length: number) =>
  unit.repeat(Math.ceil(length / unit.length)).slice(0, length);

/** `unit(0) unit(1) ...` to at least 50,000 characters. */
function numbered(unit: (i: number) => string) {
  let text = '';
  for (let i = 0; text.length < 50_000; i += 1) {
    text += unit(i);
  }
  return text;
}

function timed(text: string) {
  const start = performance.now();
  const sources = findRemoteDiagramSources(text, isInstallSource);
  return { ms: performance.now() - start, sources };
}

beforeAll(() => {
  findRemoteDiagramSources(`${HEAD}url(x) image(x) @import x;`, isInstallSource);
});

describe('time the text check takes', () => {
  const near = (body: string) => body.slice(0, MAX_DIAGRAM_TEXT);

  it.each([
    ['114 characters of escapes', `${HEAD}${'\\abcdef'.repeat(12)}`],
    ['10,000 characters of mixed escapes', `${HEAD}${fill('\\61\\611\\abcdef\\6 ', 10_000)}`],
    [
      '50,000 characters of mixed escapes',
      near(`${HEAD}${fill('x\\61\\611\\abcdef\\6 ', 50_000)}`),
    ],
    ['an image function and 50,000 letters', near(`${HEAD}image-set(${fill('a', 50_000)}`)],
    ['an image function repeated', near(`${HEAD}${fill('image-set(', 50_000)}`)],
    ['an image function and a host repeated', near(`${HEAD}${fill('image(//h ', 50_000)}`)],
    ['url( repeated', near(`${HEAD}${fill('url(', 50_000)}`)],
    ['url(" repeated', near(`${HEAD}${fill('url("', 50_000)}`)],
    ['url( and 50,000 spaces', near(`${HEAD}url(${' '.repeat(50_000)}`)],
    ['@import repeated', near(`${HEAD}${fill('@import ', 50_000)}`)],
    ['@import and letters repeated', near(`${HEAD}${fill(`@import ${'a'.repeat(490)} `, 50_000)}`)],
    ['img: repeated in one shape', near(`flowchart TD\n  A@{${fill(' img: x', 49_000)} }`)],
    ['img: and a long value', near(`flowchart TD\n  A@{ img: ${fill('a', 49_000)} }`)],
    ['properties repeated', near(`sequenceDiagram\n${fill('properties x', 50_000)}`)],
    ['different addresses on the install', near(`${HEAD}${numbered((i) => `url(a${i})`)}`)],
    ['different remote addresses', near(`${HEAD}${numbered((i) => `url(//h${i})`)}`)],
    ['one remote address repeated', near(`${HEAD}${fill('url(//h) ', 50_000)}`)],
    ['different hosts in image functions', near(`${HEAD}${numbered((i) => `image(//h${i} `)}`)],
    [
      'url(# blocks after a vertical tab',
      near(`flowchart TD\n  A --> B\n\v  %% ${fill(`${'url(#'.repeat(408)})`, 50_000)}`),
    ],
  ])('reads %s within the budget', (_name, text) => {
    expect(text.length).toBeLessThanOrEqual(MAX_DIAGRAM_TEXT);
    const { ms } = timed(text);
    expect(ms).toBeLessThan(BUDGET_MS);
  });

  it('reads escaped url( names in blocks after a vertical tab well inside a tighter budget', () => {
    /* A reader that searched again from each url( takes over 400 ms on this in jsdom; a single
     * pass takes a few ms, so 40 ms (the median of three) is far from both. */
    const text = near(
      `flowchart TD\n  A --> B\n\v  %% ${fill(`${'\\75\\72\\6c(#'.repeat(186)})`, 50_000)}`,
    );
    const runs = [0, 1, 2].map(() => timed(text).ms).sort((a, b) => a - b);

    expect(runs[1]).toBeLessThan(40);
  });

  it('reports 100,000 characters as too large at once', () => {
    const { ms, sources } = timed(`${HEAD}${fill('\\abcdef', 100_000)}`);

    expect(sources).toEqual([{ kind: 'too-large', host: null }]);
    expect(ms).toBeLessThan(BUDGET_MS);
  });
});
