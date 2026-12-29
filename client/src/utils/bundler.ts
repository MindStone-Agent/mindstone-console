import type { SandpackProviderProps } from '@codesandbox/sandpack-react/unstyled';
import type { SandpackStartupConfig } from '~/utils/artifacts';
import type { ArtifactFiles } from '~/common';
import { buildSandpackOptions, sharedFiles } from '~/utils/artifacts';

/**
 * Where `@codesandbox/sandpack-client` 2.19.8 sends a preview when the install sets no bundler
 * URL: the runtime bundler builds React previews, and the static server serves HTML, markdown and
 * document previews (under a per-preview name, `<id>-preview.sandpack-static-server...`).
 */
export const DEFAULT_BUNDLER_URLS = {
  runtime: 'https://2-19-8-sandpack.codesandbox.io/',
  static: 'https://preview.sandpack-static-server.codesandbox.io',
} as const;

/**
 * The host a preview's code goes to when it runs: the install's `SANDPACK_BUNDLER_URL` (or
 * `SANDPACK_STATIC_BUNDLER_URL` for the static template) when set, otherwise Sandpack's own.
 */
export function previewBundlerHost(
  template: SandpackProviderProps['template'],
  startupConfig?: SandpackStartupConfig,
): string {
  const configured = buildSandpackOptions(template, startupConfig)?.bundlerURL;
  const url =
    configured ||
    (template === 'static' ? DEFAULT_BUNDLER_URLS.static : DEFAULT_BUNDLER_URLS.runtime);
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
}

/**
 * An address the preview may load from another host, up to the end of its host: `http(s):` or
 * `ws(s):` followed by any number of slashes or backslashes (the URL parser reads `https:\\host`,
 * `https:///host`, `http:/host` and `http:host` as `http://host` when the scheme differs from the
 * page's); or protocol-relative (two or more slashes or backslashes: `//host`, `///host`, `\\host`,
 * which an https preview loads over https), unless a word character, a slash or a scheme's colon
 * comes just before (`a//b`, `ftp://`). Slashes may be escaped as in a JS string (`\/\/host`). Its
 * time grows in proportion to the text.
 */
