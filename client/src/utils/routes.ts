import { matchPath } from 'react-router-dom';

const matchesRouteStart = (pathname: string, pattern: string) =>
  matchPath({ path: pattern, end: false }, pathname) != null;

export const isArtifactRoute = (pathname: string) =>
  matchesRouteStart(pathname, '/c/*') || matchesRouteStart(pathname, '/share/*');

/**
 * The router's base path, derived the way `routes/index.tsx` derives its
 * `basename` (the `<base href>`, which the server rewrites for a subdirectory
 * deploy), without its trailing slash: '' at the root, '/sub' under '/sub/'.
 */
export const getRouterBasePath = (): string => {
  const href = document.querySelector('base')?.getAttribute('href') || '/';
  let pathname = href;
  try {
    pathname = new URL(href, window.location.origin).pathname;
  } catch {
    pathname = href;
  }
  return pathname.replace(/\/+$/, '');
};

/**
 * The address bar's path relative to the router's base, for comparing the
 * live location with router paths like `/c/new` (#100). A path outside the
 * base is returned unchanged.
 */
export const getRouterRelativePathname = (pathname = window.location.pathname): string => {
  const base = getRouterBasePath();
  if (base === '') {
    return pathname;
  }
  const lowerPath = pathname.toLowerCase();
  const lowerBase = base.toLowerCase();
  if (lowerPath === lowerBase) {
    return '/';
  }
  if (lowerPath.startsWith(`${lowerBase}/`)) {
    return pathname.slice(base.length);
  }
  return pathname;
};
