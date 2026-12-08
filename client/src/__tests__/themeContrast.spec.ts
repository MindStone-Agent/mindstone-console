/**
 * WCAG AA contrast for every named theme in each mode (console #154): Aviator (style.css with
 * theme-blue-green.css) and MindStone Classic (theme-mindstone-classic.css on top), light and dark.
 * High contrast has its own, stricter spec in packages/client.
 *
 * The tokens are read from the stylesheets themselves and layered in the order the browser applies
 * them, so a value changed in a stylesheet is what is checked. AA: 4.5:1 for text, 3:1 for focus
 * rings, control borders and icons (WCAG 1.4.3 and 1.4.11).
 */
import fs from 'fs';
import path from 'path';

const SRC = path.resolve(__dirname, '..');
const read = (file: string) => fs.readFileSync(path.join(SRC, file), 'utf8');

/** The declarations of every top-level block whose selector is exactly `selector`, in file order. */
function blocks(css: string, selector: string): Record<string, string> {
  const out: Record<string, string> = {};
  const stripped = css.replace(/\/\*[\s\S]*?\*\//g, '');
  const pattern = /([^{}]+)\{([^{}]*)\}/g;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(stripped))) {
    if (match[1].trim() !== selector) continue;
    for (const decl of match[2].split(';')) {
      const at = decl.indexOf(':');
      if (at < 0) continue;
      const name = decl.slice(0, at).trim();
      if (name.startsWith('--')) out[name] = decl.slice(at + 1).trim();
    }
  }
  return out;
}

const style = read('style.css');
const aviator = read('theme-blue-green.css');
const classic = read('theme-mindstone-classic.css');

type Theme = 'aviator' | 'classic';
type Mode = 'light' | 'dark';

/** The custom properties in effect on <html> for a theme and mode, as the cascade layers them. */
function tokens(theme: Theme, mode: Mode): Record<string, string> {
  const layers = [blocks(style, ':root'), blocks(style, 'html'), blocks(aviator, 'html')];
  if (mode === 'dark') layers.push(blocks(style, '.dark'), blocks(aviator, '.dark'));
  if (theme === 'classic') {
    // html[data-ms-theme='classic'] matches in dark too, and outranks `.dark`; the dark block follows.
    layers.push(blocks(classic, "html[data-ms-theme='classic']"));
    if (mode === 'dark') layers.push(blocks(classic, "html.dark[data-ms-theme='classic']"));
  }
  return Object.assign({}, ...layers);
}

type Rgb = [number, number, number];

function resolve(map: Record<string, string>, name: string, seen: string[] = []): Rgb {
  if (seen.includes(name)) throw new Error(`var() cycle: ${[...seen, name].join(' -> ')}`);
  const raw = map[name];
  if (raw === undefined) throw new Error(`${name} is not set`);
  const ref = raw.match(/^var\((--[a-z0-9-]+)\)$/);
  if (ref) return resolve(map, ref[1], [...seen, name]);
  const parts = raw.split(/\s+/).map(Number);
  if (parts.length !== 3 || parts.some((n) => Number.isNaN(n))) {
    throw new Error(`${name} is not an R G B triple: "${raw}"`);
  }
  return parts as Rgb;
}

function luminance([r, g, b]: Rgb): number {
  const lin = (c: number) => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
}

function contrast(a: Rgb, b: Rgb): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

const WHITE: Rgb = [255, 255, 255];

/**
 * Every surface text or a control can sit on. Each text color is checked on every one of them, and
 * each ring, control border and toggle too: not a chosen list, so a pair the components happen to
 * render can't be missed.
 */
const SURFACES = [
  '--surface-primary',
  '--surface-primary-alt',
  '--surface-secondary',
  '--surface-tertiary',
  '--surface-dialog',
  '--surface-chat',
  '--presentation',
  '--header-primary',
  '--surface-hover',
  '--surface-hover-alt',
  '--surface-active-alt',
  '--surface-active',
  '--surface-secondary-alt',
  '--surface-tertiary-alt',
  '--surface-primary-contrast',
  '--surface-composer-hover',
  '--header-hover',
  '--header-button-hover',
];
const TEXT_COLORS = [
  '--text-primary',
  '--text-secondary',
  '--text-secondary-alt',
  '--text-tertiary',
  '--text-muted',
  '--text-warning',
  '--text-destructive',
  '--accent-primary',
  '--link',
];
/** Rings, control borders and the on toggle (Classic sets one; Aviator's is surface-inverted). */
const NON_TEXT_COLORS = ['--ring-primary', '--border-heavy', '--switch-checked'];

