import DOMPurify from 'dompurify';
import {
  MERMAID_LOCKS,
  isInstallSource,
  MERMAID_SECURE_KEYS,
  MERMAID_LABEL_SANITIZER,
  findRemoteDiagramSources,
  RemoteDiagramSourcesError,
  MAX_DIAGRAM_TEXT,
  setDiagramSourceCheckForTests,
  isDiagramSourceCheckEnabled,
} from '../sources';

/** The test page is http://localhost:3080, so that origin is the install. */
const check = (content: string) => findRemoteDiagramSources(content, isInstallSource);
const hosts = (content: string) => check(content).map((source) => source.host);
const kinds = (content: string) => check(content).map((source) => source.kind);

describe('image shapes', () => {
  it('finds a remote img in node metadata', () => {
    const content = 'flowchart TD\n  A@{ img: "https://remote.example/a.png", label: "x" }';
    expect(check(content)).toEqual([{ kind: 'image-shape', host: 'remote.example' }]);
  });

  it.each([
    ['unquoted', 'A@{ img: https://remote.example/a.png, label: x }'],
    ['single-quoted', "A@{ img: 'https://remote.example/a.png' }"],
    ['a quoted key', 'A@{ "img": "https://remote.example/a.png" }'],
    ['protocol-relative', 'A@{ img: "//remote.example/a.png" }'],
    ['after a } inside a quoted label', 'A@{ label: "a}b", img: "https://remote.example/a.png" }'],
  ])('finds it %s', (_label, shape) => {
    expect(hosts(`flowchart TD\n  ${shape}`)).toEqual(['remote.example']);
  });

  it.each([
    ['a data: image', 'A@{ img: "data:image/gif;base64,R0lGODlhAQABAAAAACw=" }'],
    ['a path the install serves', 'A@{ img: "/images/u/a.png" }'],
    ['an absolute address on the install', 'A@{ img: "http://localhost:3080/images/a.png" }'],
    ['"img" only inside a label', 'A@{ label: "img of the cat", shape: rect }'],
    ['no img at all', 'A@{ shape: circle, label: "x" }'],
  ])('keeps %s', (_label, shape) => {
    expect(check(`flowchart TD\n  ${shape}`)).toEqual([]);
  });

  it.each([
    [
      'a backslash escape that could spell the key',
      'A@{ "i\\x6dg": "https://remote.example/a.png", img: x }',
    ],
    ['an alias', 'A@{ label: &u "https://remote.example/a.png", img: *u }'],
    ['a block scalar', 'A@{\n  img: >\n    https://remote.example/a.png\n}'],
    ['written over several lines', 'A@{\n  label: x\n  img: https://remote.example/a.png\n}'],
    [
      'a value on the next line',
      'A@{\n    img:\n      "https://remote.example/n.png"\n    label: x\n  }',
    ],
    [
      'an explicit ? img key',
      'A@{\n    ? img\n    : https://remote.example/e.png\n    label: x\n  }',
    ],
    ['a value behind a comment', 'A@{\n    img: #c\n      https://remote.example/c.png\n  }'],
    ['a comment where the value should be', 'A@{ img: #c }'],
    ['an empty value', 'A@{ img: , label: x }'],
    ['a block with no end', 'A@{ img: "https://remote.example/a.png", label: x'],
  ])('refuses to read %s, and counts it as remote', (_label, shape) => {
    expect(check(`flowchart TD\n  ${shape}`)).toEqual([{ kind: 'unreadable', host: null }]);
  });

  it('reports each remote shape among local ones', () => {
    const content = [
      'flowchart TD',
      '  A@{ img: "/images/a.png" }',
      '  B@{ img: "https://one.example/b.png" }',
      '  C@{ img: "https://two.example/c.png" }',
    ].join('\n');
    expect(hosts(content)).toEqual(['one.example', 'two.example']);
  });
});

