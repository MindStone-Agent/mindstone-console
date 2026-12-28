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

/**
 * `too-large` (text past `MAX_DIAGRAM_TEXT`) and `too-many` (past `MAX_ADDRESSES`) say the text
 * wasn't read in full; each is the only entry when present.
 */
export type RemoteDiagramSourceKind =
  | 'image-shape'
  | 'actor-icon'
  | 'css'
  | 'unreadable'
  | 'too-large'
  | 'too-many';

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

const TOO_LARGE: RemoteDiagramSource = { kind: 'too-large', host: null };
const TOO_MANY: RemoteDiagramSource = { kind: 'too-many', host: null };

/** The most sources, or different addresses, the check reads in one diagram. */
export const MAX_ADDRESSES = 200;

/** Thrown inside the check past `MAX_ADDRESSES`, and reported as `too-many`. */
class TooManySources extends Error {}

/** Adds a source found; past `MAX_ADDRESSES` of them the diagram has too many to check. */
function add(found: RemoteDiagramSource[], source: RemoteDiagramSource): void {
  if (found.length >= MAX_ADDRESSES) {
    throw new TooManySources();
  }
  found.push(source);
}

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

const REPLACEMENT_CHARACTER = 0xfffd;
/** The longest address the check reads; a longer one counts as unreadable. */
const MAX_ADDRESS = 2048;

/** CSS Syntax 3, consume an escaped code point: zero, a surrogate or past U+10FFFF is U+FFFD. */
function escapedCodePoint(hex: string): number {
  const value = parseInt(hex, 16);
  if (value === 0 || (value >= 0xd800 && value <= 0xdfff) || value > 0x10ffff) {
    return REPLACEMENT_CHARACTER;
  }
  return value;
}

const isHexDigit = (c: string | undefined): boolean =>
  c != null && ((c >= '0' && c <= '9') || (c >= 'a' && c <= 'f') || (c >= 'A' && c <= 'F'));
const isCssSpace = (c: string | undefined): boolean =>
  c === ' ' || c === '\t' || c === '\n' || c === '\r' || c === '\f';
