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

/**
 * The chart series colors where the Console renders them (console #159). Every file that renders a
 * series color is listed here with the role each of its series classes plays and what it sits on.
 * The inventory test below fails on a series class anywhere in the client (tests, the theme plumbing
 * and the out-of-scope files listed below aside) that no entry covers, and
 * on the other ways it can be written that a pattern can see: `series-${…}`, `'series-' + …`, a bare
 * `'series-N'` string, and the raw `--series-N` variable. A class assembled any other way (`.join`,
 * `.concat`) gets past it. A new series class has to be classified, and unless it is decorative it
 * is then checked. Each entry names the series it expects,
 * so a pattern that stops matching fails instead of checking nothing.
 *
 * What a test can't see: WHERE a component renders. The `on` lists were read from each component's
 * render sites; a component placed somewhere new (a menu with another highlight surface) has to be
 * added to its entry by hand.
 *
 * Not checked: deliberate de-emphasis. While a legend row is hovered the meter's other segments drop
 * to 40% opacity, and while a timeline zoom is set or being dragged a 60% veil dims the bars outside
 * the window. Whether a dimmed part has to meet 3:1 is a judgment this test
 * doesn't make.
 */
const readFrom = (file: string) => fs.readFileSync(path.resolve(SRC, file), 'utf8');

type SeriesRole =
  /** Series text on a 10% tint of the same color: 4.5:1 against the tint over each surface it sits on. */
  | 'badge-text'
  /** The badge's own 10% tint, checked as part of 'badge-text'. */
  | 'badge-tint'
  /** An icon drawn in a series color: 3:1 on what it sits on. */
  | 'icon'
  /** A solid series fill that carries data (a bar, a meter segment): 3:1 on what it sits on. */
  | 'mark'
  /** A series edge that shows state or outlines a segment: 3:1 against what is beside it. */
  | 'edge'
  /** Carries nothing on its own; the reason is in `why`. */
  | 'decorative';

/**
 * A background a series use sits on or beside: a surface token, or a tint over another background.
 * A tint is of the use's own series unless `color` names another token (a status color, another
 * series).
 */
type SeriesBg = string | { tint: number; color?: string; over: SeriesBg };

type SeriesUse = {
  file: string;
  role: SeriesRole;
  /** What it sits on (badges, icons, marks) or beside (edges), hovered, selected and pressed included. */
  on?: SeriesBg[];
  /** Matches one series class (variant prefixes stripped), the series number in the first group set. */
  token: RegExp;
  expect: number[];
  why?: string;
};

const PACKAGES = '../../packages/client/src';
/** The composer in a temporary chat: series 6 at 10% over the chat background (ChatForm). */
const TEMPORARY_COMPOSER: SeriesBg = { tint: 0.1, color: '--series-6', over: '--presentation' };
/** A pressed option (OptionToggle): its fill inside, hovered or not, and the row or card around it. */
const TOGGLE_EDGE_BESIDE: SeriesBg[] = [
  '--surface-active',
  '--surface-active-alt',
  '--surface-primary',
  '--surface-primary-alt',
  '--surface-secondary',
  '--surface-dialog',
];
/**
 * The favorite star on a tool card (ToolCard.tsx), drawn in `text-favorite`: a gold that means
 * "favorite", kept apart from series 4 so the chart scale can take the shade color-blind separation
 * needs (#159 review). What it sits on: the dialog, the card at rest and hovered, and a selected card.
 */
