import { getRouterBasePath, getRouterRelativePathname } from '../routes';

/** #100: live address bar paths compared with router paths under a base. */
describe('router base path helpers', () => {
  const setBase = (href: string | null) => {
    document.querySelector('base')?.remove();
    if (href != null) {
      const el = document.createElement('base');
      el.setAttribute('href', href);
      document.head.appendChild(el);
    }
  };

  afterEach(() => setBase(null));

  it('is a no-op at the root', () => {
    setBase(null);
    expect(getRouterBasePath()).toBe('');
    expect(getRouterRelativePathname('/c/new')).toBe('/c/new');
    setBase('/');
    expect(getRouterRelativePathname('/c/new')).toBe('/c/new');
  });

  it('strips a subdirectory base, with or without its trailing slash', () => {
    setBase('/sub/');
    expect(getRouterBasePath()).toBe('/sub');
    expect(getRouterRelativePathname('/sub/c/new')).toBe('/c/new');
    expect(getRouterRelativePathname('/sub')).toBe('/');
    setBase('/sub');
    expect(getRouterRelativePathname('/sub/c/abc')).toBe('/c/abc');
  });

  it('accepts an absolute base href and matches the base case-insensitively', () => {
    setBase(`${window.location.origin}/Sub/`);
    expect(getRouterBasePath()).toBe('/Sub');
    expect(getRouterRelativePathname('/sub/c/new')).toBe('/c/new');
  });

  it('leaves a path outside the base, or one that only shares a prefix, unchanged', () => {
    setBase('/sub/');
    expect(getRouterRelativePathname('/c/new')).toBe('/c/new');
    expect(getRouterRelativePathname('/subway/c/new')).toBe('/subway/c/new');
  });
});
