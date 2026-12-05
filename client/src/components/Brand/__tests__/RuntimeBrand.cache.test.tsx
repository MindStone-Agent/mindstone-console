/**
 * RuntimeBrand against the real startup-config query: signing out removes every
 * query (it runs on a first, signed-out visit too), and the brand still applies
 * once the config is fetched again, without anything else re-rendering it.
 */
import { RecoilRoot } from 'recoil';
import { act, render } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { startupConfigKey } from '~/data-provider';
import RuntimeBrand from '../RuntimeBrand';

const mockTheme = {
  setThemeRGB: jest.fn(),
  setThemeName: jest.fn(),
  setThemeDefinition: jest.fn(),
  themeName: undefined as string | undefined,
};
jest.mock('@librechat/client', () => ({
  ...jest.requireActual('@librechat/client'),
  useTheme: () => mockTheme,
}));

const BRANDED = { brandTheme: { 'rgb-surface-submit': '40 102 176' } };
let resolveFirst: (value: unknown) => void = () => undefined;
const mockGetStartupConfig = jest.fn();
jest.mock('librechat-data-provider', () => ({
  ...jest.requireActual('librechat-data-provider'),
  dataService: {
    ...jest.requireActual('librechat-data-provider').dataService,
    getStartupConfig: (...args: unknown[]) => mockGetStartupConfig(...args),
  },
}));

describe('RuntimeBrand and a removed startup-config query (punch list #21)', () => {
  it('applies the brand once the config is fetched again after the cache is cleared', async () => {
    mockGetStartupConfig.mockImplementationOnce(
      () => new Promise((resolve) => (resolveFirst = resolve)),
    );
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <RecoilRoot>
        <QueryClientProvider client={queryClient}>
          <RuntimeBrand />
        </QueryClientProvider>
      </RecoilRoot>,
    );
    expect(mockGetStartupConfig).toHaveBeenCalledTimes(1);

    await act(async () => {
      queryClient.removeQueries();
      resolveFirst(BRANDED);
      await queryClient.fetchQuery(startupConfigKey(false), () => Promise.resolve(BRANDED));
    });

    expect(mockTheme.setThemeRGB).toHaveBeenCalledWith(BRANDED.brandTheme);
    expect(mockTheme.setThemeName).toHaveBeenCalledWith('brand');
  });
});