describe('sequence actor icons', () => {
  const diagram = (statement: string) =>
    `sequenceDiagram\n  participant A\n  ${statement}\n  A->>A: hi`;

  it('finds a remote icon in an actor properties statement', () => {
    expect(
      check(diagram('properties A: {"class": "x", "icon": "https://remote.example/i.png"}')),
    ).toEqual([{ kind: 'actor-icon', host: 'remote.example' }]);
  });

  it.each([
    ['a JSON-escaped key', 'properties A: {"\\u0069con": "https://remote.example/i.png"}'],
    ['the keyword in another case', 'Properties A: {"icon": "https://remote.example/i.png"}'],
  ])('finds it with %s', (_label, statement) => {
    expect(hosts(diagram(statement))).toEqual(['remote.example']);
  });

  it('finds it after a semicolon on the same line', () => {
    const content =
      'sequenceDiagram\n  participant A; properties A: {"icon": "https://remote.example/i.png"}';
    expect(hosts(content)).toEqual(['remote.example']);
  });

  it.each([
    ['an embedded icon', 'properties A: {"icon": "@local-icon"}'],
    ['no icon', 'properties A: {"class": "x"}'],
  ])('keeps %s', (_label, statement) => {
    expect(check(diagram(statement))).toEqual([]);
  });

  it.each([
    ['markup', 'properties A: {"ic<b></b>on": "https://remote.example/i.png"}'],
    ['an entity', 'properties A: {&#34;icon&#34;: "https://remote.example/i.png"}'],
  ])(
    'refuses to read text with %s, which mermaid would sanitize before parsing',
    (_l, statement) => {
      expect(check(diagram(statement))).toEqual([{ kind: 'unreadable', host: null }]);
    },
  );

  it.each([
    ['ended by ;', 'properties A: {"icon": "https://remote.example/semi.png"};'],
    ['ended by #', 'properties A: {"icon": "https://remote.example/hash.png"} #c'],
    [
      'followed by a statement after ;',
      'properties A: {"icon": "https://remote.example/s.png"}; A->>A: hi',
    ],
  ])('reads a statement %s where mermaid ends it', (_label, statement) => {
    expect(hosts(diagram(statement))).toEqual(['remote.example']);
  });

  it.each([
    ['not JSON', 'properties A: {icon: nope'],
    ['cut short by a # inside it', 'properties A: {"icon": "https://remote.example/a#b.png"}'],
    ['an icon that is not text', 'properties A: {"icon": ["https://remote.example/a.png"]}'],
    [
      'a data: icon, whose ; ends the statement for mermaid too',
      'properties A: {"icon": "data:image/png;base64,AA=="}',
    ],
  ])('refuses text that is %s', (_label, statement) => {
    expect(check(diagram(statement))).toEqual([{ kind: 'unreadable', host: null }]);
  });
});

