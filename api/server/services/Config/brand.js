/**
 * Runtime brand settings for the startup config. The client bundle already reads
 * REACT_APP_THEME_* at build time (client/vite.config.ts), which only brands an
 * image built with them. Read here from the server's environment at startup, the
 * same names brand a stock image from its deployment's env, with no rebuild:
 * the client applies these over the build-time values.
 *
 * - REACT_APP_THEME_<TOKEN>=R G B: a color token (for example
 *   REACT_APP_THEME_ACCENT_PRIMARY -> rgb-accent-primary). Only a bare channel
 *   triplet of three integers from 0 to 255 is passed on; anything else is dropped.
 * - BRAND_LOGO_URL, BRAND_FAVICON_URL: an https URL or a same-origin path
 *   starting with a single "/". Anything else is dropped.
 */
const THEME_ENV = /^REACT_APP_THEME_([A-Z0-9_]+)$/;
const TRIPLET = /^(\d{1,3}) (\d{1,3}) (\d{1,3})$/;

/** @param {string | undefined} value */
function isTriplet(value) {
  const match = typeof value === 'string' ? TRIPLET.exec(value.trim()) : null;
  return !!match && match.slice(1).every((part) => Number(part) <= 255);
}

/** @param {string | undefined} value */
function safeAssetUrl(value) {
  if (typeof value !== 'string' || !value.trim()) {
    return undefined;
  }
  const url = value.trim();
  if (url.startsWith('/') && !url.startsWith('//')) {
    return url;
  }
  try {
    return new URL(url).protocol === 'https:' ? url : undefined;
  } catch {
    return undefined;
  }
}

/**
 * @param {Record<string, string | undefined>} [env]
 * @returns {{ brandTheme?: Record<string, string>, logoUrl?: string, faviconUrl?: string }}
 */
function getBrandConfig(env = process.env) {
  const brandTheme = {};
  for (const [key, value] of Object.entries(env)) {
    const match = THEME_ENV.exec(key);
    if (match && isTriplet(value)) {
      brandTheme[`rgb-${match[1].toLowerCase().replace(/_/g, '-')}`] = value.trim();
    }
  }
  const result = {};
  if (Object.keys(brandTheme).length > 0) {
    result.brandTheme = brandTheme;
  }
  const logoUrl = safeAssetUrl(env.BRAND_LOGO_URL);
  if (logoUrl) {
    result.logoUrl = logoUrl;
  }
  const faviconUrl = safeAssetUrl(env.BRAND_FAVICON_URL);
  if (faviconUrl) {
    result.faviconUrl = faviconUrl;
  }
  return result;
}

module.exports = { getBrandConfig };
