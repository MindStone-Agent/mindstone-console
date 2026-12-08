import { act, render as rtlRender } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactElement } from 'react';
import {
  AppearanceProvider,
  useAppearance,
} from '~/components/MindStone/appearance/AppearanceProvider';
import RuntimeBrand, { RUNTIME_BRAND_THEME } from '../RuntimeBrand';

const mockTheme = {
  setTheme: jest.fn(),
  setThemeRGB: jest.fn(),
  setThemeName: jest.fn(),
  resetTheme: jest.fn(),
  setThemeDefinition: jest.fn(),
  themeName: undefined as string | undefined,
};
let mockStartupConfig: Record<string, unknown> | undefined;
jest.mock('@librechat/client', () => ({ useTheme: () => mockTheme }));
jest.mock('~/data-provider', () => ({ useGetStartupConfig: () => ({ data: mockStartupConfig }) }));

let api: ReturnType<typeof useAppearance>;
function Probe() {
  api = useAppearance();
  return null;
}
const render = (ui: ReactElement, buildBrand = false) =>
  rtlRender(
    <QueryClientProvider client={new QueryClient()}>
      <AppearanceProvider buildBrand={buildBrand}>
        <Probe />
        {ui}
      </AppearanceProvider>
    </QueryClientProvider>,
  );

beforeEach(() => {
  jest.clearAllMocks();
  localStorage.clear();
  mockTheme.themeName = undefined;
  mockStartupConfig = { brandTheme: { 'rgb-accent-primary': '1 2 3' } };
});

describe('RuntimeBrand with a chosen theme (console #154)', () => {
  it('the brand is the default theme where set, and its colours apply', () => {
    render(<RuntimeBrand />);
    expect(api.theme).toBe('brand');
    expect(mockTheme.setThemeRGB).toHaveBeenCalledWith({ 'rgb-accent-primary': '1 2 3' });
  });

  it('with Aviator chosen, the brand colours are not applied, and a stored brand is cleared', () => {
    localStorage.setItem('ms-theme', 'aviator');
    mockTheme.themeName = RUNTIME_BRAND_THEME;
    render(<RuntimeBrand />);
    expect(mockTheme.setThemeRGB).not.toHaveBeenCalled();
    expect(mockTheme.setThemeDefinition).toHaveBeenCalledWith(undefined);
  });

  it('switching from the brand to MindStone Classic clears the brand colours', () => {
    render(<RuntimeBrand />);
    expect(mockTheme.setThemeRGB).toHaveBeenCalled();
    mockTheme.themeName = RUNTIME_BRAND_THEME;
    act(() => api.setAppearance({ theme: 'classic' }));
    expect(mockTheme.setThemeDefinition).toHaveBeenLastCalledWith(undefined);
  });

  it("a build-time brand's colours are cleared too when another theme is chosen", () => {
    mockStartupConfig = {};
    localStorage.setItem('ms-theme', 'classic');
    render(<RuntimeBrand envTheme={{ 'rgb-link': '4 5 6' }} />, true);
    expect(api.theme).toBe('classic');
    expect(mockTheme.setThemeRGB).not.toHaveBeenCalled();
    expect(mockTheme.setThemeDefinition).toHaveBeenCalledWith(undefined);
  });

  it('High contrast chosen on a branded deployment: no brand colours under it', () => {
    localStorage.setItem('ms-theme', 'high-contrast');
    render(<RuntimeBrand />);
    expect(mockTheme.setThemeRGB).not.toHaveBeenCalled();
  });
});
