import { act, render, screen } from '@testing-library/react';
import { AppearanceProvider, useAppearance } from '../AppearanceProvider';

const mockSetTheme = jest.fn();
jest.mock('@librechat/client', () => ({
  ...jest.requireActual('@librechat/client'),
  useTheme: () => ({ setTheme: mockSetTheme }),
}));
let mockStartup: Record<string, unknown> | undefined = {};
jest.mock('~/data-provider', () => ({
  useGetStartupConfig: () => ({ data: mockStartup }),
}));

/** A matchMedia whose dark-scheme and more-contrast answers the test can flip, firing listeners. */
let darkListeners: Array<() => void> = [];
let contrastListeners: Array<() => void> = [];
let prefersDark = false;
let prefersContrast = false;
beforeAll(() => {
  Object.defineProperty(window, 'matchMedia', {
    writable: true,
    value: (query: string) => ({
      get matches() {
        if (query.includes('color-scheme: dark')) return prefersDark;
        if (query.includes('prefers-contrast: more')) return prefersContrast;
        return false;
      },
      media: query,
      addEventListener: (_: string, fn: () => void) => {
        if (query.includes('color-scheme: dark')) darkListeners.push(fn);
        if (query.includes('prefers-contrast: more')) contrastListeners.push(fn);
      },
      removeEventListener: (_: string, fn: () => void) => {
        darkListeners = darkListeners.filter((l) => l !== fn);
        contrastListeners = contrastListeners.filter((l) => l !== fn);
      },
    }),
  });
});

let api: ReturnType<typeof useAppearance>;
function Probe() {
  api = useAppearance();
  return <span data-testid="state">{`${api.theme}/${api.mode}`}</span>;
}
const mount = (buildBrand = false) =>
  render(
    <AppearanceProvider buildBrand={buildBrand}>
      <Probe />
    </AppearanceProvider>,
  );

beforeEach(() => {
  localStorage.clear();
  document.documentElement.removeAttribute('data-ms-theme');
  mockSetTheme.mockClear();
  mockStartup = {};
  prefersDark = false;
  prefersContrast = false;
  darkListeners = [];
  contrastListeners = [];
});