const FAVORITE_ON: SeriesBg[] = [
  '--surface-dialog',
  '--surface-tertiary',
  '--surface-hover',
  { tint: 0.1, color: '--status-success', over: '--surface-dialog' },
];
const SERIES_USES: SeriesUse[] = [
  // Badges: the action and principal-type labels. The principal badge keeps the popover surface
  // under its tint on a hovered row (PeoplePickerSearchItem.spec checks the backing).
  {
    file: 'components/SidePanel/Agents/ActionsTable/Columns.tsx',
    role: 'badge-text',
    on: ['--surface-dialog', '--surface-secondary'],
    token: /^text-series-(\d)$/,
    expect: [1, 4, 6, 7],
  },
  {
    file: 'components/SidePanel/Agents/ActionsTable/Columns.tsx',
    role: 'badge-tint',
    token: /^bg-series-(\d)\/10$/,
    expect: [1, 4, 6, 7],
  },
  {
    file: 'components/Sharing/PeoplePicker/PeoplePickerSearchItem.tsx',
    role: 'badge-text',
    on: ['--surface-secondary'],
    token: /^text-series-(\d)$/,
    expect: [1, 6, 7],
  },
  {
    file: 'components/Sharing/PeoplePicker/PeoplePickerSearchItem.tsx',
    role: 'badge-tint',
    token: /^bg-series-(\d)\/10$/,
    expect: [1, 6, 7],
  },
  // Icons: prompt categories. (The favorite star has its own token since the #159 review: checked below.)
  {
    file: 'components/Prompts/utils/CategoryIcon.tsx',
    role: 'icon',
    on: [
      '--surface-primary',
      '--surface-primary-alt',
      '--surface-secondary',
      '--surface-tertiary',
      '--surface-dialog',
      '--surface-hover',
      // The / command popover (PromptsCommand, MentionItem).
      '--surface-tertiary-alt',
      '--surface-active',
    ],
    token: /^text-series-(\d)$/,
    expect: [1, 2, 4, 5, 6, 7],
  },
  // Marks: trace bars and fills, meter segments.
  {
    file: 'components/Chat/Trace/kinds.ts',
    role: 'mark',
    on: ['--presentation', '--surface-primary-alt', '--surface-hover', '--surface-active-alt'],
    token: /^(?:bg|fill)-series-(\d)$/,
    expect: [1, 2, 3, 4, 6],
  },
  {
    file: `${PACKAGES}/components/SegmentedMeter.tsx`,
    role: 'mark',
    on: ['--surface-tertiary', '--surface-secondary'],
    token: /^bg-series-(\d)$/,
    expect: [1, 2, 3, 4, 5, 6, 7, 8],
  },
  // Edges: a pressed option, a checked tool badge, and a meter segment drawn outlined (no caller
  // draws one yet; checked so the first one meets 3:1).
  {
    file: 'components/SidePanel/Agents/MCPToolItem.tsx',
    role: 'edge',
    on: TOGGLE_EDGE_BESIDE,
    token: /^border-series-(\d)$/,
    expect: [1, 3, 4, 6],
  },
  {
    file: 'components/SidePanel/Agents/Tools/ItemDialog/sections/McpSection.tsx',
    role: 'edge',
    on: TOGGLE_EDGE_BESIDE,
    token: /^border-series-(\d)$/,
    expect: [1, 3, 4, 6],
  },
  {
    file: 'components/Chat/Input/accents.ts',
    role: 'edge',
    // On the composer; its hover tint replaces the control's hover surface (tailwind-merge). In a
    // temporary chat the composer is itself a series-6 tint.
    on: [
      { tint: 0.1, over: '--surface-chat' },
      { tint: 0.2, over: '--surface-chat' },
      '--surface-chat',
      { tint: 0.1, over: TEMPORARY_COMPOSER },
      { tint: 0.2, over: TEMPORARY_COMPOSER },
      TEMPORARY_COMPOSER,
    ],
    token: /^border-series-(\d)$/,
    expect: [1, 3, 4, 6, 7],
  },
  {
    file: `${PACKAGES}/components/SegmentedMeter.tsx`,
    role: 'edge',
    on: ['--surface-tertiary', '--surface-secondary'],
    token: /^ring-series-(\d)$/,
    expect: [1, 2, 3, 4, 5, 6, 7, 8],
  },
  // Decorative.
  {
    file: 'components/Chat/Input/accents.ts',
    role: 'decorative',
    token: /^bg-series-(\d)\/(?:10|20)$/,
    expect: [1, 3, 4, 6, 7],
    why: "a checked tool badge's tint; the checked state is its edge (checked as an edge) and aria-checked",
  },
  {
    file: `${PACKAGES}/components/SegmentedMeter.tsx`,
    role: 'decorative',
    token: /^bg-series-(\d)\/25$/,
    expect: [1, 2, 3, 4, 5, 6, 7, 8],
    why: "an outlined segment's fill; its ring carries the series (checked as an edge)",
  },
  {
    file: 'components/Chat/Trace/kinds.ts',
    role: 'decorative',
    token: /^bg-series-(\d)\/30$/,
    expect: [1, 2, 3, 4, 6],
    why: 'the time-to-first-token lead-in of a bar; the bar itself is the mark, and the inspector gives the time as text',
  },
  {
    file: 'components/Chat/Input/Files/SourceIcon.tsx',
    role: 'decorative',
    token: /^bg-series-(\d)$/,
    expect: [1, 4],
    why: "a file-source disc on the file tile's own color or a photo; its glyph carries the source, and semanticTokens.spec and Classic's ink rule check the glyph on series 1 and 4",
  },
  {
    file: 'components/Chat/Input/ChatForm.tsx',
    role: 'decorative',
    token: /^(?:bg-series-(\d)\/10|border-series-(\d)\/50|border-series-(\d))$/,
    expect: [6],
    why: 'the temporary-chat tint and edge on the composer, a quiet hint; the Temporary indicator (icon and label) and its pressed toggle show the mode',
  },
];

