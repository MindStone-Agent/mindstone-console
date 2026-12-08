import {
  effectiveTheme,
  fromLegacy,
  installDefaultTheme,
  providerAppearance,
  readStored,
} from '../appearance';

describe('install default (console #154)', () => {
  it('is Aviator, matching today, unless the install sets Classic', () => {
    expect(installDefaultTheme({ brandAvailable: false })).toBe('aviator');
    expect(installDefaultTheme({ brandAvailable: false, defaultTheme: 'classic' })).toBe('classic');
    expect(installDefaultTheme({ brandAvailable: false, defaultTheme: 'nonsense' })).toBe(
      'aviator',
    );
  });

  it("is the deployment's brand where one is set, so a branded install keeps its colors", () => {
    expect(installDefaultTheme({ brandAvailable: true, defaultTheme: 'classic' })).toBe('brand');
  });
});

describe('effective theme', () => {
  it("is the person's choice when there is one", () => {
    expect(effectiveTheme('classic', { brandAvailable: true })).toBe('classic');
    expect(effectiveTheme('high-contrast', { brandAvailable: false })).toBe('high-contrast');
  });

  it('a stored brand with no brand set any more falls back to the install default', () => {
    expect(effectiveTheme('brand', { brandAvailable: false })).toBe('aviator');
    expect(effectiveTheme('brand', { brandAvailable: false, defaultTheme: 'classic' })).toBe(
      'classic',
    );
  });

  it('no choice yet is the install default', () => {
    expect(effectiveTheme(undefined, { brandAvailable: false, defaultTheme: 'classic' })).toBe(
      'classic',
    );
  });
});

describe('carrying over the single Theme list it replaces', () => {
  it('maps each old value to Theme and Mode, so nobody’s look changes on upgrade', () => {
    expect(fromLegacy('high-contrast-light')).toEqual({ theme: 'high-contrast', mode: 'light' });
    expect(fromLegacy('high-contrast-dark')).toEqual({ theme: 'high-contrast', mode: 'dark' });
    // An explicit scheme was Aviator and never followed the OS contrast setting, so it stays that way.
    expect(fromLegacy('dark')).toEqual({ theme: 'aviator', mode: 'dark' });
    expect(fromLegacy('light')).toEqual({ theme: 'aviator', mode: 'light' });
    expect(fromLegacy('system')).toEqual({ mode: 'system' });
    expect(fromLegacy('purple')).toEqual({});
    expect(fromLegacy(null)).toEqual({});
  });

  it('prefers the new keys, falls back to the old one, and ignores unknown values', () => {
    const store = (values: Record<string, string>) => (key: string) => values[key] ?? null;
    expect(
      readStored(store({ 'ms-theme': 'classic', 'ms-theme-mode': 'dark', 'color-theme': 'light' })),
    ).toEqual({
      theme: 'classic',
      mode: 'dark',
    });
    expect(readStored(store({ 'color-theme': 'high-contrast-dark' }))).toEqual({
      theme: 'high-contrast',
      mode: 'dark',
    });
    expect(readStored(store({ 'ms-theme': 'neon', 'ms-theme-mode': 'dusk' }))).toEqual({
      theme: undefined,
      mode: undefined,
    }); // Once either new key is written, the old one (which the ThemeProvider keeps rewriting) is ignored.
    expect(
      readStored(store({ 'ms-theme': 'classic', 'color-theme': 'high-contrast-dark' })),
    ).toEqual({
      theme: 'classic',
      mode: undefined,
    });
  });
});

describe("the ThemeProvider's appearance for a choice", () => {
  it('passes Match system on for the color themes, and resolves it while the OS asks for more contrast', () => {
    for (const theme of ['aviator', 'classic', 'brand'] as const) {
      expect(providerAppearance(theme, 'light', true)).toBe('light');
      expect(providerAppearance(theme, 'dark', false)).toBe('dark');
      expect(providerAppearance(theme, 'system', true)).toBe('system');
      // The ThemeProvider's own "system" would turn this into high contrast.
      expect(providerAppearance(theme, 'system', true, true)).toBe('dark');
      expect(providerAppearance(theme, 'system', false, true)).toBe('light');
      expect(providerAppearance(theme, 'dark', false, true)).toBe('dark');
    }
  });

  it('gives High contrast its own per-scheme mode, following the OS with Match system', () => {
    expect(providerAppearance('high-contrast', 'light', true)).toBe('high-contrast-light');
    expect(providerAppearance('high-contrast', 'dark', false)).toBe('high-contrast-dark');
    expect(providerAppearance('high-contrast', 'system', true)).toBe('high-contrast-dark');
    expect(providerAppearance('high-contrast', 'system', false)).toBe('high-contrast-light');
  });
});