describe('CSS resources', () => {
  const state = (classDef: string) => `stateDiagram-v2\n  A --> B\n  ${classDef}\n  class A c`;

  it.each([
    ['url()', 'classDef c fill:url(https://remote.example/f.svg#g)'],
    [
      'a quoted protocol-relative url()',
      'classDef c background-image:url("//remote.example/b.png")',
    ],
    ['an escaped url()', 'classDef c fill:\\75 rl(//remote.example/f.svg#g)'],
    ['a fully escaped url()', 'classDef c fill:\\000075\\000072\\00006c(//remote.example/f.svg#g)'],
    ['an escaped address inside url()', 'classDef c fill:url(\\2f\\2fremote.example/f.svg#g)'],
    ['src()', 'classDef c background-image:src("//remote.example/b.png")'],
  ])('finds %s', (_label, classDef) => {
    expect(check(state(classDef))).toEqual([{ kind: 'css', host: 'remote.example' }]);
  });

  it.each([
    ['image-set()', 'classDef c background-image:image-set("//remote.example/b.png" 1x)'],
    [
      '-webkit-image-set()',
      'classDef c background-image:-webkit-image-set("//remote.example/b.png" 1x)',
    ],
    ['image()', 'classDef c background-image:image("//remote.example/b.png")'],
    ['cross-fade()', 'classDef c background-image:cross-fade(url(#a), url(#b))'],
  ])('refuses %s, which loads strings as addresses', (_label, classDef) => {
    expect(kinds(state(classDef))).toContain('css');
  });

  it.each([
    ['@import', '%%{init: {"themeCSS": "@import url(https://remote.example/t.css);"}}%%'],
    ['@import with a string', '%%{init: {"themeCSS": "@import \\"//remote.example/t.css\\";"}}%%'],
    ['@font-face', '%%{init: {"themeCSS": "@font-face { font-family: x; }"}}%%'],
  ])('refuses %s', (_label, directive) => {
    expect(kinds(`${directive}\nflowchart TD\n  A-->B`)).toContain('css');
  });

  it('refuses an @import spelled with a CSS escape', () => {
    expect(
      kinds('stateDiagram-v2\n  A --> B\n  %% @\\69mport "//remote.example/t.css";'),
    ).toContain('css');
  });

  it.each([
    ['a same-document url(#id)', 'classDef c fill:url(#grad)'],
    ['a data: url()', 'classDef c fill:url(data:image/png;base64,AA==)'],
    ['a path the install serves', 'classDef c fill:url(/images/p.svg#g)'],
    ['colors written as functions', 'classDef c fill:rgb(1,2,3),stroke:hsl(10 50% 50%)'],
  ])('keeps %s', (_label, classDef) => {
    expect(check(state(classDef))).toEqual([]);
  });

  it('keeps a diagram whose click link and labels name other hosts', () => {
    const content = [
      'flowchart TD',
      '  A["Docs at https://docs.example.com"] --> B',
      '  click A href "https://docs.example.com" _blank',
    ].join('\n');
    expect(check(content)).toEqual([]);
  });
});

describe('CSS strings and escapes', () => {
  const state = (classDef: string) => `stateDiagram-v2\n  A --> B\n  ${classDef}\n  class A c`;

  it.each([
    [
      'a ) inside single quotes',
      "classDef c background-image:url('https://remote.example/q)x.png')",
    ],
    [
      'a ) inside double quotes',
      'classDef c background-image:url("https://remote.example/q)x.png")',
    ],
  ])('reads a quoted url() with %s to its closing quote', (_label, classDef) => {
    expect(hosts(state(classDef))).toEqual(['remote.example']);
  });

  it('reads a six-digit escape and the letter after it, as CSS does', () => {
    expect(
      check(state('classDef c background-image:ima\\000067e-set("//remote.example/x.png" 1x)')),
    ).toEqual([{ kind: 'css', host: 'remote.example' }]);
  });

  it('refuses an unquoted url() longer than 2,048 characters', () => {
    expect(check(state(`classDef c fill:url(/${'a'.repeat(2_100)})`))).toEqual([
      { kind: 'unreadable', host: null },
    ]);
  });

  it('refuses an unquoted url() that meets a ( or a quote before its )', () => {
    expect(check(state('classDef c fill:url(/a(b)'))).toEqual([{ kind: 'unreadable', host: null }]);
    expect(check(state("classDef c fill:url(/a'b)"))).toEqual([{ kind: 'unreadable', host: null }]);
  });

  it('refuses a quoted url() with an escape inside the string', () => {
    expect(check(state("classDef c fill:url('https://remote.example/a\\'b.svg#g')"))).toEqual([
      { kind: 'unreadable', host: null },
    ]);
  });

  it('refuses a quoted url() still open at the end of the diagram', () => {
    expect(
      check("stateDiagram-v2\n  A --> B\n  classDef c fill:url('https://remote.example/a.svg#g)"),
    ).toEqual([{ kind: 'unreadable', host: null }]);
  });

  it('refuses a quoted url() whose quote closes only on a later line, as CSS does', () => {
    expect(
      check(
        "stateDiagram-v2\n  classDef c fill:url('https://remote.example/a.svg#g)\n  class A c'",
      ),
    ).toEqual([{ kind: 'unreadable', host: null }]);
  });

  it('refuses a quoted url() that never closes', () => {
    expect(check(state("classDef c fill:url('https://remote.example/a.svg#g)"))).toEqual([
      { kind: 'unreadable', host: null },
    ]);
  });

  it.each([
    ['past U+10FFFF', 'classDef c fill:u\\110000rl(x)'],
    ['a surrogate', 'classDef c fill:u\\d800rl(x)'],
    ['zero', 'classDef c fill:u\\0rl(x)'],
  ])('reads an escape %s as U+FFFD, without throwing', (_label, classDef) => {
    expect(() => check(state(classDef))).not.toThrow();
    expect(check(state(classDef))).toEqual([]);
  });
});

