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
 * `ws(s):` followed by up to two slashes or backslashes (the URL parser reads `https:\\host`,
 * `http:/host` and `http:host` as `http://host` when the scheme differs from the page's); or
 * protocol-relative (`//host` or `\\host`, which an https preview loads over https). Slashes may be
 * escaped as in a JS string (`\/\/host`). Its time grows in proportion to the text.
 */
const ADDRESS =
  /(?:\b(?:https?|wss?):(?:\\?[/\\]){0,2}|(?<![\w:/\\])(?:\\?[/\\]){2})[^\s"'`<>()\\/?#{}]+/gi;
/** Previews are served over https; an address that resolves to this host names no other host. */
const PREVIEW_BASE = 'https://preview.invalid/';
const WEB_PROTOCOLS = new Set(['http:', 'https:', 'ws:', 'wss:']);

function hostOf(address: string): string | null {
  try {
    const url = new URL(address.replace(/\\\//g, '/'), PREVIEW_BASE);
    if (!WEB_PROTOCOLS.has(url.protocol) || url.hostname === 'preview.invalid') {
      return null;
    }
    return url.host || null;
  } catch {
    return null;
  }
}

/**
 * The hosts written as web addresses in the given text (`http(s)://`, `ws(s)://`, protocol-relative
 * `//`, and the backslash and one-slash forms the URL parser reads the same way), in the order
 * they first appear, read with the URL parser: the host only (punycode for a non-ASCII name),
 * never a path or query.
 * It is a reading of the text, not of what the code will do, so an address the code builds at
 * run time is not found.
 */
export function findSourceHosts(sources: Iterable<string | undefined>): string[] {
  const hosts = new Set<string>();
  /* The same address written many times is parsed once. */
  const read = new Set<string>();
  for (const source of sources) {
    if (!source) {
      continue;
    }
    for (const match of source.matchAll(ADDRESS)) {
      if (read.has(match[0])) {
        continue;
      }
      read.add(match[0]);
      const host = hostOf(match[0]);
      if (host) {
        hosts.add(host);
      }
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