const ADDRESS = /(?:\b(?:https?|wss?):[/\\]*|(?<![\w/\\]|[\w+.-]:)[/\\]{2,})[^\s"'`<>()\\/?#{}]+/gi;
/** Previews are served over https; an address that resolves to this host names no other host. */
const PREVIEW_BASE = 'https://preview.invalid/';
const WEB_PROTOCOLS = new Set(['http:', 'https:', 'ws:', 'wss:']);
/**
 * Where the URL parser ends an address's host part. Not whitespace: it keeps a space in a user name
 * and drops a tab or line break, so `https://a b@host` and `https://a<newline>@host` name `host`.
 */
const AUTHORITY_END = /[\\/?#]/g;
/** Where a host ends in the text: the end of its host part, or of the string, attribute or call. */
const HOST_END = /[\s"'`<>()\\/?#{}]/g;
/**
 * Between an address and a later `@`: something that can end the address in the text around it (a
 * quote, a backtick, a `)`, a `>`, whitespace), or that a step before the URL parser can change (an
 * HTML entity). Either way there's no telling which host the browser reads.
 */
const ADDRESS_CLOSE = /["'`)>\s&]/;
/**
 * Text right after an address, or in it, that a step before the URL parser can change: an HTML
 * entity (`&num;`, `&#64;`), a JS, CSS or markdown escape (`\x40`, `\u0040`, `\40`, `\@`, `\q`; not
 * `\/`, `\\`, or a `\x` that isn't one), or a tab or line break, which the URL parser drops (so the
 * host may run on). Nothing is listed for it.
 */
const DECODED_IN = /&/;
const DECODED_AFTER = /^(?:[\t\n\r\f]|\\(?![/\\]|x(?![0-9a-f]{2})))/i;

/**
 * The hosts an address names: read against the https preview, and on its own, the way a frame
 * with a `data:` address reads it (there `https:host` and `https:/host` name `host`).
 */
function hostsOf(address: string): string[] {
  const text = address.replace(/\\\//g, '/');
  const found: string[] = [];
  for (const base of [PREVIEW_BASE, undefined]) {
    try {
      const url = new URL(text, base);
      if (WEB_PROTOCOLS.has(url.protocol) && url.hostname !== 'preview.invalid' && url.host) {
        found.push(url.host);
      }
    } catch {
      /* not an address against this base */
    }
  }
  return found;
}

/**
 * The hosts written as web addresses in the given text (`http(s)://`, `ws(s)://`, protocol-relative
 * `//`, and the backslash, one-slash, no-slash and many-slash forms the URL parser reads the same
 * way), in the order they first appear, read with the URL parser: the host only (punycode for a
 * non-ASCII name), never a path or query.
 * It is a reading of the text, not of what the code will do, so it may miss sites or list ones that
 * aren't contacted: an address the code builds at run time is not found; an address that a step
 * before the URL parser could change (an entity, an escape, whitespace before an `@`) is left out;
 * and address-shaped text that loads nothing where it is written (`{http:1}`) may still be listed.
 */
export function findSourceHosts(sources: Iterable<string | undefined>): string[] {
  const hosts = new Set<string>();
  /* The same address written many times is parsed once. */
  const read = new Set<string>();
  const readAddress = (address: string) => {
    if (read.has(address)) {
      return;
    }
    read.add(address);
    for (const host of hostsOf(address)) {
      hosts.add(host);
    }
  };
  for (const source of sources) {
    if (!source) {
      continue;
    }
    /* A user name can hold a character that ends the host above (`wss://a{b@host`); the URL parser
     * reads the host after the last `@` before the host part ends, so the text before that `@`
     * names no host the browser loads and is never listed. If something between the match and that
     * `@` could have ended the address (a quote, a `)`, a `>`, whitespace) or could be changed before
     * the URL parser reads it (an HTML entity), there's no telling which reading is right, so neither
     * is listed. Each stretch is read once and each search starts past the last
     * one, so the time stays in proportion to the text. */
    let authorityEnd = -1;
    let nextAt = -1;
    let extendedTo = -1;
    for (const match of source.matchAll(ADDRESS)) {
      const start = match.index ?? 0;
      const end = start + match[0].length;
      if (DECODED_IN.test(match[0]) || DECODED_AFTER.test(source.slice(end, end + 8))) {
        continue;
      }
      if (authorityEnd < end) {
        AUTHORITY_END.lastIndex = end;
        authorityEnd = AUTHORITY_END.exec(source)?.index ?? source.length;
      }
      if (nextAt !== Infinity && nextAt < end) {
        const at = source.indexOf('@', end);
        nextAt = at === -1 ? Infinity : at;
      }
      if (nextAt >= authorityEnd) {
        readAddress(match[0]);
        continue;
      }
      if (extendedTo === authorityEnd) {
        continue;
      }
      extendedTo = authorityEnd;
      let lastAt = nextAt;
      for (;;) {
        const at = source.indexOf('@', lastAt + 1);
        if (at === -1 || at >= authorityEnd) {
          nextAt = at === -1 ? Infinity : at;
          break;
        }
        lastAt = at;
      }
      if (ADDRESS_CLOSE.test(source.slice(end, lastAt))) {
        continue;
      }
      HOST_END.lastIndex = lastAt + 1;
      const hostEnd = HOST_END.exec(source)?.index ?? source.length;
      readAddress(source.slice(start, hostEnd));
    }
  }
  return [...hosts];
}

/** What a preview hands the bundler, by path. */
export type PreviewFiles = Record<string, string | { code: string } | undefined>;

/** The artifact's files with the editor's text, when there is any, in place of its own. */
export function withEditedCode(
  files: ArtifactFiles,
  fileKey: string,
  currentCode?: string,
): PreviewFiles {
  if (Object.keys(files).length === 0 || !currentCode) {
    return files;
  }
  return { ...files, [fileKey]: { code: currentCode } };
}

const fileText = (file: PreviewFiles[string]): string | undefined =>
  typeof file === 'string' ? file : file?.code;

let sharedFileHosts: string[] | null = null;

/**
 * The hosts a preview may load from, read from what it hands the bundler: the artifact's files,
 * the shared component files and the external resources Sandpack injects.
 */
export function findPreviewHosts(
  files: PreviewFiles,
  template: SandpackProviderProps['template'],
  startupConfig?: SandpackStartupConfig,
): string[] {
  sharedFileHosts ??= findSourceHosts(Object.values(sharedFiles));
  const externalResources = buildSandpackOptions(template, startupConfig)?.externalResources ?? [];
  return [
    ...new Set([
      ...findSourceHosts(Object.values(files).map(fileText)),
      ...sharedFileHosts,
      ...findSourceHosts(externalResources),
    ]),
  ];
}
