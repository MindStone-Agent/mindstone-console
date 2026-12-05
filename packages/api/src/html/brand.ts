import fs from 'fs';
import path from 'path';

const HTML_TEXT_ENTITIES: Readonly<Record<string, string>> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
};

const TITLE_TAG = /<title>[^<]*<\/title>/i;

/**
 * Serves the shell with the deployment's product name (`APP_TITLE`) as its
 * `<title>`, so the tab doesn't read the build's default name until the
 * startup config arrives and then change. An empty or missing title leaves
 * the shell as it was built.
 */
export const injectAppTitle = (html: string, appTitle?: string | null): string => {
  const title = appTitle?.trim();
  if (!title) {
    return html;
  }
  const text = title.replace(/[&<>]/g, (character) => HTML_TEXT_ENTITIES[character]);
  return html.replace(TITLE_TAG, () => `<title>${text}</title>`);
};

/** The brand settings that name an image, as the startup config carries them. */
export interface BrandAssetUrls {
  logoUrl?: string;
  logoUrlDark?: string;
  faviconUrl?: string;
}

/**
 * Whether a same-origin path is a file one of the static roots serves (each
 * root is mounted at "/", as `staticCache` mounts them).
 */
export const createStaticAssetCheck =
  (roots: string[]) =>
  (urlPath: string): boolean => {
    let pathname: string;
    try {
      pathname = decodeURIComponent(new URL(urlPath, 'https://same-origin.invalid').pathname);
    } catch {
      return false;
    }
    return roots.some((root) => {
      const base = path.resolve(root);
      const file = path.resolve(base, `.${pathname}`);
      if (file !== base && !file.startsWith(`${base}${path.sep}`)) {
        return false;
      }
      try {
        return fs.statSync(file).isFile();
      } catch {
        return false;
      }
    });
  };

/**
 * Drops a logo or favicon that is a path on this server with no file behind
 * it, so the page keeps its built-in image instead of requesting one that
 * 404s. An https URL is passed on unchecked. `onMissing` hears each one dropped.
 */
export const dropMissingBrandAssets = <T extends BrandAssetUrls>(
  brand: T,
  assetExists: (urlPath: string) => boolean,
  onMissing?: (field: keyof BrandAssetUrls, url: string) => void,
): T => {
  const result = { ...brand };
  for (const field of ['logoUrl', 'logoUrlDark', 'faviconUrl'] as const) {
    const url = result[field];
    if (typeof url === 'string' && url.startsWith('/') && !assetExists(url)) {
      delete result[field];
      onMissing?.(field, url);
    }
  }
  return result;
};

/**
 * The startup config's filter for brand images: drops each logo or favicon
 * path with no file under `roots`, and reports each one once per process.
 * Each path is looked up once; a file added later is picked up on restart,
 * which is also when a changed brand setting takes effect.
 */
export const createBrandAssetFilter = ({
  roots,
  warn,
}: {
  roots: string[];
  warn: (message: string) => void;
}) => {
  const check = createStaticAssetCheck(roots);
  /** One look per path: the brand settings come from the environment, so they hold until a restart. */
  const known = new Map<string, boolean>();
  const assetExists = (urlPath: string): boolean => {
    let exists = known.get(urlPath);
    if (exists === undefined) {
      exists = check(urlPath);
      known.set(urlPath, exists);
    }
    return exists;
  };
  const reported = new Set<string>();
  const onMissing = (field: keyof BrandAssetUrls, url: string) => {
    if (reported.has(url)) {
      return;
    }
    reported.add(url);
    warn(`[brand] ${field} ${url} is not a file this server has; the built-in image is used`);
  };
  return <T extends BrandAssetUrls>(brand: T): T =>
    dropMissingBrandAssets(brand, assetExists, onMissing);
};