/** Text (4.5:1) on every surface. Status colors are checked on their own fills and the page. */
const TEXT_PAIRS: [string, string][] = [
  ...TEXT_COLORS.flatMap((fg) => SURFACES.map((bg): [string, string] => [fg, bg])),
  ['--status-success', '--status-success-subtle'],
  ['--status-warning', '--status-warning-subtle'],
  ['--status-error', '--status-error-subtle'],
  ['--status-info', '--status-info-subtle'],
  ['--status-success', '--surface-primary'],
  ['--status-warning', '--surface-primary'],
  ['--status-error', '--surface-primary'],
];

/** Rings, control borders and marks (3:1), on every surface. */
const NON_TEXT_PAIRS: [string, string][] = NON_TEXT_COLORS.flatMap((fg) =>
  SURFACES.map((bg): [string, string] => [fg, bg]),
);

/** The submit fills, and the text on them: white, unless the theme sets --text-on-submit. */
const SUBMIT_FILLS: string[] = ['--surface-submit', '--surface-submit-hover'];

const CASES: [Theme, Mode][] = [
  ['aviator', 'light'],
  ['aviator', 'dark'],
  ['classic', 'light'],
  ['classic', 'dark'],
];

describe.each(CASES)('%s, %s mode', (theme, mode) => {
  const map = tokens(theme, mode);
  const fail = (pairs: [string, string][], min: number) =>
    pairs
      .filter(([fg]) => fg !== '--switch-checked' || map[fg] !== undefined)
      .map(([fg, bg]) => [fg, bg, contrast(resolve(map, fg), resolve(map, bg))] as const)
      .filter(([, , ratio]) => ratio < min)
      .map(([fg, bg, ratio]) => `${fg} on ${bg}: ${ratio.toFixed(2)}:1 (needs ${min}:1)`);

  it('text meets 4.5:1 on every surface it is set on', () => {
    expect(fail(TEXT_PAIRS, 4.5)).toEqual([]);
  });

  it('focus rings, control borders and accent marks meet 3:1', () => {
    expect(fail(NON_TEXT_PAIRS, 3)).toEqual([]);
  });

  it('the text on the submit fills meets 4.5:1', () => {
    const text = map['--text-on-submit'] === undefined ? WHITE : resolve(map, '--text-on-submit');
    const low = SUBMIT_FILLS.map((bg) => [bg, contrast(text, resolve(map, bg))] as const)
      .filter(([, ratio]) => ratio < 4.5)
      .map(([bg, ratio]) => `text on ${bg}: ${ratio.toFixed(2)}:1`);
    expect(low).toEqual([]);
  });
});

describe('High contrast', () => {
  it("dark sign-in fields take its own surface, not Aviator's navy", () => {
    expect(aviator.replace(/\s+/g, ' ')).toContain(
      'html.dark.high-contrast .webkit-dark-styles, html.dark.high-contrast .webkit-dark-styles:focus { -webkit-box-shadow: 0 0 0 50vh rgb(var(--surface-primary)) inset; }',
    );
  });
});

