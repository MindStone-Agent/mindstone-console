const { getBrandConfig } = require('../brand');

describe('getBrandConfig', () => {
  it('maps REACT_APP_THEME_* triplets to color tokens', () => {
    expect(
      getBrandConfig({
        REACT_APP_THEME_ACCENT_PRIMARY: '10 20 30',
        REACT_APP_THEME_LINK: ' 1 2 3 ',
        REACT_APP_THEME_RING_PRIMARY: '255 255 255',
      }),
    ).toEqual({
      brandTheme: {
        'rgb-accent-primary': '10 20 30',
        'rgb-link': '1 2 3',
        'rgb-ring-primary': '255 255 255',
      },
    });
  });

  it('drops values that are not a 0-255 channel triplet', () => {
    expect(
      getBrandConfig({
        REACT_APP_THEME_ACCENT_PRIMARY: '#00ff00',
        REACT_APP_THEME_LINK: '1 2 300',
        REACT_APP_THEME_SURFACE_SUBMIT: '1 2',
        REACT_APP_THEME_RING_PRIMARY: '1 2 3; color: red',
      }),
    ).toEqual({});
  });

  it('ignores other environment variables', () => {
    expect(getBrandConfig({ APP_TITLE: 'x', THEME_ACCENT_PRIMARY: '1 2 3' })).toEqual({});
  });

  it('passes https and same-origin logo and favicon URLs only', () => {
    expect(
      getBrandConfig({
        BRAND_LOGO_URL: 'https://cdn.example/logo.svg',
        BRAND_FAVICON_URL: '/assets/fav.ico',
      }),
    ).toEqual({
      logoUrl: 'https://cdn.example/logo.svg',
      faviconUrl: '/assets/fav.ico',
    });
    for (const bad of [
      'javascript:alert(1)',
      'http://example/logo.svg',
      '//evil.example/x.svg',
      'data:image/svg+xml,<svg/>',
      ' ',
    ]) {
      expect(getBrandConfig({ BRAND_LOGO_URL: bad, BRAND_FAVICON_URL: bad })).toEqual({});
    }
  });
});
