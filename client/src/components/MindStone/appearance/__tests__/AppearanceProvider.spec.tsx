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

/** A matchMedia whose dark-scheme answer the test can flip, firing the change listeners. */
let darkListeners: Array<() => void> = [];
let prefersDark = false;
beforeAll(() => {
  Object.defineProperty(window, 'matchMedia', {
    writable: true,
    value: (query: string) => ({
      get matches() {
        return query.includes('dark') ? prefersDark : false;
      },
      media: query,
      addEventListener: (_: string, fn: () => void) => {
        if (query.includes('dark')) darkListeners.push(fn);
      },
      removeEventListener: (_: string, fn: () => void) => {
        darkListeners = darkListeners.filter((l) => l !== fn);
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
  darkListeners = [];
});

describe('AppearanceProvider (console #154)', () => {
  it('with nothing chosen: Aviator and Match system, applied to <html> and the ThemeProvider', () => {
    mount();
    expect(screen.getByTestId('state')).toHaveTextContent('aviator/system');
    expect(document.documentElement.getAttribute('data-ms-theme')).toBe('aviator');
    expect(mockSetTheme).toHaveBeenLastCalledWith('system');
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
    expect(api.userChangeCount).toBe(1);
    expect(api.chosen).toBe(true);
  });

  it('a value from the server is applied without counting as a change to save back', () => {
    mount();
    act(() => api.setAppearance({ theme: 'high-contrast' }, 'server'));
    expect(api.theme).toBe('high-contrast');
    expect(api.userChangeCount).toBe(0);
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