describe('MindStone Classic', () => {
  it("sets in dark every token it sets in light, so no light value outranks Aviator's dark one", () => {
    const light = Object.keys(blocks(classic, "html[data-ms-theme='classic']")).filter(
      (name) => !name.startsWith('--palette-'),
    );
    const dark = Object.keys(blocks(classic, "html.dark[data-ms-theme='classic']"));
    expect(light.filter((name) => !dark.includes(name))).toEqual([]);
  });

  it("the send button's ink arrow meets 3:1 on its gold, in both states", () => {
    const map = tokens('classic', 'light');
    const ink = resolve(map, '--palette-ink-900');
    expect(contrast(ink, resolve(map, '--palette-gold-500'))).toBeGreaterThanOrEqual(3);
    expect(contrast(ink, resolve(map, '--palette-gold-600'))).toBeGreaterThanOrEqual(3);
  });

  it("gives the submit fill its ink text, so the components' white text never lands on gold", () => {
    const rule =
      /html\[data-ms-theme='classic'\]:not\(\.high-contrast\)\s+\.bg-surface-submit\s*\{([^}]*)\}/.exec(
        classic.replace(/\/\*[\s\S]*?\*\//g, ''),
      );
    expect(rule?.[1].replace(/\s+/g, ' ').trim()).toBe('color: rgb(var(--text-on-submit));');
  });

  it.each(['light', 'dark'] as Mode[])(
    'an on toggle (%s) meets 3:1 against the page and its thumb, and the rule uses it',
    (mode) => {
      const map = tokens('classic', mode);
      expect(
        contrast(resolve(map, '--switch-checked'), resolve(map, '--surface-primary')),
      ).toBeGreaterThanOrEqual(3);
      expect(classic.replace(/\s+/g, ' ')).toContain(
        "html[data-ms-theme='classic']:not(.high-contrast) button[role='switch'][data-state='checked'] { background-color: rgb(var(--switch-checked)); }",
      );
    },
  );

  /** A color laid over a surface at an opacity, as Tailwind's bg-series-1/10 renders. */
  const over = (fg: Rgb, bg: Rgb, alpha: number): Rgb =>
    fg.map((v, i) => Math.round(v * alpha + bg[i] * (1 - alpha))) as Rgb;

  it.each(['light', 'dark'] as Mode[])(
    'its own series colors (%s) read as text on every surface and on their own 10, 20 and 25%% tints',
    (mode) => {
      const map = tokens('classic', mode);
      const own = Object.keys(blocks(classic, "html[data-ms-theme='classic']")).filter((name) =>
        name.startsWith('--series-'),
      );
      expect(own.sort()).toEqual(['--series-1', '--series-4']);
      const low: string[] = [];
      for (const series of own) {
        const fg = resolve(map, series);
        for (const surface of SURFACES) {
          const bg = resolve(map, surface);
          if (contrast(fg, bg) < 4.5) low.push(`${series} on ${surface}`);
          for (const alpha of [0.1, 0.2, 0.25]) {
            if (contrast(fg, over(fg, bg, alpha)) < 4.5)
              low.push(`${series} on its ${alpha} tint over ${surface}`);
          }
        }
      }
      expect(low).toEqual([]);
    },
  );

  it('an icon on a solid series fill meets 3:1: white in light, ink in dark (and the rule gives ink)', () => {
    const light = tokens('classic', 'light');
    const dark = tokens('classic', 'dark');
    for (const series of ['--series-1', '--series-4']) {
      expect(
        contrast(resolve(light, '--text-on-status'), resolve(light, series)),
      ).toBeGreaterThanOrEqual(3);
      expect(
        contrast(resolve(dark, '--palette-ink-900'), resolve(dark, series)),
      ).toBeGreaterThanOrEqual(3);
    }
    expect(classic.replace(/\s+/g, ' ')).toContain(
      "html.dark[data-ms-theme='classic']:not(.high-contrast) :is(.bg-series-1, .bg-series-4).text-text-on-status { color: rgb(var(--palette-ink-900)); }",
    );
  });

  it('uses the website palette exactly', () => {
    const map = tokens('classic', 'light');
    expect(resolve(map, '--palette-gold-500')).toEqual([242, 178, 62]);
    expect(resolve(map, '--palette-gold-900')).toEqual([122, 72, 16]);
    expect(resolve(map, '--palette-ink-800')).toEqual([24, 24, 24]);
    expect(resolve(map, '--palette-ink-900')).toEqual([3, 3, 3]);
    expect(resolve(map, '--palette-success')).toEqual([91, 166, 107]);
    expect(resolve(map, '--palette-error')).toEqual([194, 74, 63]);
  });
});
