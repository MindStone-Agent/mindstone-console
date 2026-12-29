/**
 * The page's one poll of the agent names (MindStone-Agent #417) is wired in Root: none while
 * signed out or while the password must still be changed (main's `appReady` gate), none on a
 * Console without the MindStone endpoint, and one request every ten seconds with it, however
 * long the page stays open.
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
let mockUser: { mustChangePassword?: boolean } | undefined;
let mockEndpoints: Record<string, unknown> | undefined = { MindStone: { order: 0 } };
/** The endpoints as a cache still holds them, whether or not the query is enabled. */
let mockEndpointsCached = false;
/** The options Root passes the endpoints query, so its own gate can be checked. */
const mockEndpointsCalls: Array<{ enabled?: boolean }> = [];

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
  useAuthContext: () => ({ isAuthenticated: mockAuthenticated, user: mockUser, logout: jest.fn() }),
}));
jest.mock('~/data-provider', () => ({
  useUserTermsQuery: () => ({ data: undefined }),
  useGetStartupConfig: () => ({ data: undefined }),
  useHealthCheck: () => undefined,
  useGetEndpointsQuery: (options: { enabled?: boolean } = {}) => {
    mockEndpointsCalls.push(options);
    return {
      data: options.enabled === false && !mockEndpointsCached ? undefined : mockEndpoints,
    };
  },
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
jest.mock('~/components/MindStone/ChangePasswordScreen', () => () => null);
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
  mockUser = undefined;
  mockEndpoints = { MindStone: { order: 0 } };
  mockEndpointsCached = false;
  mockEndpointsCalls.length = 0;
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

  it('reads nothing while the password must still be changed, even with the endpoints already known', async () => {
    // Signed in, but the forced password change comes first (main's appReady gate). The endpoints
    // are still in the cache from before, so only the gate itself can keep the poll off.
    mockUser = { mustChangePassword: true };
    mockEndpointsCached = true;
    renderRoot();
    await tick(60_000);
    expect(mockGet).not.toHaveBeenCalled();
    // The endpoints query itself stays off too (main's #160: nothing loads before the password is changed).
    expect(mockEndpointsCalls.length).toBeGreaterThan(0);
    expect(mockEndpointsCalls.every((o) => o.enabled === false)).toBe(true);
  });

  it('reads nothing on a Console without the MindStone endpoint', async () => {
    mockEndpoints = { openAI: { order: 0 } };
    renderRoot();
    await tick(60_000);
    expect(mockGet).not.toHaveBeenCalled();
  });
});