/** Files that name series colors only to define or forward them (the theme plumbing), not to render one. */
const SERIES_PLUMBING = new Set([
  'style.css',
  'theme-mindstone-classic.css',
  'theme-blue-green.css',
  `${PACKAGES}/theme/types/index.ts`,
  `${PACKAGES}/theme/utils/createTailwindColors.js`,
  `${PACKAGES}/theme/registry.ts`,
  // Forwards a theme's own series 4 to the favorite star when it names no favorite (#159 review).
  `${PACKAGES}/theme/utils/applyTheme.ts`,
  `${PACKAGES}/theme/themes/default.ts`,
  `${PACKAGES}/theme/themes/dark.ts`,
  `${PACKAGES}/theme/themes/highContrast.ts`,
]);

/** Every series class in a file, variant prefixes (`hover:`, `high-contrast:`) stripped. */
const seriesTokens = (text: string): string[] =>
  [...text.matchAll(/(?:[\w-]+:)*((?:[a-z]+-)+series-\d(?:\/(?:\d+|\[[^\]\s]+\]))?)/g)].map(
    (m) => m[1],
  );

/**
 * A series color written in a way the class patterns can't see (the forms named above). It matches
 * comments too: a comment naming a template like `bg-series-${n}` or a raw `--series-N` fails the
 * inventory, so such comments say "a class name built at runtime" or "series N" instead. Stripping
 * comments first would also hide code behind a `/*` inside a string, which is why it isn't done.
 */
