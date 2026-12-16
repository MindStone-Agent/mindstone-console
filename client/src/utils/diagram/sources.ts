/**
 * The text check on a Mermaid diagram, the second layer behind the sandboxed frame in `./frame`.
 * The frame is what stops a diagram from loading anything; this check makes a diagram that asks to
 * load from another host visible to the User as a notice instead of a silently broken drawing, and
 * it fails closed: text it can't fully read counts as remote.
 *
 * What mermaid 11.17.2 requests while it lays a diagram out (read in its source and rendered in
 * Chromium):
 * - an image node shape, `A@{ img: "<url>" }`;
 * - a sequence actor's icon, `properties A: {"icon": "<url>"}`;
 * - a CSS resource in a `style` or `classDef` value (`url()`, `image-set()` and the like), which
 *   class, state and block diagrams pass through as written;
 * - an `<img>` in a label, and CSS set through `themeCSS`, `fontFamily` or `altFontFamily`, which
 *   `MERMAID_LOCKS` closes in mermaid's own config.
 * Click links request nothing until clicked; icon shapes (no icon packs are registered) and C4
 * sprites request nothing.
 */

import { apiBaseUrl } from 'librechat-data-provider';
import { classifyImageSource } from '~/utils/media';

export type RemoteDiagramSourceKind = 'image-shape' | 'actor-icon' | 'css' | 'unreadable';

export interface RemoteDiagramSource {
  kind: RemoteDiagramSourceKind;
  /** The host it would be requested from, or null when the address can't be read. */
  host: string | null;
}

/** Whether the browser fetching this address stays on the install. */
export type IsLocalSource = (url: string) => boolean;

/** Anything the install serves, as for images in replies. */
export const isInstallSource: IsLocalSource = (url) =>
  classifyImageSource(url, apiBaseUrl()).kind === 'install';

let sourceCheckEnabled = true;

/**
 * For browser tests only: turns the text check off, so a test can show the frame alone keeps a
 * diagram from loading anything. Nothing in the app calls it.
 */
export function setDiagramSourceCheckForTests(enabled: boolean): void {
  sourceCheckEnabled = enabled;
}

export const isDiagramSourceCheckEnabled = (): boolean => sourceCheckEnabled;

/** Thrown before a diagram is rendered when it refers to images or styles on other hosts. */
export class RemoteDiagramSourcesError extends Error {
  readonly hosts: string[];

  constructor(sources: RemoteDiagramSource[]) {
    const hosts = [...new Set(sources.map((source) => source.host).filter(isPresent))];
    super(`The diagram loads images or styles from other hosts: ${hosts.join(', ') || 'unknown'}`);
    this.name = 'RemoteDiagramSourcesError';
    this.hosts = hosts;
  }
}

export const isRemoteDiagramSourcesError = (error: unknown): error is RemoteDiagramSourcesError =>
  error instanceof Error && error.name === 'RemoteDiagramSourcesError';

function isPresent<T>(value: T | null | undefined): value is T {
  return value != null && value !== '';
}

/**
 * Config keys a diagram's own `%%{init}%%` directive or frontmatter may not change. Mermaid's
 * defaults come first; then HTML labels (which keep an `<img>`), the CSS options mermaid writes
 * into the diagram's stylesheet, and the label sanitizer settings below.
 */
export const MERMAID_SECURE_KEYS: readonly string[] = [
  'secure',
  'securityLevel',
  'startOnLoad',
  'maxTextSize',
  'suppressErrorRendering',
  'maxEdges',
  'htmlLabels',
  'flowchart',
  'themeCSS',
  'fontFamily',
  'altFontFamily',
  'dompurifyConfig',
];

/**
 * Labels keep text formatting only. Mermaid's default label sanitizing keeps `<img>`, which the
 * browser loads while measuring the label, whatever `htmlLabels` says.
 */
export const MERMAID_LABEL_SANITIZER = {
  ALLOWED_TAGS: [
    'b',
    'strong',
    'i',
    'em',
    'u',
    's',
    'del',
    'sub',
    'sup',
    'small',
    'br',
    'span',
    'div',
    'p',
    'code',
    'mark',
  ],
  ALLOWED_ATTR: ['class'],
};

/** Added to the mermaid config the chat builds. */
export const MERMAID_LOCKS = {
  secure: [...MERMAID_SECURE_KEYS],
  dompurifyConfig: MERMAID_LABEL_SANITIZER,
};

const UNREADABLE: RemoteDiagramSource = { kind: 'unreadable', host: null };

/** The host of an absolute or protocol-relative address; a relative path names none. */
function hostOf(url: string): string | null {
  const trimmed = url.trim();
  if (!/^(?:[a-z][a-z\d+.-]*:|[/\\]{2})/i.test(trimmed)) {
    return null;
  }
  try {
    return new URL(trimmed, 'https://relative.invalid/').host || null;
  } catch {
    return null;
  }
}

