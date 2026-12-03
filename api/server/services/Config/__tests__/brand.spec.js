const mockWarn = jest.fn();
jest.mock('@librechat/data-schemas', () => ({ logger: { warn: (...args) => mockWarn(...args) } }));

const { getBrandConfig, safeAssetUrl } = require('../brand');

describe('getBrandConfig', () => {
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
        BRAND_FAVICON_URL: '/assets/fav.ico',
      }),
    ).toEqual({
      logoUrl: 'https://cdn.example/logo.svg',
      faviconUrl: '/assets/fav.ico',
    });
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
