/**
 * The page's one poll of the agent names (MindStone-Agent #417) is wired in Root: none while
 * signed out, none on a Console without the MindStone endpoint, and one request every ten
 * seconds with it, however long the page stays open.
 */
import React from 'react';
import { act, render } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

const mockGet = jest.fn();
jest.mock('librechat-data-provider', () => {
  const actual = jest.requireActual('librechat-data-provider');
  return { ...actual, request: { ...actual.request, get: (...a: unknown[]) => mockGet(...a) } };
});

let mockAuthenticated = true;
let mockEndpoints: Record<string, unknown> | undefined = { MindStone: { order: 0 } };

jest.mock('recoil', () => ({ useRecoilValue: () => false }));
jest.mock('react-router-dom', () => ({ Outlet: () => null }));
jest.mock('@librechat/client', () => ({ useMediaQuery: () => false }));
jest.mock('~/components/UnifiedSidebar', () => ({
  UnifiedSidebar: () => null,
  SIDEBAR_TRANSITION: '',
  MOBILE_DRAWER_WIDTH_VAR: '--w',
  MOBILE_DRAWER_STRIP_WIDTH: '0',
  MOBILE_DRAWER_FULL_WIDTH: '0',
  MOBILE_PANE_SHIFT: 'none',
}));
jest.mock('~/components/UnifiedSidebar/mobile', () => ({ MobileDrawerScrim: () => null }));
jest.mock('~/Providers', () => {
  const Pass = ({ children }: { children?: React.ReactNode }) => <>{children}</>;
  const context = { Provider: Pass };
  return {
    PromptGroupsProvider: Pass,
    SetConvoProvider: Pass,
    AssistantsMapContext: context,
    AgentsMapContext: context,
    FileMapContext: context,
  };
});
jest.mock('~/hooks', () => ({
  useSearchEnabled: () => undefined,
  useAssistantsMap: () => undefined,
  useAgentsMap: () => undefined,
  useFileMap: () => undefined,
  useCatalogWarmup: () => undefined,
  useAuthContext: () => ({ isAuthenticated: mockAuthenticated, logout: jest.fn() }),
}));
jest.mock('~/data-provider', () => ({
  useUserTermsQuery: () => ({ data: undefined }),
  useGetStartupConfig: () => ({ data: undefined }),
  useHealthCheck: () => undefined,
  useGetEndpointsQuery: ({ enabled }: { enabled?: boolean } = {}) => ({
    data: enabled === false ? undefined : mockEndpoints,
  }),
}));
jest.mock('~/components/Nav/KeyboardShortcutsDialog', () => () => null);
jest.mock('~/components/Nav/KeyboardDeleteDialog', () => () => null);
jest.mock('~/hooks/useKeyboardShortcuts', () => () => undefined);
jest.mock('~/hooks/Nav/useDrawerDismiss', () => () => ({
  isSliding: false,
  onScrimClick: jest.fn(),
}));
jest.mock('~/hooks/Nav/useSidebarToggle', () => () => ({ setSidebarOpen: jest.fn() }));
jest.mock('~/hooks/Nav/useSidebarState', () => () => ({
  expanded: false,
  setExpanded: jest.fn(),
  isSmallScreen: false,
}));
jest.mock('~/hooks/Nav/useDrawerSwipe', () => () => undefined);
jest.mock('~/components/ui', () => ({ TermsAndConditionsModal: () => null }));
jest.mock('~/components/Banners', () => ({ Banner: () => null }));
jest.mock('~/store', () => ({ __esModule: true, default: { mobileDrawerStrip: 'strip' } }));

import Root from '../Root';

function renderRoot() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
    logger: { log: () => undefined, warn: () => undefined, error: () => undefined },
  });
  return render(
    <QueryClientProvider client={client}>
      <Root />
    </QueryClientProvider>,
  );
}

const tick = (ms: number) =>
  act(async () => {
    await jest.advanceTimersByTimeAsync(ms);
  });

beforeEach(() => {
  jest.useFakeTimers();
  mockGet.mockReset();
  mockGet.mockResolvedValue({ names: { 'mindstone/default': 'Juniper' } });
  mockAuthenticated = true;
  mockEndpoints = { MindStone: { order: 0 } };
});
afterEach(() => jest.useRealTimers());

describe("Root's poll of the agent names", () => {
  it('reads the names once on load and then once every ten seconds', async () => {
    renderRoot();
    await tick(0);
    expect(mockGet).toHaveBeenCalledTimes(1);
    expect(mockGet).toHaveBeenCalledWith('/api/mindstone-model-names');
    await tick(30_000);
    expect(mockGet).toHaveBeenCalledTimes(4);
  });

  it('reads nothing while signed out', async () => {
    mockAuthenticated = false;
    renderRoot();
    await tick(60_000);
    expect(mockGet).not.toHaveBeenCalled();
  });

  it('reads nothing on a Console without the MindStone endpoint', async () => {
    mockEndpoints = { openAI: { order: 0 } };
    renderRoot();
    await tick(60_000);
    expect(mockGet).not.toHaveBeenCalled();
  });
});
