import DOMPurify from 'dompurify';
import {
  MERMAID_LOCKS,
  isInstallSource,
  MERMAID_SECURE_KEYS,
  MERMAID_LABEL_SANITIZER,
  findRemoteDiagramSources,
  RemoteDiagramSourcesError,
  isInstallSourceFromPreview,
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
    ['written over several lines', 'A@{\n  label: x\n  img: https://remote.example/a.png\n}'],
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
  ])('refuses to read %s, and counts it as remote', (_label, shape) => {
    expect(check(`flowchart TD\n  ${shape}`)).toEqual([{ kind: 'image-shape', host: null }]);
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
    ['a data: icon', 'properties A: {"icon": "data:image/png;base64,AA=="}'],
    ['no icon', 'properties A: {"class": "x"}'],
    ['text that is not JSON (mermaid sets no icon either)', 'properties A: {icon: nope'],
  ])('keeps %s', (_label, statement) => {
    expect(check(diagram(statement))).toEqual([]);
  });

  it.each([
    ['markup', 'properties A: {"ic<b></b>on": "https://remote.example/i.png"}'],
    ['an entity', 'properties A: {&#34;icon&#34;: "https://remote.example/i.png"}'],
  ])(
    'refuses to read text with %s, which mermaid would sanitize before parsing',
    (_l, statement) => {
      expect(check(diagram(statement))).toEqual([{ kind: 'actor-icon', host: null }]);
    },
  );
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

describe('local sources in the artifact preview', () => {
  it.each([
    ['a data: image', 'data:image/png;base64,AA==', true],
    ['an absolute address on the install', 'http://localhost:3080/images/a.png', true],
    [
      'a relative path, which the preview would request from its own origin',
      '/images/a.png',
      false,
    ],
    ['another host', 'https://remote.example/a.png', false],
  ])('treats %s as local: %s', (_label, url, local) => {
    expect(isInstallSourceFromPreview(url)).toBe(local);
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
