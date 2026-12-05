import { render as rtlRender } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactElement } from 'react';
import RuntimeBrand, { RUNTIME_BRAND_THEME } from '../RuntimeBrand';

const mockTheme = {
  setThemeRGB: jest.fn(),
  setThemeName: jest.fn(),
  resetTheme: jest.fn(),
  setThemeDefinition: jest.fn(),
  themeName: undefined as string | undefined,
};
let mockStartupConfig: Record<string, unknown> | undefined;

jest.mock('@librechat/client', () => ({ useTheme: () => mockTheme }));
jest.mock('~/data-provider', () => ({ useGetStartupConfig: () => ({ data: mockStartupConfig }) }));

const render = (ui: ReactElement) =>
  rtlRender(<QueryClientProvider client={new QueryClient()}>{ui}</QueryClientProvider>);

beforeEach(() => {
  jest.clearAllMocks();
  mockTheme.themeName = undefined;
  mockStartupConfig = undefined;
  document.head.innerHTML =
    '<link rel="icon" type="image/png" sizes="32x32" href="assets/favicon-32x32.png" />' +
    '<link rel="icon" type="image/png" sizes="16x16" href="assets/favicon-16x16.png" />';
});

describe('RuntimeBrand', () => {
  it('waits for the startup config before doing anything, even with a brand stored', () => {
    mockTheme.themeName = RUNTIME_BRAND_THEME;
    render(<RuntimeBrand />);
    expect(mockTheme.setThemeRGB).not.toHaveBeenCalled();
    expect(mockTheme.setThemeDefinition).not.toHaveBeenCalled();
    expect(mockTheme.resetTheme).not.toHaveBeenCalled();
  });

  it('applies the runtime colors over the build-time ones, runtime winning', () => {
    mockStartupConfig = { brandTheme: { 'rgb-accent-primary': '1 2 3' } };
    render(<RuntimeBrand envTheme={{ 'rgb-accent-primary': '9 9 9', 'rgb-link': '4 5 6' }} />);
    expect(mockTheme.setThemeRGB).toHaveBeenCalledWith({
      'rgb-accent-primary': '1 2 3',
      'rgb-link': '4 5 6',
    });
    expect(mockTheme.setThemeName).toHaveBeenCalledWith(RUNTIME_BRAND_THEME);
  });

  it('clears a stored brand when the deployment no longer sets one', () => {
    mockStartupConfig = {};
    mockTheme.themeName = RUNTIME_BRAND_THEME;
    render(<RuntimeBrand />);
    expect(mockTheme.setThemeDefinition).toHaveBeenCalledWith(undefined);
    // resetTheme would also reset the person's light/dark choice
    expect(mockTheme.resetTheme).not.toHaveBeenCalled();
  });

  it('falls back to the build-time colors when the runtime brand is dropped', () => {
    mockStartupConfig = {};
    mockTheme.themeName = RUNTIME_BRAND_THEME;
    render(<RuntimeBrand envTheme={{ 'rgb-link': '4 5 6' }} />);
    expect(mockTheme.setThemeRGB).toHaveBeenCalledWith({ 'rgb-link': '4 5 6' });
    expect(mockTheme.resetTheme).not.toHaveBeenCalled();
  });

  it('leaves a theme it did not apply alone', () => {
    mockStartupConfig = {};
    mockTheme.themeName = 'custom';
    render(<RuntimeBrand />);
    expect(mockTheme.resetTheme).not.toHaveBeenCalled();
    expect(mockTheme.setThemeDefinition).not.toHaveBeenCalled();
    expect(mockTheme.setThemeRGB).not.toHaveBeenCalled();
  });

  it('sets the favicon from the startup config', () => {
    mockStartupConfig = { faviconUrl: '/assets/brand.ico' };
    render(<RuntimeBrand />);
    const links = [...document.querySelectorAll<HTMLLinkElement>('link[rel="icon"]')];
    expect(links).toHaveLength(2);
    for (const link of links) {
      expect(link.getAttribute('href')).toBe('/assets/brand.ico');
      expect(link.hasAttribute('type')).toBe(false);
    }
  });
});