describe('AppearanceProvider (console #154)', () => {
  it('with nothing chosen: Aviator and Match system, applied to <html> and the ThemeProvider', () => {
    mount();
    expect(screen.getByTestId('state')).toHaveTextContent('aviator/system');
    expect(document.documentElement.getAttribute('data-ms-theme')).toBe('aviator');
    expect(mockSetTheme).toHaveBeenLastCalledWith('system');
  });

  it("with the OS asking for more contrast, a chosen Theme's Match system is resolved here and follows the OS scheme", () => {
    prefersContrast = true;
    localStorage.setItem('ms-theme', 'classic');
    mount();
    expect(api.theme).toBe('classic');
    expect(mockSetTheme).toHaveBeenLastCalledWith('light');
    act(() => {
      prefersDark = true;
      darkListeners.forEach((fn) => fn());
    });
    expect(mockSetTheme).toHaveBeenLastCalledWith('dark');
  });

  it('the OS asking for more contrast gives High contrast only with no Theme chosen and Match system', () => {
    prefersContrast = true;
    const first = mount();
    expect(api.theme).toBe('high-contrast');
    expect(mockSetTheme).toHaveBeenLastCalledWith('high-contrast-light');
    first.unmount();

    localStorage.setItem('ms-theme', 'classic');
    const chosen = mount();
    expect(api.theme).toBe('classic');
    expect(mockSetTheme).toHaveBeenLastCalledWith('light');
    chosen.unmount();

    localStorage.clear();
    localStorage.setItem('ms-theme-mode', 'dark');
    mount();
    expect(api.theme).toBe('aviator');
    expect(mockSetTheme).toHaveBeenLastCalledWith('dark');
  });

  it('picking a Color mode while the OS shows High contrast keeps High contrast, as their Theme', () => {
    prefersContrast = true;
    mount();
    expect(api.theme).toBe('high-contrast');
    act(() => api.setAppearance({ mode: 'dark' }));
    expect(api.theme).toBe('high-contrast');
    expect(api.chosen).toBe(true);
    expect(mockSetTheme).toHaveBeenLastCalledWith('high-contrast-dark');
    expect(localStorage.getItem('ms-theme')).toBe('high-contrast');
    expect(api.lastChange.fields.sort()).toEqual(['mode', 'theme']);
  });

  it('notes what the person changes while signed out, once; changes while signed in are not noted', () => {
    mount();
    act(() => api.setAppearance({ theme: 'classic' }));
    act(() => api.setAppearance({ mode: 'dark' }));
    expect(api.takeSignedOutChanges().sort()).toEqual(['mode', 'theme']);
    expect(api.takeSignedOutChanges()).toEqual([]);
    act(() => api.setSignedIn(true));
    act(() => api.setAppearance({ theme: 'aviator' }));
    expect(api.takeSignedOutChanges()).toEqual([]);
    expect(api.lastChange.fields).toEqual(['theme']);
  });

  it('a value from the server is applied without counting as a change, or being noted', () => {
    mount();
    const before = api.lastChange.seq;
    act(() => api.setAppearance({ theme: 'classic' }, 'server'));
    expect(api.theme).toBe('classic');
    expect(api.lastChange.seq).toBe(before);
    expect(api.takeSignedOutChanges()).toEqual([]);
  });

  it('nothing about a change is kept in storage except the choice itself', () => {
    mount();
    act(() => api.setAppearance({ theme: 'classic' }));
    expect(Object.keys(localStorage).sort()).toEqual(['ms-theme', 'ms-theme-mode']);
  });

  it('an explicit Light or Dark from the old setting keeps its look on an OS that asks for more contrast', () => {
    prefersContrast = true;
    localStorage.setItem('color-theme', 'dark');
    mount();
    expect(api.theme).toBe('aviator');
    expect(api.mode).toBe('dark');
    expect(api.chosen).toBe(false);
    expect(mockSetTheme).toHaveBeenLastCalledWith('dark');
    expect(localStorage.getItem('ms-theme')).toBeNull();
  });

  it('on a branded install, an explicit Light from the old setting keeps the brand', () => {
    mockStartup = { brandTheme: { 'rgb-accent-primary': '1 2 3' }, appTitle: 'Acme' };
    localStorage.setItem('color-theme', 'light');
    mount();
    expect(api.theme).toBe('brand');
    expect(api.mode).toBe('light');
  });

  it('follows the OS contrast setting as it changes, with nothing chosen', () => {
    mount();
    expect(api.theme).toBe('aviator');
    act(() => {
      prefersContrast = true;
      contrastListeners.forEach((fn) => fn());
    });
    expect(api.theme).toBe('high-contrast');
    expect(document.documentElement.getAttribute('data-ms-theme')).toBe('high-contrast');
  });

  it("reads the old single setting once: the ThemeProvider's later writes to it never become a choice", () => {
    localStorage.setItem('color-theme', 'dark');
    const first = mount();
    expect(api.mode).toBe('dark');
    expect(localStorage.getItem('ms-theme-mode')).toBe('dark');
    first.unmount();
    localStorage.setItem('color-theme', 'high-contrast-light');
    mount();
    expect(api.theme).toBe('aviator');
    expect(api.mode).toBe('dark');
  });

  it('High contrast picked without touching Mode stays Match system after a reload', () => {
    // The ThemeProvider wrote its per-scheme value to the old key; Mode was never set.
    localStorage.setItem('ms-theme', 'high-contrast');
    localStorage.setItem('color-theme', 'high-contrast-dark');
    mount();
    expect(api.mode).toBe('system');
  });

  it('the install default from the startup config applies before a choice', () => {
    mockStartup = { mindstoneDefaultTheme: 'classic' };
    mount();
    expect(screen.getByTestId('state')).toHaveTextContent('classic/system');
    expect(document.documentElement.getAttribute('data-ms-theme')).toBe('classic');
  });

  it("a runtime brand is the default where one is set, and is offered by the deployment's name", () => {
    mockStartup = { brandTheme: { 'rgb-accent-primary': '1 2 3' }, appTitle: 'Acme Console' };
    mount();
    expect(api.theme).toBe('brand');
    expect(api.brandAvailable).toBe(true);
    expect(api.brandName).toBe('Acme Console');
  });

  it('a build-time brand counts as a brand too', () => {
    mount(true);
    expect(api.theme).toBe('brand');
  });

  it('a choice is applied, kept in the browser, and counted as the person’s own change', () => {
    mount();
    act(() => api.setAppearance({ theme: 'classic', mode: 'dark' }));
    expect(screen.getByTestId('state')).toHaveTextContent('classic/dark');
    expect(document.documentElement.getAttribute('data-ms-theme')).toBe('classic');
    expect(mockSetTheme).toHaveBeenLastCalledWith('dark');
    expect(localStorage.getItem('ms-theme')).toBe('classic');
    expect(localStorage.getItem('ms-theme-mode')).toBe('dark');
    expect(api.lastChange).toEqual({ seq: 1, fields: ['theme', 'mode'] });
    expect(api.chosen).toBe(true);
  });

  it('carries over the old single setting on first load', () => {
    localStorage.setItem('color-theme', 'high-contrast-dark');
    mount();
    expect(screen.getByTestId('state')).toHaveTextContent('high-contrast/dark');
    expect(mockSetTheme).toHaveBeenLastCalledWith('high-contrast-dark');
  });

  it('High contrast with Match system follows the OS scheme as it changes', () => {
    localStorage.setItem('ms-theme', 'high-contrast');
    localStorage.setItem('ms-theme-mode', 'system');
    mount();
    expect(mockSetTheme).toHaveBeenLastCalledWith('high-contrast-light');
    act(() => {
      prefersDark = true;
      darkListeners.forEach((fn) => fn());
    });
    expect(mockSetTheme).toHaveBeenLastCalledWith('high-contrast-dark');
  });

  it('a stored brand on a deployment that dropped its brand falls back to the default', () => {
    localStorage.setItem('ms-theme', 'brand');
    mount();
    expect(api.theme).toBe('aviator');
    expect(document.documentElement.getAttribute('data-ms-theme')).toBe('aviator');
  });
});
