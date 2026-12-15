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

/** An `http://` or `https://` address, also with its slashes escaped as in a JS string. */
const ADDRESS = /https?:(?:\/\/|\\\/\\\/)[^\s"'`<>()\\]+/gi;

function hostOf(address: string): string | null {
  try {
    const url = new URL(address.replace(/\\\//g, '/'));
    if (url.protocol !== 'http:' && url.protocol !== 'https:') {
      return null;
    }
    return url.host || null;
  } catch {
    return null;
  }
}

/**
 * The hosts written as http(s) addresses in the given text, in the order they first appear, read
 * with the URL parser: the host only (punycode for a non-ASCII name), never a path or query.
 * It is a reading of the text, not of what the code will do, so an address the code builds at
 * run time is not found.
 */
export function findSourceHosts(sources: Iterable<string | undefined>): string[] {
  const hosts = new Set<string>();
  for (const source of sources) {
    if (!source) {
      continue;
    }
    for (const match of source.matchAll(ADDRESS)) {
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