const HEX_ESCAPE = /^[0-9A-Fa-f]{1,6}/;
const REPLACEMENT_CHARACTER = 0xfffd;

/** CSS Syntax 3, consume an escaped code point: zero, a surrogate or past U+10FFFF is U+FFFD. */
function escapedCodePoint(hex: string): number {
  const value = parseInt(hex, 16);
  if (value === 0 || (value >= 0xd800 && value <= 0xdfff) || value > 0x10ffff) {
    return REPLACEMENT_CHARACTER;
  }
  return value;
}

/** Resolves CSS escapes (`\75` or `\u`) the way the browser's CSS tokenizer does. */
function unescapeCss(value: string): string {
  let out = '';
  for (let i = 0; i < value.length; i += 1) {
    if (value[i] !== '\\') {
      out += value[i];
      continue;
    }
    const hex = HEX_ESCAPE.exec(value.slice(i + 1));
    if (hex) {
      out += String.fromCodePoint(escapedCodePoint(hex[0]));
      i += hex[0].length;
      if (/\s/.test(value[i + 1] ?? '')) {
        i += 1;
      }
      continue;
    }
    i += 1;
    out += value[i] ?? '';
  }
  return out;
}

/**
 * `@{ ... }` node metadata, ended as mermaid's lexer ends it: the first `}` outside `"`. A block
 * with no end is returned as `null`.
 */
function shapeBlocks(content: string): Array<string | null> {
  const blocks: Array<string | null> = [];
  let start = content.indexOf('@{');
  while (start !== -1) {
    let end = start + 2;
    let quoted = false;
    for (; end < content.length; end += 1) {
      if (content[end] === '"') {
        quoted = !quoted;
      } else if (content[end] === '}' && !quoted) {
        break;
      }
    }
    if (end >= content.length) {
      blocks.push(null);
      break;
    }
    blocks.push(content.slice(start + 2, end));
    start = content.indexOf('@{', end);
  }
  return blocks;
}