const SERIES_ELSEWHERE = /series-(?:\$\{|['"`]\s*\+)|['"`]series-\d|--series-\d/g;

/** Renders series colors outside this ticket, and why. */
const SERIES_OUT_OF_SCOPE = new Map([
  ['utils/mermaid.ts', 'diagrams take series colors only from the high-contrast palette'],
]);

const seriesOf = (use: SeriesUse): number[] => {
  const found = new Set<number>();
  for (const t of seriesTokens(readFrom(use.file))) {
    const m = t.match(use.token);
    const n = m?.slice(1).find((g) => g !== undefined);
    if (n !== undefined) found.add(Number(n));
  }
  return [...found].sort();
};
/** Every pair a role draws: each series a use renders, on each background it lists. */
const pairsOf = (role: SeriesRole) =>
  SERIES_USES.filter((u) => u.role === role).flatMap((use) =>
    seriesOf(use).flatMap((n) => (use.on ?? []).map((bg) => ({ n, bg, file: use.file }))),
  );
const bgName = (bg: SeriesBg): string =>
  typeof bg === 'string'
    ? bg
    : `${Math.round(bg.tint * 100)}%${bg.color ? ` ${bg.color}` : ''} tint on ${bgName(bg.over)}`;

/** `fg` at `alpha` over `bg`, as the browser composites a Tailwind `/10` tint. */
const over = (fg: Rgb, alpha: number, bg: Rgb): Rgb =>
  fg.map((c, i) => Math.round(c * alpha + bg[i] * (1 - alpha))) as Rgb;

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

  const series = (n: number) => resolve(map, `--series-${n}`);
  const bgOf = (n: number, bg: SeriesBg): Rgb =>
    typeof bg === 'string'
      ? resolve(map, bg)
      : over(bg.color ? resolve(map, bg.color) : series(n), bg.tint, bgOf(n, bg.over));
  const below = (
    pairs: ReturnType<typeof pairsOf>,
    ratioOf: (n: number, bg: SeriesBg) => number,
    min: number,
    what: string,
  ) => [
    ...new Set(
      pairs
        .map(({ n, bg }) => [n, bg, ratioOf(n, bg)] as const)
        .filter(([, , ratio]) => ratio < min)
        .map(([n, bg, ratio]) => `series-${n} ${what} on ${bgName(bg)}: ${ratio.toFixed(2)}:1`),
    ),
  ];

  it('series badges meet 4.5:1: the text on its own 10% tint, over each surface they sit on', () => {
    const low = below(
      pairsOf('badge-text'),
      (n, bg) => contrast(series(n), over(series(n), 0.1, bgOf(n, bg))),
      4.5,
      'badge',
    );
    expect(low).toEqual([]);
  });

  it('series icons and marks meet 3:1 on what they sit on', () => {
    const low = below(
      [...pairsOf('icon'), ...pairsOf('mark')],
      (n, bg) => contrast(series(n), bgOf(n, bg)),
      3,
      'mark',
    );
    expect(low).toEqual([]);
  });

  it('series edges meet 3:1 against what is beside them', () => {
    const low = below(pairsOf('edge'), (n, bg) => contrast(series(n), bgOf(n, bg)), 3, 'edge');
    expect(low).toEqual([]);
  });

  it('the favorite star (its own gold, not series 4) meets 3:1 on every card surface it is drawn on', () => {
    const star = resolve(map, '--favorite');
    const low = FAVORITE_ON.map((bg) => [bg, contrast(star, bgOf(4, bg))] as const)
      .filter(([, ratio]) => ratio < 3)
      .map(([bg, ratio]) => `favorite on ${bgName(bg)}: ${ratio.toFixed(2)}:1`);
    expect(low).toEqual([]);
  });

  it('the text on the submit fills meets 4.5:1', () => {
    const text = map['--text-on-submit'] === undefined ? WHITE : resolve(map, '--text-on-submit');
    const low = SUBMIT_FILLS.map((bg) => [bg, contrast(text, resolve(map, bg))] as const)
      .filter(([, ratio]) => ratio < 4.5)
      .map(([bg, ratio]) => `text on ${bg}: ${ratio.toFixed(2)}:1`);
    expect(low).toEqual([]);
  });
});

/**
 * #159: a series color changed for contrast keeps its hue, so the chart palette still reads as the
 * same set of colors. These are the values before #159, from style.css.
 */
const SERIES_BEFORE_159: Record<Mode, Rgb[]> = {
  light: [
    [5, 110, 189],
    [233, 86, 13],
    [0, 148, 142],
    [182, 123, 5],
    [216, 90, 142],
    [126, 35, 205],
    [1, 131, 1],
    [63, 81, 181],
  ],
  dark: [
    [9, 140, 238],
    [217, 87, 35],
    [6, 158, 152],
    [200, 133, 12],
    [213, 82, 130],
    [171, 104, 254],
    [80, 167, 49],
    [120, 130, 190],
  ],
};

function hue([r, g, b]: Rgb): number {
  const [rn, gn, bn] = [r / 255, g / 255, b / 255];
  const max = Math.max(rn, gn, bn);
  const d = max - Math.min(rn, gn, bn);
  if (d === 0) return 0;
  let h: number;
  if (max === rn) {
    h = ((gn - bn) / d) % 6;
  } else if (max === gn) {
    h = (bn - rn) / d + 2;
  } else {
    h = (rn - gn) / d + 4;
  }
  return (h * 60 + 360) % 360;
}

/** Every source file under a directory, tests left out. */
const sourceFiles = (dir: string): string[] =>
  fs.readdirSync(path.resolve(SRC, dir), { withFileTypes: true }).flatMap((entry) => {
    const rel = path.posix.join(dir, entry.name);
    if (entry.isDirectory()) return entry.name === '__tests__' ? [] : sourceFiles(rel);
    return /\.(tsx?|[mc]?jsx?|css)$/.test(entry.name) && !/\.(spec|test)\./.test(entry.name)
      ? [rel]
      : [];
  });

describe('Where the series colors are rendered (console #159)', () => {
  it.each(SERIES_USES.map((u) => [u.file, u.role, u] as const))(
    '%s (%s) uses exactly the series it lists',
    (_file, _role, use) => {
      expect(seriesOf(use)).toEqual(use.expect);
    },
  );

  it('every decorative use says why', () => {
    expect(SERIES_USES.filter((u) => u.role === 'decorative' && !u.why?.trim())).toEqual([]);
  });

  it('every series class in the client is classified', () => {
    const unclassified = ['.', PACKAGES].flatMap((root) =>
      sourceFiles(root)
        .map((file) => (root === '.' ? file.replace(/^\.\//, '') : file))
        .filter((file) => !SERIES_PLUMBING.has(file) && !SERIES_OUT_OF_SCOPE.has(file))
        .flatMap((file) => {
          const text = readFrom(file);
          const uses = SERIES_USES.filter((u) => u.file === file);
          return [
            ...seriesTokens(text)
              .filter((t) => !uses.some((u) => u.token.test(t)))
              .map((t) => `${file}: ${t}`),
            ...[...text.matchAll(SERIES_ELSEWHERE)].map((m) => `${file}: "${m[0]}" (not a class)`),
          ];
        }),
    );
    expect([...new Set(unclassified)]).toEqual([]);
  });

  it('the inventory catches each form it names', () => {
    const sample = [
      "cn('hover:bg-series-2/20', 'data-[active-item]:text-series-3')",
      "'bg-series-5/[.15]'",
      '`bg-series-${n}`',
      "'text-series-' + n",
      "style={{ color: 'rgb(var(--series-2))' }}",
      "'bg-[rgb(var(--series-5))]'",
      "const accent = 'series-3';",
    ].join('\n');
    expect(seriesTokens(sample)).toEqual(['bg-series-2/20', 'text-series-3', 'bg-series-5/[.15]']);
    expect([...sample.matchAll(SERIES_ELSEWHERE)].map((m) => m[0])).toEqual([
      'series-${',
      "series-' +",
      '--series-2',
      '--series-5',
      "'series-3",
    ]);
    // An arbitrary opacity is never read as a solid mark.
    expect(SERIES_USES.some((u) => u.token.test('bg-series-5/[.15]'))).toBe(false);
  });
});

describe.each(['light', 'dark'] as Mode[])('Aviator series colors, %s mode', (mode) => {
  it('keep the hue they had before #159 (within 1 degree)', () => {
    const map = tokens('aviator', mode);
    const drift = SERIES_BEFORE_159[mode]
      .map(
        (before, i) =>
          [i + 1, Math.abs(hue(resolve(map, `--series-${i + 1}`)) - hue(before))] as const,
      )
      .filter(([, degrees]) => Math.min(degrees, 360 - degrees) > 1)
      .map(([n, degrees]) => `series-${n} hue moved ${degrees.toFixed(1)} degrees`);
    expect(drift).toEqual([]);
  });
});

describe.each([
  ['light', 'default.ts'],
  ['dark', 'dark.ts'],
] as [Mode, string][])('the theme objects, %s mode', (mode, file) => {
  it('carry the same series colors as style.css, which custom themes fall back to', () => {
    const source = readFrom(`../../packages/client/src/theme/themes/${file}`);
    const inObject = [1, 2, 3, 4, 5, 6, 7, 8].map(
      (n) => source.match(new RegExp(`'rgb-series-${n}': '([0-9 ]+)'`))?.[1],
    );
    const map = tokens('aviator', mode);
    const inCss = [1, 2, 3, 4, 5, 6, 7, 8].map((n) => resolve(map, `--series-${n}`).join(' '));
    expect(inObject).toEqual(inCss);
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

  it.each(['light', 'dark'] as Mode[])(
    'keeps its own series 4 gray for the favorite star in %s mode, as before #159 gave the star its own token',
    (mode) => {
      const map = tokens('classic', mode);
      expect(resolve(map, '--favorite')).toEqual(resolve(map, '--series-4'));
      expect(resolve(map, '--favorite')).not.toEqual(
        resolve(tokens('aviator', mode), '--favorite'),
      );
    },
  );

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

/**
 * Color-blind separation (#159 review). A pair of series that one component draws together has to stay
 * as far apart under each simulated color-vision deficiency as it was before #159 changed the colors,
 * or at least CVD_FLOOR apart: the colors were moved for contrast, and that may not cost a color-blind
 * reader a distinction they had. Simulation: Machado, Oliveira and Fernandes (2009) at severity 1,
 * applied in linear sRGB; distance: CIEDE2000 in CIELAB (D65). The meter draws all eight series, so
 * every pair counts.
 */
const CVD_FLOOR = 6;
const MACHADO: Record<'protanopia' | 'deuteranopia' | 'tritanopia', number[][]> = {
  protanopia: [
    [0.152286, 1.052583, -0.204868],
    [0.114503, 0.786281, 0.099216],
    [-0.003882, -0.048116, 1.051998],
  ],
  deuteranopia: [
    [0.367322, 0.860646, -0.227968],
    [0.280085, 0.672501, 0.047413],
    [-0.01182, 0.04294, 0.968881],
  ],
  tritanopia: [
    [1.255528, -0.076749, -0.178779],
    [-0.078411, 0.930809, 0.147602],
    [0.004733, 0.691367, 0.3039],
  ],
};
type Deficiency = keyof typeof MACHADO;

const toLinear = (c: number) => {
  const s = c / 255;
  return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
};

/** The color as a person with the deficiency sees it, in linear sRGB (clamped). */
function simulate(rgb: Rgb, kind: Deficiency): [number, number, number] {
  const l = rgb.map(toLinear);
  return MACHADO[kind].map((row) =>
    Math.min(1, Math.max(0, row[0] * l[0] + row[1] * l[1] + row[2] * l[2])),
  ) as [number, number, number];
}

/** CIELAB (D65) from linear sRGB. */
function labOf([r, g, b]: [number, number, number]): [number, number, number] {
  const x = (0.4124 * r + 0.3576 * g + 0.1805 * b) / 0.95047;
  const y = 0.2126 * r + 0.7152 * g + 0.0722 * b;
  const z = (0.0193 * r + 0.1192 * g + 0.9505 * b) / 1.08883;
  const f = (t: number) => (t > 216 / 24389 ? Math.cbrt(t) : ((24389 / 27) * t + 16) / 116);
  return [116 * f(y) - 16, 500 * (f(x) - f(y)), 200 * (f(y) - f(z))];
}

const rad = (d: number) => (d * Math.PI) / 180;
const deg = (r: number) => (r * 180) / Math.PI;

/** CIEDE2000 between two CIELAB colors. */
function deltaE2000([L1, a1, b1]: number[], [L2, a2, b2]: number[]): number {
  const C1 = Math.hypot(a1, b1);
  const C2 = Math.hypot(a2, b2);
  const Cb = (C1 + C2) / 2;
  const G = 0.5 * (1 - Math.sqrt(Cb ** 7 / (Cb ** 7 + 25 ** 7)));
  const a1p = (1 + G) * a1;
  const a2p = (1 + G) * a2;
  const C1p = Math.hypot(a1p, b1);
  const C2p = Math.hypot(a2p, b2);
  const h1p = (deg(Math.atan2(b1, a1p)) + 360) % 360;
  const h2p = (deg(Math.atan2(b2, a2p)) + 360) % 360;
  const dLp = L2 - L1;
  const dCp = C2p - C1p;
  let dhp = 0;
  if (C1p * C2p !== 0) {
    dhp = h2p - h1p;
    if (dhp > 180) dhp -= 360;
    else if (dhp < -180) dhp += 360;
  }
  const dHp = 2 * Math.sqrt(C1p * C2p) * Math.sin(rad(dhp / 2));
  const Lbp = (L1 + L2) / 2;
  const Cbp = (C1p + C2p) / 2;
  let hbp = h1p + h2p;
  if (C1p * C2p !== 0) {
    if (Math.abs(h1p - h2p) <= 180) hbp = (h1p + h2p) / 2;
    else hbp = h1p + h2p < 360 ? (h1p + h2p + 360) / 2 : (h1p + h2p - 360) / 2;
  }
  const T =
    1 -
    0.17 * Math.cos(rad(hbp - 30)) +
    0.24 * Math.cos(rad(2 * hbp)) +
    0.32 * Math.cos(rad(3 * hbp + 6)) -
    0.2 * Math.cos(rad(4 * hbp - 63));
  const dTheta = 30 * Math.exp(-(((hbp - 275) / 25) ** 2));
  const RC = 2 * Math.sqrt(Cbp ** 7 / (Cbp ** 7 + 25 ** 7));
  const SL = 1 + (0.015 * (Lbp - 50) ** 2) / Math.sqrt(20 + (Lbp - 50) ** 2);
  const SC = 1 + 0.045 * Cbp;
  const SH = 1 + 0.015 * Cbp * T;
  const RT = -Math.sin(rad(2 * dTheta)) * RC;
  return Math.sqrt(
    (dLp / SL) ** 2 + (dCp / SC) ** 2 + (dHp / SH) ** 2 + RT * (dCp / SC) * (dHp / SH),
  );
}

/** How far apart two colors look to a person with the deficiency. */
const cvdDistance = (a: Rgb, b: Rgb, kind: Deficiency) =>
  deltaE2000(labOf(simulate(a, kind)), labOf(simulate(b, kind)));

/** Every pair of series some component draws together (from SERIES_USES). */
const DRAWN_TOGETHER: [number, number][] = [
  ...new Set(
    SERIES_USES.flatMap((use) => {
      const ns = [...new Set(use.expect)].sort();
      return ns.flatMap((a, i) => ns.slice(i + 1).map((b) => `${a}-${b}`));
    }),
  ),
].map((key) => key.split('-').map(Number) as [number, number]);

/** The series a theme's own stylesheet sets (Classic's 1 and 4): the same before and after #159. */
const CLASSIC_SETS = new Set(
  Object.keys({
    ...blocks(classic, "html[data-ms-theme='classic']"),
    ...blocks(classic, "html.dark[data-ms-theme='classic']"),
  })
    .filter((name) => /^--series-\d$/.test(name))
    .map((name) => Number(name.slice(-1))),
);

describe('Color-blind separation of the series drawn together (#159)', () => {
  it("Classic's own series are read from its stylesheet", () => {
    expect([...CLASSIC_SETS].sort()).toEqual([1, 4]);
  });

  it('the meter draws all eight series, so every pair counts', () => {
    expect(DRAWN_TOGETHER).toHaveLength(28);
  });

  it.each(CASES)(
    '%s, %s: every pair is as far apart as before #159, or CVD_FLOOR',
    (theme, mode) => {
      const map = tokens(theme, mode);
      const now = [1, 2, 3, 4, 5, 6, 7, 8].map((n) => resolve(map, `--series-${n}`));
      // A theme that sets its own series color (Classic's 1 and 4) had it before #159 too.
      const before = SERIES_BEFORE_159[mode].map((rgb, i) =>
        theme === 'classic' && CLASSIC_SETS.has(i + 1) ? now[i] : rgb,
      );
      const short = DRAWN_TOGETHER.flatMap(([a, b]) =>
        (Object.keys(MACHADO) as Deficiency[]).flatMap((kind) => {
          const was = cvdDistance(before[a - 1], before[b - 1], kind);
          const is = cvdDistance(now[a - 1], now[b - 1], kind);
          const need = Math.min(was, CVD_FLOOR);
          return is < need
            ? [
                `series ${a} and ${b} under ${kind}: ΔE ${is.toFixed(1)} (was ${was.toFixed(1)}, needs ${need.toFixed(1)})`,
              ]
            : [];
        }),
      );
      expect(short).toEqual([]);
    },
  );
});
