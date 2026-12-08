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
/** The ThemeProvider's own key: the single list this replaces, read once to carry a choice over. */
export const LEGACY_STORAGE_KEY = 'color-theme';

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
 * customer install keeps its colours; otherwise the install default; otherwise Aviator.
 */
export function installDefaultTheme({
  brandAvailable,
  defaultTheme,
}: DeploymentAppearance): ThemeChoice {
  if (brandAvailable) return 'brand';
  return defaultTheme === 'classic' ? 'classic' : 'aviator';
}

/** The theme in effect: a stored "brand" with no brand set any more falls back to the default. */
export function effectiveTheme(
  choice: ThemeChoice | undefined,
  deployment: DeploymentAppearance,
): ThemeChoice {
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

/** What the browser has stored: the new keys, else the old single setting. Unknown values are ignored. */
export function readStored(get: (key: string) => string | null): Partial<Appearance> {
  const theme = get(THEME_STORAGE_KEY);
  const mode = get(MODE_STORAGE_KEY);
  const legacy = fromLegacy(get(LEGACY_STORAGE_KEY));
  return {
    theme: isThemeChoice(theme) ? theme : legacy.theme,
    mode: isModeChoice(mode) ? mode : legacy.mode,
  };
}

/**
 * The ThemeProvider appearance for a choice. High contrast is its own provider mode per scheme, so
 * with Match system it follows the OS scheme (the caller passes it and listens for changes).
 */
export function providerAppearance(
  theme: ThemeChoice,
  mode: ModeChoice,
  prefersDark: boolean,
): string {
  if (theme === 'high-contrast') {
    const dark = mode === 'dark' || (mode === 'system' && prefersDark);
    return dark ? 'high-contrast-dark' : 'high-contrast-light';
  }
  return mode;
}