const IMG_KEY = /(^|[\s{,?])(["']?)img\2[ \t]*:[ \t]*/g;
const YAML_INDIRECTION = /(^|[\s{,[:?])[&*!][^\s,]/;

function readYamlValue(block: string, from: number): string {
  const quote = block[from];
  if (quote === '"' || quote === "'") {
    const close = block.indexOf(quote, from + 1);
    return close === -1 ? block.slice(from + 1) : block.slice(from + 1, close);
  }
  return block.slice(from).split(/[,}]/, 1)[0].trim();
}

/**
 * Image shapes. Mermaid reads the metadata as YAML, where a value can sit on a later line, behind a
 * comment, an explicit `? img` key, an escape, an anchor or an alias. Only a one-line block with a
 * plain `img: <value>` is read; any other block that mentions `img` counts as unreadable.
 */
function imageShapeSources(content: string, isLocal: IsLocalSource): RemoteDiagramSource[] {
  const found: RemoteDiagramSource[] = [];
  for (const block of shapeBlocks(content)) {
    if (block == null) {
      found.push(UNREADABLE);
      continue;
    }
    if (!block.includes('img')) {
      continue;
    }
    if (block.includes('\n') || block.includes('\\') || YAML_INDIRECTION.test(block)) {
      found.push(UNREADABLE);
      continue;
    }
    for (const match of block.matchAll(IMG_KEY)) {
      const value = readYamlValue(block, (match.index ?? 0) + match[0].length).trim();
      if (!value || /^[#|>[{]/.test(value)) {
        found.push(UNREADABLE);
      } else if (!isLocal(value)) {
        found.push({ kind: 'image-shape', host: hostOf(value) });
      }
    }
  }
  return found;
}

/**
 * Mermaid's sequence lexer ends a statement at a newline, `;` or `#`, and the `properties` text
 * there is parsed as JSON after HTML sanitizing.
 */
const PROPERTIES_STATEMENT = /(?:^|[;\n])[ \t]*properties\b[^:\n;#]*:([^\n;#]*)/gi;

/**
 * Sequence actor icons. Text with `<` or `&` (which HTML sanitizing could change) or that isn't a
 * JSON object counts as unreadable.
 */
function actorIconSources(content: string, isLocal: IsLocalSource): RemoteDiagramSource[] {
  const found: RemoteDiagramSource[] = [];
  for (const match of content.matchAll(PROPERTIES_STATEMENT)) {
    const text = match[1].trim();
    let properties: unknown;
    try {
      properties = /[<&]/.test(text) ? undefined : JSON.parse(text);
    } catch {
      properties = undefined;
    }
    if (properties == null || typeof properties !== 'object') {
      found.push(UNREADABLE);
      continue;
    }
    const icon = (properties as { icon?: unknown }).icon;
    if (icon === undefined) {
      continue;
    }
    if (typeof icon !== 'string') {
      found.push(UNREADABLE);
      continue;
    }
    const src = icon.trim();
    if (src && !src.startsWith('@') && !isLocal(src)) {
      found.push({ kind: 'actor-icon', host: hostOf(src) });
    }
  }
  return found;
}

const CSS_ESCAPE = String.raw`\\(?:[0-9A-Fa-f]{1,6}\s?|[^\n0-9A-Fa-f])`;
const CSS_NAME = String.raw`(?:-?(?:[A-Za-z_]|${CSS_ESCAPE})(?:[\w-]|${CSS_ESCAPE})*)`;
/** A name starts at a boundary, so a long word is scanned once rather than from every letter. */
const CSS_FUNCTION = new RegExp(`(?<![\\w\\\\-])(${CSS_NAME})\\(`, 'g');
const CSS_AT_RULE = new RegExp(`@(${CSS_NAME})`, 'g');

/** CSS functions that load a resource by URL (CSS Values 4, CSS Images 4). */
const URL_FUNCTIONS = new Set(['url', 'src']);
const IMAGE_FUNCTIONS = new Set([
  'image',
  'image-set',
  '-webkit-image-set',
  'cross-fade',
  '-webkit-cross-fade',
]);
/** At-rules that load a resource. */
const FETCHING_AT_RULES = new Set(['import', 'font-face']);

function firstHost(text: string): string | null {
  const match = /(?:[a-z][a-z\d+.-]*:)?\/\/[^\s"')]+/i.exec(text);
  return match ? hostOf(match[0]) : null;
}

/**
 * The argument of `url(` or `src(` starting at `from`, as the browser reads it: a quoted string to
 * its matching unescaped quote, or unquoted text to `)`. `null` when the quote never closes.
 */
function readUrlArgument(content: string, from: number): string | null {
  let i = from;
  while (/\s/.test(content[i] ?? '')) {
    i += 1;
  }
  const quote = content[i];
  if (quote !== '"' && quote !== "'") {
    const close = content.indexOf(')', i);
    return unescapeCss(content.slice(i, close === -1 ? undefined : close)).trim();
  }
  for (let j = i + 1; j < content.length; j += 1) {
    if (content[j] === '\\') {
      j += 1;
    } else if (content[j] === quote) {
      return unescapeCss(content.slice(i + 1, j));
    } else if (content[j] === '\n') {
      return null;
    }
  }
  return null;
}

/**
 * CSS resource references anywhere in the source, since every diagram type has its own style
 * syntax. A `url()` to `#fragment` (same document), or to an address `isLocal` accepts, is kept.
 */
function cssSources(content: string, isLocal: IsLocalSource): RemoteDiagramSource[] {
  const found: RemoteDiagramSource[] = [];
  for (const match of content.matchAll(CSS_FUNCTION)) {
    const name = unescapeCss(match[1]).toLowerCase();
    const argsStart = (match.index ?? 0) + match[0].length;
    if (IMAGE_FUNCTIONS.has(name)) {
      const close = content.indexOf(')', argsStart);
      found.push({
        kind: 'css',
        host: firstHost(unescapeCss(content.slice(argsStart, close === -1 ? undefined : close))),
      });
    } else if (URL_FUNCTIONS.has(name)) {
      const target = readUrlArgument(content, argsStart);
      if (target == null) {
        found.push(UNREADABLE);
      } else if (target && !target.startsWith('#') && !isLocal(target)) {
        found.push({ kind: 'css', host: hostOf(target) });
      }
    }
  }
  for (const match of content.matchAll(CSS_AT_RULE)) {
    if (FETCHING_AT_RULES.has(unescapeCss(match[1]).toLowerCase())) {
      const from = match.index ?? 0;
      found.push({ kind: 'css', host: firstHost(content.slice(from, from + 500)) });
    }
  }
  return found;
}

/**
 * Mermaid's lexers skip any whitespace, and turn `\r` into `\n`. Only space, tab, `\n` and a `\r`
 * before `\n` are read here; any other whitespace (a lone `\r`, a vertical tab, a form feed, a
 * no-break space, U+2028 and the rest of Unicode's spaces) makes the text unreadable.
 */
const ODD_WHITESPACE = /\r(?!\n)|[^\S \t\n\r]/;

/** Mermaid's own default `maxTextSize`: it refuses longer text, and so does this check. */
export const MAX_DIAGRAM_TEXT = 50_000;

/**
 * Every source in the diagram that would be requested from somewhere `isLocal` rejects, plus an
 * `unreadable` entry for anything the check can't fully read. It never throws.
 */
export function findRemoteDiagramSources(
  content: string,
  isLocal: IsLocalSource,
): RemoteDiagramSource[] {
  try {
    if (content.length > MAX_DIAGRAM_TEXT || ODD_WHITESPACE.test(content)) {
      return [UNREADABLE];
    }
    return [
      ...imageShapeSources(content, isLocal),
      ...actorIconSources(content, isLocal),
      ...cssSources(content, isLocal),
    ];
  } catch {
    return [UNREADABLE];
  }
}