describe('spaces and line breaks', () => {
  it.each([
    [
      'a no-break space in a French label',
      'flowchart TD\n  A[Étape 1\u00a0: préparer] --> B[Fin\u00a0!]',
    ],
    ['narrow no-break spaces', 'flowchart TD\n  A[Prêt\u202f?] --> B[«\u202fOui\u202f»]'],
    ['an ideographic space in a Japanese label', 'flowchart TD\n  A[開始\u3000処理] --> B[終了]'],
    ['a leading byte order mark', '\ufeffflowchart TD\n  A --> B'],
    ['a narrow no-break space in a sequence message', 'sequenceDiagram\n  A->>B: Bonjour\u202f!'],
  ])('reads %s as plain text, with nothing to refuse', (_label, content) => {
    expect(check(content)).toEqual([]);
  });

  it.each([
    ['a vertical tab', '\u000b'],
    ['a form feed', '\u000c'],
    ['a no-break space', '\u00a0'],
    ['an ideographic space', '\u3000'],
    ['a narrow no-break space', '\u202f'],
    ['a thin space', '\u2009'],
    ['a byte order mark', '\ufeff'],
    ['a line separator', '\u2028'],
    ['a paragraph separator', '\u2029'],
  ])('reads a statement after %s, as mermaid does, and names its host', (_label, space) => {
    const content = `sequenceDiagram\n  participant A\n${space}properties A: {"icon": "https://remote.example/x.png"}\n  A->>A: hi`;
    expect(check(content)).toContainEqual({ kind: 'actor-icon', host: 'remote.example' });
  });

  it('reads a lone carriage return as the line break mermaid makes of it', () => {
    const content =
      'sequenceDiagram\r  participant A\r  properties A: {"icon": "https://remote.example/cr.png"}';
    expect(check(content)).toContainEqual({ kind: 'actor-icon', host: 'remote.example' });
  });

  it.each([
    ['a line separator', 'flowchart TD\u2028  A --> B'],
    ['a paragraph separator', 'flowchart TD\u2029  A --> B'],
  ])('reads a diagram broken by %s with nothing to refuse', (_label, content) => {
    expect(check(content)).toEqual([]);
  });

  it('reads CRLF line endings as mermaid does', () => {
    const content =
      'sequenceDiagram\r\n  participant A\r\n  properties A: {"icon": "https://remote.example/i.png"}\r\n';
    expect(hosts(content)).toEqual(['remote.example']);
    expect(check('flowchart TD\r\n  A --> B\r\n')).toEqual([]);
  });
});

