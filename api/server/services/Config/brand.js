const { logger } = require('@librechat/data-schemas');

/**
 * Runtime brand settings for the startup config. The client bundle already reads
 * REACT_APP_THEME_* at build time (client/vite.config.ts), which only brands an
 * image built with them. Read here from the server's environment on each
 * /api/config request, the same names brand a stock image from its deployment's
 * env, with no rebuild: the client applies these over the build-time values.
 * The product name is the existing APP_TITLE.
 *
 * - REACT_APP_THEME_<TOKEN>=R G B: a color token (for example
 *   REACT_APP_THEME_ACCENT_PRIMARY -> rgb-accent-primary). Only three integers
 *   from 0 to 255 separated by whitespace are passed on; anything else is
 *   dropped, with a warning in the server log.
 * - BRAND_LOGO_URL, BRAND_LOGO_URL_DARK, BRAND_FAVICON_URL: an https URL or a path on this server
 *   (one that starts with "/" and resolves to the same origin). Anything else,
 *   including any backslash or control character, is dropped with a warning.
 */
const THEME_ENV = /^REACT_APP_THEME_([A-Z0-9_]+)$/;
const UNPREFIXED_THEME_ENV = /^THEME_[A-Z0-9_]+$/;
/** Theme-style names someone may guess for the settings that are not colors. */
const NON_COLOR_HINTS = [
  [/^(REACT_APP_)?THEME_LOGO/, 'BRAND_LOGO_URL'],
  [/^(REACT_APP_)?THEME_FAVICON/, 'BRAND_FAVICON_URL'],
  [/^(REACT_APP_)?THEME_(NAME|TITLE|APP_TITLE)$/, 'APP_TITLE'],
];
const TRIPLET = /^(\d{1,3})\s+(\d{1,3})\s+(\d{1,3})$/;
const SAME_ORIGIN_BASE = 'https://same-origin.invalid';

/** A backslash or an ASCII control character, which browsers rewrite or strip inside a URL. */
function hasUnsafeUrlChar(url) {
  for (let i = 0; i < url.length; i++) {
    const code = url.charCodeAt(i);
    if (code === 0x5c || code < 0x20 || code === 0x7f) {
      return true;
    }
  }
  return false;
}

/** Each distinct warning is logged once per process, not on every request. */
const warned = new Set();
function warnOnce(message) {
  if (!warned.has(message)) {
    warned.add(message);
    logger.warn(`[brand] ${message}`);
  }
}

/**
 * @param {string | undefined} value
 * @returns {string | undefined} the triplet with single spaces, or undefined
 */
function normalizeTriplet(value) {
  const match = typeof value === 'string' ? TRIPLET.exec(value.trim()) : null;
  if (!match || !match.slice(1).every((part) => Number(part) <= 255)) {
    return undefined;
  }
  return match.slice(1).map(Number).join(' ');
}

/** @param {string | undefined} value */
function safeAssetUrl(value) {
  if (typeof value !== 'string') {
    return undefined;
  }
  const url = value.trim();
  if (!url || hasUnsafeUrlChar(url)) {
    return undefined;
  }
  let parsed;
  try {
    parsed = new URL(url, SAME_ORIGIN_BASE);
  } catch {
    return undefined;
  }
  if (url.startsWith('/')) {
    // A path that resolves to "//..." would read as another host wherever it is resolved again.
    return parsed.origin === SAME_ORIGIN_BASE && !parsed.pathname.startsWith('//')
      ? url
      : undefined;
  }
  return /^https:\/\//i.test(url) && parsed.protocol === 'https:' ? url : undefined;
}

/**
 * @param {Record<string, string | undefined>} [env]
 * @returns {{ brandTheme?: Record<string, string>, logoUrl?: string, logoUrlDark?: string, faviconUrl?: string, mindstoneDefaultTheme?: 'aviator' | 'classic' }}
 */
function getBrandConfig(env = process.env) {
  const brandTheme = {};
  for (const [key, value] of Object.entries(env)) {
    const hint = NON_COLOR_HINTS.find(([pattern]) => pattern.test(key));
    if (hint) {
      warnOnce(`${key} is not a brand setting; set ${hint[1]} instead`);
      continue;
    }
    const match = THEME_ENV.exec(key);
    if (match) {
      const triplet = normalizeTriplet(value);
      if (triplet) {
        brandTheme[`rgb-${match[1].toLowerCase().replace(/_/g, '-')}`] = triplet;
      } else {
        warnOnce(`${key} is not three 0-255 numbers ("R G B"), so it is ignored`);
      }
    } else if (UNPREFIXED_THEME_ENV.test(key)) {
      warnOnce(`${key} is not a brand setting; theme colors are named REACT_APP_${key}`);
    }
  }
  const result = {};
  if (Object.keys(brandTheme).length > 0) {
    result.brandTheme = brandTheme;
  }
  for (const [key, field] of [
    ['BRAND_LOGO_URL', 'logoUrl'],
    ['BRAND_LOGO_URL_DARK', 'logoUrlDark'],
    ['BRAND_FAVICON_URL', 'faviconUrl'],
  ]) {
    if (env[key] === undefined || env[key] === '') {
      continue;
    }
    const url = safeAssetUrl(env[key]);
    if (url) {
      result[field] = url;
    } else {
      warnOnce(`${key} must be an https URL or a path on this server starting with "/"; ignored`);
    }
  }
  // The install's default named theme (console #154): Aviator unless set. A brand, where set, is the
  // default anyway; this decides for installs without one.
  const defaultTheme = env.MINDSTONE_DEFAULT_THEME;
  if (defaultTheme !== undefined && defaultTheme !== '') {
    const normalized = defaultTheme.trim().toLowerCase();
    if (normalized === 'aviator' || normalized === 'classic') {
      result.mindstoneDefaultTheme = normalized;
    } else {
      warnOnce(
        'MINDSTONE_DEFAULT_THEME must be "aviator" or "classic"; ignored, so the default is Aviator',
      );
    }
  }
  return result;
}

module.exports = { getBrandConfig, safeAssetUrl };
