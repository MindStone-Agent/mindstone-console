/**
 * Mermaid sources that make the browser request a URL while a diagram renders, with no click.
 * Checked in mermaid 11.17.2 by reading its source and by rendering each one in Chromium:
 *
 * - an image node shape, `A@{ img: "<url>" }` (preloaded with `new Image()`, then an `<image>`);
 * - a sequence actor's icon, `properties A: {"icon": "<url>"}` (an `<image>`);
 * - a CSS resource in a `style` or `classDef` value (`url()`, `image-set()` and the like, escaped
 *   or not), which class, state and block diagrams pass through as written.
 *
 * A diagram with any of these pointing anywhere but the install is not drawn. HTML in labels and
 * CSS through `themeCSS`, `fontFamily` or `altFontFamily` are closed by `MERMAID_LOCKS` instead,
 * since mermaid itself applies those. Click links request nothing until clicked; icon shapes (no
 * icon packs are registered) and C4 sprites request nothing.
 */

import { apiBaseUrl } from 'librechat-data-provider';
import { classifyImageSource } from '~/utils/media';

export type RemoteDiagramSourceKind = 'image-shape' | 'actor-icon' | 'css';

export interface RemoteDiagramSource {
  kind: RemoteDiagramSourceKind;
  /** The host it would be requested from, or null when the address can't be read. */
  host: string | null;
}

/** Whether the browser fetching this address stays on the install. */
export type IsLocalSource = (url: string) => boolean;

/** In the chat: anything the install serves, as for images in replies. */
export const isInstallSource: IsLocalSource = (url) =>
  classifyImageSource(url, apiBaseUrl()).kind === 'install';

/**
 * In the artifact preview, which runs on the bundler's origin: a relative address would be
 * requested from there, so only `data:` and absolute addresses on the install count.
 */
export const isInstallSourceFromPreview: IsLocalSource = (url) => {
  const trimmed = url.trim();
  if (/^data:/i.test(trimmed)) {
    return true;
  }
  return /^[a-z][a-z\d+.-]*:\/\//i.test(trimmed) && isInstallSource(trimmed);
};

/** Thrown before mermaid is called when a diagram refers to images or styles on other hosts. */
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

/** Added to every mermaid config the Console builds, inline and in the artifact preview. */
export const MERMAID_LOCKS = {
  secure: [...MERMAID_SECURE_KEYS],
  dompurifyConfig: MERMAID_LABEL_SANITIZER,
};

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
      out += String.fromCodePoint(parseInt(hex[0], 16) || 0xfffd);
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

/** `@{ ... }` node metadata, ended as mermaid's lexer ends it: the first `}` outside `"`. */
function shapeBlocks(content: string): string[] {
  const blocks: string[] = [];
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
  return block
    .slice(from)
    .split(/[,\n}]/, 1)[0]
    .trim();
}

/**
 * Image shapes. Mermaid reads the metadata as YAML; a backslash escape or an anchor, alias or tag
 * could spell or move the `img` key, so a block using any of them, or a value that is not plain
 * text, is not read further and counts as remote.
 */
function imageShapeSources(content: string, isLocal: IsLocalSource): RemoteDiagramSource[] {
  const found: RemoteDiagramSource[] = [];
  for (const block of shapeBlocks(content)) {
    if (!block.includes('img')) {
      continue;
    }
    if (block.includes('\\') || YAML_INDIRECTION.test(block)) {
      found.push({ kind: 'image-shape', host: null });
      continue;
    }
    for (const match of block.matchAll(IMG_KEY)) {
      const value = readYamlValue(block, (match.index ?? 0) + match[0].length).trim();
      if (/^[|>[{]/.test(value)) {
        found.push({ kind: 'image-shape', host: null });
      } else if (value && !isLocal(value)) {
        found.push({ kind: 'image-shape', host: hostOf(value) });
      }
    }
  }
  return found;
}

const PROPERTIES_STATEMENT = /(?:^|[;\n])[ \t]*properties\b[^:\n;]*:([^\n]*)/gi;

/**
 * Sequence actor icons. Mermaid sanitizes the text as HTML before `JSON.parse`, so text with `<`
 * or `&` could parse differently there; it counts as remote. Text that doesn't parse sets no icon.
 */
function actorIconSources(content: string, isLocal: IsLocalSource): RemoteDiagramSource[] {
  const found: RemoteDiagramSource[] = [];
  for (const match of content.matchAll(PROPERTIES_STATEMENT)) {
    const text = match[1].trim();
    if (/[<&]/.test(text)) {
      found.push({ kind: 'actor-icon', host: null });
      continue;
    }
    let properties: unknown;
    try {
      properties = JSON.parse(text);
    } catch {
      continue;
    }
    const icon = (properties as { icon?: unknown } | null)?.icon;
    if (typeof icon !== 'string') {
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
const CSS_FUNCTION = new RegExp(`(${CSS_NAME})\\(`, 'g');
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
 * CSS resource references anywhere in the source, since every diagram type has its own style
 * syntax. A `url()` to `#fragment` (same document), or to an address `isLocal` accepts, is kept.
 */
function cssSources(content: string, isLocal: IsLocalSource): RemoteDiagramSource[] {
  const found: RemoteDiagramSource[] = [];
  for (const match of content.matchAll(CSS_FUNCTION)) {
    const name = unescapeCss(match[1]).toLowerCase();
    const argsStart = (match.index ?? 0) + match[0].length;
    const close = content.indexOf(')', argsStart);
    const args = unescapeCss(content.slice(argsStart, close === -1 ? undefined : close));
    if (IMAGE_FUNCTIONS.has(name)) {
      found.push({ kind: 'css', host: firstHost(args) });
    } else if (URL_FUNCTIONS.has(name)) {
      const target = args
        .trim()
        .replace(/^(["'])([\s\S]*)\1$/, '$2')
        .trim();
      if (target && !target.startsWith('#') && !isLocal(target)) {
        found.push({ kind: 'css', host: hostOf(target) });
      }
    }
  }
  for (const match of content.matchAll(CSS_AT_RULE)) {
    if (FETCHING_AT_RULES.has(unescapeCss(match[1]).toLowerCase())) {
      found.push({ kind: 'css', host: firstHost(content.slice(match.index ?? 0)) });
    }
  }
  return found;
}

/** Every source in the diagram that would be requested from somewhere `isLocal` rejects. */
export function findRemoteDiagramSources(
  content: string,
  isLocal: IsLocalSource,
): RemoteDiagramSource[] {
  return [
    ...imageShapeSources(content, isLocal),
    ...actorIconSources(content, isLocal),
    ...cssSources(content, isLocal),
  ];
}