describe('text the check cannot read', () => {
  it('reports text of 50,001 characters, past what mermaid accepts, as too large', () => {
    const head = 'flowchart TD\n  A --> B\n  %% ';
    const content = head + 'a'.repeat(50_001 - head.length);

    expect(content).toHaveLength(50_001);
    expect(check(content)).toEqual([{ kind: 'too-large', host: null }]);
  });

  it('reads text of exactly 50,000 characters', () => {
    const head = 'flowchart TD\n  A --> B\n  %% ';
    expect(check(head + 'a'.repeat(50_000 - head.length))).toEqual([]);
  });

  const addresses = (count: number, address: (i: number) => string) =>
    'flowchart TD\n  A --> B\n' +
    Array.from({ length: count }, (_, i) => `  classDef c${i} fill:url(${address(i)})\n`).join('');

  it('names each of 200 hosts', () => {
    expect(check(addresses(200, (i) => `//h${i}.example/p.svg`))).toHaveLength(200);
  });

  it('reports a diagram with 201 remote sources as too many to check', () => {
    expect(check(addresses(201, () => '//remote.example/p.svg'))).toEqual([
      { kind: 'too-many', host: null },
    ]);
  });

  it('reads 200 different addresses on the install', () => {
    expect(check(addresses(200, (i) => `/images/p${i}.svg`))).toEqual([]);
  });

  it('reports a diagram naming 201 different addresses as too many to check', () => {
    expect(check(addresses(201, (i) => `/images/p${i}.svg`))).toEqual([
      { kind: 'too-many', host: null },
    ]);
  });

  it('reads a diagram with one very long word quickly', () => {
    const content = `flowchart TD\n  A --> B\n  %% ${'a'.repeat(MAX_DIAGRAM_TEXT - 100)}`;
    const started = performance.now();

    expect(check(content)).toEqual([]);
    expect(performance.now() - started).toBeLessThan(1000);
  });

  it('counts any failure inside the check as unreadable instead of throwing', () => {
    const throwing = () => {
      throw new Error('broken predicate');
    };
    const content = 'flowchart TD\n  A@{ img: "https://remote.example/a.png" }';
    expect(findRemoteDiagramSources(content, throwing)).toEqual([
      { kind: 'unreadable', host: null },
    ]);
  });

  it('is on unless a browser test turns it off', () => {
    expect(isDiagramSourceCheckEnabled()).toBe(true);
    setDiagramSourceCheckForTests(false);
    expect(isDiagramSourceCheckEnabled()).toBe(false);
    setDiagramSourceCheckForTests(true);
  });
});

describe('RemoteDiagramSourcesError', () => {
  it('lists each readable host once', () => {
    const error = new RemoteDiagramSourcesError([
      { kind: 'css', host: 'a.example' },
      { kind: 'image-shape', host: 'a.example' },
      { kind: 'actor-icon', host: null },
    ]);
    expect(error.hosts).toEqual(['a.example']);
    expect(error.name).toBe('RemoteDiagramSourcesError');
  });
});

describe('mermaid locks', () => {
  it("keeps mermaid's own secure keys", () => {
    for (const key of ['secure', 'securityLevel', 'startOnLoad', 'maxTextSize', 'maxEdges']) {
      expect(MERMAID_SECURE_KEYS).toContain(key);
    }
  });

  it.each([
    'htmlLabels',
    'flowchart',
    'themeCSS',
    'fontFamily',
    'altFontFamily',
    'dompurifyConfig',
  ])("won't let a diagram's directive set %s", (key) => {
    expect(MERMAID_LOCKS.secure).toContain(key);
  });

  it('sanitizes labels down to text formatting, dropping images and style', () => {
    const label =
      '<img src="https://remote.example/l.png"><b>bold</b><br><span class="x" style="background:url(https://remote.example/s.png)">t</span><video poster="https://remote.example/v.png"></video>';
    const clean = String(DOMPurify.sanitize(label, MERMAID_LABEL_SANITIZER));

    expect(clean).toBe('<b>bold</b><br><span class="x">t</span>');
    expect(MERMAID_LOCKS.dompurifyConfig).toBe(MERMAID_LABEL_SANITIZER);
  });
});
