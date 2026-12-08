const mockWarn = jest.fn();
jest.mock('@librechat/data-schemas', () => ({ logger: { warn: (...args) => mockWarn(...args) } }));

const { getBrandConfig, safeAssetUrl } = require('../brand');

describe('getBrandConfig', () => {
  it('reports the install default theme (MINDSTONE_DEFAULT_THEME, console #154): aviator or classic', () => {
    expect(getBrandConfig({ MINDSTONE_DEFAULT_THEME: 'classic' })).toEqual({
      mindstoneDefaultTheme: 'classic',
    });
    expect(getBrandConfig({ MINDSTONE_DEFAULT_THEME: ' Aviator ' })).toEqual({
      mindstoneDefaultTheme: 'aviator',
    });
    expect(getBrandConfig({ MINDSTONE_DEFAULT_THEME: '' })).toEqual({});
    expect(getBrandConfig({})).toEqual({});
  });

  it('ignores any other MINDSTONE_DEFAULT_THEME, and says so', () => {
    mockWarn.mockClear();
    expect(getBrandConfig({ MINDSTONE_DEFAULT_THEME: 'high-contrast' })).toEqual({});
    expect(getBrandConfig({ MINDSTONE_DEFAULT_THEME: 'brand' })).toEqual({});
    expect(mockWarn.mock.calls.flat().join(' ')).toMatch(
      /MINDSTONE_DEFAULT_THEME must be "aviator" or "classic"/,
    );
  });

  it('maps REACT_APP_THEME_* triplets to color tokens', () => {
    expect(
      getBrandConfig({
        REACT_APP_THEME_ACCENT_PRIMARY: '10 20 30',
        REACT_APP_THEME_LINK: ' 1 2 3 ',
        REACT_APP_THEME_RING_PRIMARY: '255  255\t255',
      }),
    ).toEqual({
      brandTheme: {
        'rgb-accent-primary': '10 20 30',
        'rgb-link': '1 2 3',
        'rgb-ring-primary': '255 255 255',
      },
    });
  });

  it('drops values that are not a 0-255 channel triplet, and says so', () => {
    expect(
      getBrandConfig({
        REACT_APP_THEME_ACCENT_PRIMARY: '#00ff00',
        REACT_APP_THEME_LINK: '1 2 300',
        REACT_APP_THEME_SURFACE_SUBMIT: '1 2',
        REACT_APP_THEME_RING_PRIMARY: '1 2 3; color: red',
      }),
    ).toEqual({});
    expect(mockWarn).toHaveBeenCalledWith(expect.stringContaining('REACT_APP_THEME_LINK'));
  });

  it('ignores other environment variables, and warns about an unprefixed THEME_ name', () => {
    expect(getBrandConfig({ APP_TITLE: 'x', THEME_ACCENT_PRIMARY: '1 2 3' })).toEqual({});
    expect(mockWarn).toHaveBeenCalledWith(
      expect.stringContaining('REACT_APP_THEME_ACCENT_PRIMARY'),
    );
  });

  it.each([
    ['THEME_LOGO', 'BRAND_LOGO_URL'],
    ['THEME_LOGO_URL', 'BRAND_LOGO_URL'],
    ['REACT_APP_THEME_LOGO', 'BRAND_LOGO_URL'],
    ['THEME_FAVICON', 'BRAND_FAVICON_URL'],
    ['REACT_APP_THEME_FAVICON_URL', 'BRAND_FAVICON_URL'],
    ['THEME_NAME', 'APP_TITLE'],
    ['THEME_TITLE', 'APP_TITLE'],
  ])('points %s at %s, the setting that does that job', (key, right) => {
    mockWarn.mockClear();
    expect(getBrandConfig({ [key]: 'https://cdn.example/x.svg' })).toEqual({});
    expect(mockWarn).toHaveBeenCalledWith(expect.stringContaining(`set ${right} instead`));
  });

  it('never reads a guessed logo name as a color, even with a color value', () => {
    expect(getBrandConfig({ REACT_APP_THEME_LOGO: '1 2 3' })).toEqual({});
  });

  it('warns about a rejected logo or favicon URL', () => {
    mockWarn.mockClear();
    getBrandConfig({ BRAND_LOGO_URL: 'http://plain.example/x.svg' });
    expect(mockWarn).toHaveBeenCalledWith(expect.stringContaining('BRAND_LOGO_URL'));
  });

  it.each(['/.//evil.example/x', '/..//evil.example/x', '/a/..//evil.example/x'])(
    'rejects %j, whose resolved path starts with // (another host if resolved again)',
    (bad) => {
      expect(safeAssetUrl(bad)).toBeUndefined();
    },
  );

  it('warns once per distinct problem, not on every request', () => {
    mockWarn.mockClear();
    getBrandConfig({ THEME_ONCE_ONLY: '1 2 3' });
    getBrandConfig({ THEME_ONCE_ONLY: '1 2 3' });
    expect(mockWarn).toHaveBeenCalledTimes(1);
  });

  it('passes https and same-origin logo and favicon URLs', () => {
    expect(
      getBrandConfig({
        BRAND_LOGO_URL: 'https://cdn.example/logo.svg',
        BRAND_LOGO_URL_DARK: '/brand/logo-dark.svg',
        BRAND_FAVICON_URL: '/assets/fav.ico',
      }),
    ).toEqual({
      logoUrl: 'https://cdn.example/logo.svg',
      logoUrlDark: '/brand/logo-dark.svg',
      faviconUrl: '/assets/fav.ico',
    });
    expect(getBrandConfig({ BRAND_LOGO_URL_DARK: 'http://plain.example/dark.svg' })).toEqual({});
    expect(mockWarn).toHaveBeenCalledWith(expect.stringContaining('BRAND_LOGO_URL_DARK'));
  });

  it.each([
    'javascript:alert(1)',
    'http://example/logo.svg',
    '//evil.example/x.svg',
    'data:image/svg+xml,<svg/>',
    ' ',
    '/\\evil.example/x.svg',
    '/\t/evil.example/x.svg',
    '/\n/evil.example/x.svg',
    'https:/\\evil.example',
    'https:evil.example/x.svg',
    '/\u0000x.svg',
    'assets/logo.svg',
  ])('rejects %j, which would not stay https or same-origin', (bad) => {
    expect(safeAssetUrl(bad)).toBeUndefined();
    expect(getBrandConfig({ BRAND_LOGO_URL: bad, BRAND_FAVICON_URL: bad })).toEqual({});
  });

  it('every accepted path resolves to the same origin', () => {
    for (const ok of ['/assets/logo.svg', '/a/b.png?v=2']) {
      expect(new URL(safeAssetUrl(ok), 'https://app.example/').origin).toBe('https://app.example');
    }
  });
});