const isNameStartChar = (c: string | undefined): boolean =>
  c != null && ((c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || c === '_');
const isNameChar = (c: string | undefined): boolean =>
  isNameStartChar(c) || (c != null && c >= '0' && c <= '9') || c === '-';

/**
 * The end of the CSS escape that starts at `at` (a backslash), read as the tokenizer reads it: up
 * to six hex digits and one whitespace after them, or any one other character.
 */
function escapeEnd(text: string, at: number): number {
  let end = at + 1;
  while (end < at + 7 && isHexDigit(text[end])) {
    end += 1;
  }
  if (end === at + 1) {
    return at + 2;
  }
  return isCssSpace(text[end]) ? end + 1 : end;
}

/** Whether a valid escape starts at `at`: a backslash not followed by a newline or the end. */
const startsEscape = (text: string, at: number): boolean =>
  text[at] === '\\' && at + 1 < text.length && text[at + 1] !== '\n';

/** Resolves CSS escapes (`\75` or `\u`) the way the browser's CSS tokenizer does, in one pass. */
function unescapeCss(value: string): string {
  let out = '';
  let i = 0;
  while (i < value.length) {
    if (value[i] !== '\\') {
      out += value[i];
      i += 1;
      continue;
    }
    const end = escapeEnd(value, i);
    let digits = i + 1;
    while (digits < end && isHexDigit(value[digits])) {
      digits += 1;
    }
    out +=
      digits > i + 1
        ? String.fromCodePoint(escapedCodePoint(value.slice(i + 1, digits)))
        : (value[i + 1] ?? '');
    i = end;
  }
  return out;
}

/** The end of the CSS name that starts at `at`, or -1 if none does. */
function nameEnd(text: string, at: number): number {
  let i = at;
  if (text[i] === '-') {
    i += 1;
  }
  if (isNameStartChar(text[i])) {
    i += 1;
  } else if (startsEscape(text, i)) {
    i = escapeEnd(text, i);
  } else {
    return -1;
  }
  while (i < text.length) {
    if (isNameChar(text[i])) {
      i += 1;
    } else if (startsEscape(text, i)) {
      i = escapeEnd(text, i);
    } else {
      break;
    }
  }
  return i;
}

interface CssToken {
  kind: 'function' | 'at-rule';
  /** The name as written, escapes and all. */
  name: string;
  start: number;
  /** For a function, the index after its `(`; for an at-rule, after its name. */
  end: number;
}

/**
 * Every CSS function name followed by `(`, and every at-rule, in one forward pass. A name starts
 * only where no name character or backslash comes before it, and is read once to its end.
 */
function cssTokens(text: string): CssToken[] {
  const tokens: CssToken[] = [];
  let i = 0;
  while (i < text.length) {
    if (text[i] === '@') {
      const end = nameEnd(text, i + 1);
      if (end > i + 1) {
        tokens.push({ kind: 'at-rule', name: text.slice(i + 1, end), start: i, end });
        i = end;
        continue;
      }
      i += 1;
      continue;
    }
    const before = text[i - 1];
    if (i === 0 || !(isNameChar(before) || before === '\\')) {
      const end = nameEnd(text, i);
      if (end > i) {
        if (text[end] === '(') {
          tokens.push({ kind: 'function', name: text.slice(i, end), start: i, end: end + 1 });
        }
        i = end;
        continue;
      }
    }
    i += 1;
  }
  return tokens;
}

/**
 * `indexOf` for a series of searches that only move forward: each character's last result is
 * kept, so the text is read once however many searches there are.
 */
function forwardFinder(text: string) {
  const last = new Map<string, number>();
  return (char: string, from: number): number => {
    const known = last.get(char);
    if (known !== undefined && (known === -1 || known >= from)) {
      return known;
    }
    const found = text.indexOf(char, from);
    last.set(char, found);
    return found;
  };
}

type Find = ReturnType<typeof forwardFinder>;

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

/** The value at `from`, to its closing quote or the next `,`; `null` past `MAX_ADDRESS`. */
function readYamlValue(block: string, from: number, find: Find): string | null {
  const quote = block[from];
  const quoted = quote === '"' || quote === "'";
  const close = quoted ? find(quote, from + 1) : find(',', from);
  const start = quoted ? from + 1 : from;
  const end = close === -1 ? block.length : close;
  return end - start > MAX_ADDRESS ? null : block.slice(start, end);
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
      add(found, UNREADABLE);
      continue;
    }
    if (!block.includes('img')) {
      continue;
    }
    if (block.includes('\n') || block.includes('\\') || YAML_INDIRECTION.test(block)) {
      add(found, UNREADABLE);
      continue;
    }
    const find = forwardFinder(block);
    for (const match of block.matchAll(IMG_KEY)) {
      const value = readYamlValue(block, (match.index ?? 0) + match[0].length, find)?.trim();
      if (value == null || !value || /^[#|>[{]/.test(value)) {
        add(found, UNREADABLE);
      } else if (!isLocal(value)) {
        add(found, { kind: 'image-shape', host: hostOf(value) });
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
      add(found, UNREADABLE);
      continue;
    }
    const icon = (properties as { icon?: unknown }).icon;
    if (icon === undefined) {
      continue;
    }
    if (typeof icon !== 'string') {
      add(found, UNREADABLE);
      continue;
    }
    const src = icon.trim();
    if (src && !src.startsWith('@') && !isLocal(src)) {
      add(found, { kind: 'actor-icon', host: hostOf(src) });
    }
  }
  return found;
}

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
/** How far past an image function or at-rule the check looks for the host it names. */
const HOST_WINDOW = 500;

const endsAddress = (c: string) => c === '"' || c === "'" || c === ')' || /\s/.test(c);

/** The host of the first `//` address in the text, read in one pass; it names the host only. */
function firstHost(text: string): string | null {
  let at = text.indexOf('//');
  while (at !== -1) {
    let end = at + 2;
    while (end < text.length && !endsAddress(text[end])) {
      end += 1;
    }
    if (end > at + 2) {
      return hostOf(text.slice(at, end));
    }
    at = text.indexOf('//', end);
  }
  return null;
}

/**
 * The argument of `url(` or `src(` starting at `from`, as the browser reads it: a quoted string to
 * its closing quote, or unquoted text to `)`. `null` when it doesn't close, when unquoted text meets
 * a `(` or a quote first, when a quoted string holds an escape or a line break, or when it is longer
 * than `MAX_ADDRESS`. Each character is read once.
 */
function readUrlArgument(content: string, from: number, find: Find): string | null {
  let i = from;
  while (isCssSpace(content[i])) {
    i += 1;
  }
  const quote = content[i];
  if (quote !== '"' && quote !== "'") {
    /* CSS reads an unquoted url( to its `)`; a `(` or a quote before it makes a bad URL, which
     * loads nothing and counts here as unreadable. Stopping there keeps one argument from running
     * over the next `url(`, so the text is read once. */
    for (let end = i; end - i <= MAX_ADDRESS; end += 1) {
      const c = content[end];
      if (c === undefined || c === '(' || c === '"' || c === "'") {
        return null;
      }
      if (c === ')') {
        return unescapeCss(content.slice(i, end)).trim();
      }
      if (c === '\\') {
        end += 1;
      }
    }
    return null;
  }
  const close = find(quote, i + 1);
  const lineBreak = find('\n', i + 1);
  const escape = find('\\', i + 1);
  if (
    close === -1 ||
    close - i > MAX_ADDRESS ||
    (lineBreak !== -1 && lineBreak < close) ||
    (escape !== -1 && escape < close)
  ) {
    return null;
  }
  return content.slice(i + 1, close);
}

/**
 * CSS resource references anywhere in the source, since every diagram type has its own style
 * syntax. A `url()` to `#fragment` (same document), or to an address `isLocal` accepts, is kept.
 */
function cssSources(content: string, isLocal: IsLocalSource): RemoteDiagramSource[] {
  const found: RemoteDiagramSource[] = [];
  const find = forwardFinder(content);
  for (const token of cssTokens(content)) {
    const name = unescapeCss(token.name).toLowerCase();
    if (token.kind === 'at-rule') {
      if (FETCHING_AT_RULES.has(name)) {
        add(found, {
          kind: 'css',
          host: firstHost(content.slice(token.start, token.start + HOST_WINDOW)),
        });
      }
    } else if (IMAGE_FUNCTIONS.has(name)) {
      const close = find(')', token.end);
      const end = Math.min(close === -1 ? content.length : close, token.end + HOST_WINDOW);
      add(found, { kind: 'css', host: firstHost(unescapeCss(content.slice(token.end, end))) });
    } else if (URL_FUNCTIONS.has(name)) {
      const target = readUrlArgument(content, token.end, find);
      if (target == null) {
        add(found, UNREADABLE);
      } else if (target && !target.startsWith('#') && !isLocal(target)) {
        add(found, { kind: 'css', host: hostOf(target) });
      }
    }
  }
  return found;
}

/**
 * Mermaid's lexers and js-yaml read Unicode's space characters (no-break space, U+202F, U+3000,
 * U+FEFF and the rest) as a plain space, so the check does too. A lone `\r`, a vertical tab, a
 * form feed, U+2028 and U+2029 may be read as a space or as a line break, so the text is checked
 * both ways and anything either reading finds is reported.
 */
const UNICODE_SPACE = /[^\S \t\n\r\v\f\u2028\u2029]/g;
const LINE_LIKE = /\r(?!\n)|[\v\f\u2028\u2029]/g;

/** Mermaid's own default `maxTextSize`: it refuses longer text, and so does this check. */
export const MAX_DIAGRAM_TEXT = 50_000;

function sourcesIn(content: string, isLocal: IsLocalSource): RemoteDiagramSource[] {
  return [
    ...imageShapeSources(content, isLocal),
    ...actorIconSources(content, isLocal),
    ...cssSources(content, isLocal),
  ];
}

/**
 * Every source in the diagram that would be requested from somewhere `isLocal` rejects, plus an
 * `unreadable` entry for anything the check can't fully read. It never throws, and its time grows
 * in proportion to the text.
 */
export function findRemoteDiagramSources(
  content: string,
  isLocal: IsLocalSource,
): RemoteDiagramSource[] {
  try {
    if (content.length > MAX_DIAGRAM_TEXT) {
      return [TOO_LARGE];
    }
    /* The same address written many times is judged once, and past `MAX_ADDRESSES` different
     * ones the diagram has too many to check (the throw is caught below). */
    const judged = new Map<string, boolean>();
    const isLocalOnce: IsLocalSource = (url) => {
      let local = judged.get(url);
      if (local === undefined) {
        if (judged.size >= MAX_ADDRESSES) {
          throw new TooManySources();
        }
        local = isLocal(url);
        judged.set(url, local);
      }
      return local;
    };
    const spaced = content.replace(UNICODE_SPACE, ' ');
    const asSpaces = spaced.replace(LINE_LIKE, ' ');
    const asBreaks = spaced.replace(LINE_LIKE, '\n');
    if (asSpaces === asBreaks) {
      return sourcesIn(asSpaces, isLocalOnce);
    }
    return [...sourcesIn(asSpaces, isLocalOnce), ...sourcesIn(asBreaks, isLocalOnce)];
  } catch (error) {
    return [error instanceof TooManySources ? TOO_MANY : UNREADABLE];
  }
}
