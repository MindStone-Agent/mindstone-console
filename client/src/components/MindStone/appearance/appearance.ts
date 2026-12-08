/**
 * Named themes and a separate light/dark mode (console #154). A person picks a Theme (Aviator,
 * MindStone Classic, High contrast, or the deployment's brand where it has one) and a Mode (Light,
 * Dark, Match system). This module is the pure part: defaults, reading what's stored (including the
 * single setting it replaces), and how a choice maps onto the ThemeProvider's appearance strings.
 */

export const THEMES = ['aviator', 'classic', 'high-contrast', 'brand'] as const;
export const MODES = ['light', 'dark', 'system'] as const;
export type ThemeChoice = (typeof THEMES)[number];
export type ModeChoice = (typeof MODES)[number];

/** Where the choice is kept in the browser, for the sign-in page and the first paint. */
export const THEME_STORAGE_KEY = 'ms-theme';
export const MODE_STORAGE_KEY = 'ms-theme-mode';
/** The signed-in account whose choice this browser holds, so it never fills another account's. */
export const ACCOUNT_STORAGE_KEY = 'ms-theme-account';
/** The choices changed here and not yet saved, and the account they were made under (null: signed out). */
export const PENDING_STORAGE_KEY = 'ms-theme-pending';

export type AppearanceField = 'theme' | 'mode';
export type Pending = { account: string | null; fields: AppearanceField[] };

/** The stored pending record, or none. Anything malformed counts as none. */
export function readPending(raw: string | null): Pending {
  try {
    const value = raw ? JSON.parse(raw) : null;
    const fields = Array.isArray(value?.fields)
      ? value.fields.filter((f: unknown): f is AppearanceField => f === 'theme' || f === 'mode')
      : [];
    const account = typeof value?.account === 'string' ? value.account : null;
    return { account, fields: [...new Set<AppearanceField>(fields)] };
  } catch {
    return { account: null, fields: [] };
  }
}
/** The ThemeProvider's own key: the single list this replaces, read once to carry a choice over. */
export const LEGACY_STORAGE_KEY = 'color-theme';
/** The OS asking for more contrast, as packages/client's ThemeProvider reads it (Windows Contrast Themes too). */
export const CONTRAST_QUERIES = [
  '(prefers-contrast: more)',
  '(prefers-contrast: custom)',
  '(forced-colors: active)',
] as const;

export const isThemeChoice = (value: unknown): value is ThemeChoice =>
  typeof value === 'string' && (THEMES as readonly string[]).includes(value);
export const isModeChoice = (value: unknown): value is ModeChoice =>
  typeof value === 'string' && (MODES as readonly string[]).includes(value);

export type Appearance = { theme: ThemeChoice; mode: ModeChoice };

export type DeploymentAppearance = {
  /** A runtime or build-time brand is set (REACT_APP_THEME_*), so "brand" is a theme here. */
  brandAvailable: boolean;
  /** The install default from MINDSTONE_DEFAULT_THEME, as the startup config reports it. */
  defaultTheme?: string;
};

/**
 * The theme a person gets before choosing: the deployment's brand where it has one, so a branded
 * customer install keeps its colors; otherwise the install default; otherwise Aviator.
 */
export function installDefaultTheme({
  brandAvailable,
  defaultTheme,
}: DeploymentAppearance): ThemeChoice {
  if (brandAvailable) return 'brand';
  return defaultTheme === 'classic' ? 'classic' : 'aviator';
}

/**
 * The theme in effect: a stored "brand" with no brand set any more falls back to the default. With no
 * Theme chosen, an OS request for more contrast gives High contrast, in any Mode, so someone who
 * turned it on gets the accessible palette without finding this setting first.
 */
export function effectiveTheme(
  choice: ThemeChoice | undefined,
  deployment: DeploymentAppearance,
  osWantsContrast = false,
): ThemeChoice {
  if (!choice && osWantsContrast) return 'high-contrast';
  if (!choice) return installDefaultTheme(deployment);
  if (choice === 'brand' && !deployment.brandAvailable) return installDefaultTheme(deployment);
  return choice;
}

/**
 * The single list this replaces (system, light, dark, high-contrast-light, high-contrast-dark),
 * carried over so nobody's look changes on upgrade.
 */
export function fromLegacy(value: string | null | undefined): Partial<Appearance> {
  switch (value) {
    case 'high-contrast-light':
      return { theme: 'high-contrast', mode: 'light' };
    case 'high-contrast-dark':
      return { theme: 'high-contrast', mode: 'dark' };
    case 'light':
    case 'dark':
    case 'system':
      return { mode: value };
    default:
      return {};
  }
}

/**
 * What the browser has stored: the new keys, or, only when neither is there yet, the old single
 * setting (the provider then writes the new keys, so it is read once). The ThemeProvider keeps writing
 * the old key with per-scheme values, which must never be read back as a choice. Unknown values are
 * ignored.
 */
export function readStored(get: (key: string) => string | null): Partial<Appearance> {
  const theme = get(THEME_STORAGE_KEY);
  const mode = get(MODE_STORAGE_KEY);
  if (theme !== null || mode !== null) {
    return {
      theme: isThemeChoice(theme) ? theme : undefined,
      mode: isModeChoice(mode) ? mode : undefined,
    };
  }
  return fromLegacy(get(LEGACY_STORAGE_KEY));
}

/**
 * The ThemeProvider appearance for a choice. High contrast is its own provider mode per scheme. For
 * the other themes, Match system goes through as the ThemeProvider's own "system" (which follows the
 * OS scheme, and is what the first paint in index.html reads), except while the OS asks for more
 * contrast: the ThemeProvider's "system" would then switch to high contrast whatever Theme was chosen,
 * so the scheme is resolved here instead.
 */
export function providerAppearance(
  theme: ThemeChoice,
  mode: ModeChoice,
  prefersDark: boolean,
  osWantsContrast = false,
): string {
  const dark = mode === 'dark' || (mode === 'system' && prefersDark);
  if (theme === 'high-contrast') {
    return dark ? 'high-contrast-dark' : 'high-contrast-light';
  }
  if (mode === 'system' && !osWantsContrast) {
    return 'system';
  }
  return dark ? 'dark' : 'light';
}
