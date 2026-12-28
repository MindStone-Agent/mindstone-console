/**
 * @jest-environment @happy-dom/jest-environment
 */
import React from 'react';
import { RecoilRoot } from 'recoil';
import { getDefaultStore } from 'jotai';
import { MemoryRouter } from 'react-router-dom';
import { render, act } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { ACCOUNT_CHANGE_RELOAD_EVENT, LocalStorageKeys, request } from 'librechat-data-provider';
import type { TAuthConfig } from '~/common';
import {
  chatFilterStatusAtom,
  chatFilterTagsAtom,
  chatSortAtom,
  resetChatFilterSessionAtom,
} from '~/components/Conversations/chatFilters';
import { AuthContextProvider, useAuthContext } from '../AuthContext';
import { SESSION_KEY, persistRedirectToSession } from '~/utils';

const mockNavigate = jest.fn();
jest.mock('react-router-dom', () => ({
  ...jest.requireActual('react-router-dom'),
  useNavigate: () => mockNavigate,
}));

const mockApiBaseUrl = jest.fn(() => '');

jest.mock('librechat-data-provider', () => ({
  ...jest.requireActual('librechat-data-provider'),
  setTokenHeader: jest.fn(),
  apiBaseUrl: () => mockApiBaseUrl(),
}));

let mockCapturedLoginOptions: {
  onSuccess: (...args: unknown[]) => void;
  onError: (...args: unknown[]) => void;
};

let mockCapturedLogoutOptions: {
  onSuccess: (...args: unknown[]) => void;
  onError: (...args: unknown[]) => void;
};

const mockRefreshMutate = jest.fn();

jest.mock('~/data-provider', () => ({
  useLoginUserMutation: jest.fn(
    (options: {
      onSuccess: (...args: unknown[]) => void;
      onError: (...args: unknown[]) => void;
    }) => {
      mockCapturedLoginOptions = options;
      return { mutate: jest.fn() };
    },
  ),
  useLogoutUserMutation: jest.fn(
    (options: {
      onSuccess: (...args: unknown[]) => void;
      onError: (...args: unknown[]) => void;
    }) => {
      mockCapturedLogoutOptions = options;
      return { mutate: jest.fn() };
    },
  ),
  useRefreshTokenMutation: jest.fn(() => ({ mutate: mockRefreshMutate })),
  useGetUserQuery: jest.fn(() => ({
    data: undefined,
    isError: false,
    error: null,
  })),
  useGetRole: jest.fn(() => ({ data: null })),
  useListRoles: jest.fn(() => ({ data: undefined })),
}));

let mockClearStatesDone: (() => void) | null = null;
const mockClearStates = jest.fn(
  () =>
    new Promise<void>((resolve) => {
      mockClearStatesDone = resolve;
    }),
);
jest.mock('~/hooks/Config/useClearStates', () => ({
  __esModule: true,
  default: () => mockClearStates,
}));

const authConfig: TAuthConfig = { loginRedirect: '/login', test: true };
const mockUseGetUserQuery = jest.requireMock('~/data-provider').useGetUserQuery as jest.Mock;

function TestConsumer() {
  const ctx = useAuthContext();
  return (
    <div
      data-testid="consumer"
      data-authenticated={ctx.isAuthenticated}
      data-auth-ready={ctx.isAuthReady}
      data-error={ctx.error ?? ''}
      data-roles={JSON.stringify(ctx.roles ?? {})}
    />
  );
}

function renderProvider() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });

  return render(
    <QueryClientProvider client={queryClient}>
      <RecoilRoot>
        <MemoryRouter>
          <AuthContextProvider authConfig={authConfig}>
            <TestConsumer />
          </AuthContextProvider>
        </MemoryRouter>
      </RecoilRoot>
    </QueryClientProvider>,
  );
}

/** Renders without test:true so silentRefresh actually runs */
function renderProviderLive() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });

  return render(
    <QueryClientProvider client={queryClient}>
      <RecoilRoot>
        <MemoryRouter>
          <AuthContextProvider authConfig={{ loginRedirect: '/login' }}>
            <TestConsumer />
          </AuthContextProvider>
        </MemoryRouter>
      </RecoilRoot>
    </QueryClientProvider>,
  );
}

function renderOptionalProvider() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });

  return render(
    <QueryClientProvider client={queryClient}>
      <RecoilRoot>
        <MemoryRouter>
          <AuthContextProvider authConfig={{ loginRedirect: '/login', optional: true }}>
            <TestConsumer />
          </AuthContextProvider>
        </MemoryRouter>
      </RecoilRoot>
    </QueryClientProvider>,
  );
}

/** No account change is dispatched here: a page that is left or reloaded keeps what it stored. */
describe('AuthContextProvider: a page left with no account change', () => {
  it('keeps the per-account state', () => {
    localStorage.setItem('textDraft_new', 'kept draft');
    localStorage.setItem('lastConversationSetup_0', '{}');
    renderProvider();
    window.dispatchEvent(new Event('pagehide'));
    expect(localStorage.getItem('textDraft_new')).toBe('kept draft');
    expect(localStorage.getItem('lastConversationSetup_0')).toBe('{}');
    localStorage.clear();
  });
});

describe('AuthContextProvider — test mode', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('is ready without starting silent refresh', () => {
    const { getByTestId } = renderProvider();

    expect(getByTestId('consumer')).toHaveAttribute('data-auth-ready', 'true');
    expect(mockRefreshMutate).not.toHaveBeenCalled();
  });
});

describe('AuthContextProvider — login onError redirect handling', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    window.history.replaceState({}, '', '/login');
  });

  afterEach(() => {
    window.history.replaceState({}, '', '/');
  });

  it('preserves a valid redirect_to param across login failure', () => {
    window.history.replaceState({}, '', '/login?redirect_to=%2Fc%2Fabc123');

    renderProvider();

    act(() => {
      mockCapturedLoginOptions.onError({ message: 'Invalid credentials' });
    });

    expect(mockNavigate).toHaveBeenCalledWith('/login?redirect_to=%2Fc%2Fabc123', {
      replace: true,
    });
  });

  it('drops redirect_to when it contains an absolute URL (open-redirect prevention)', () => {
    window.history.replaceState({}, '', '/login?redirect_to=https%3A%2F%2Fevil.com');

    renderProvider();

    act(() => {
      mockCapturedLoginOptions.onError({ message: 'Invalid credentials' });
    });

    expect(mockNavigate).toHaveBeenCalledWith('/login', { replace: true });
  });

  it('drops redirect_to when it points to /login (recursive redirect prevention)', () => {
    window.history.replaceState({}, '', '/login?redirect_to=%2Flogin');

    renderProvider();

    act(() => {
      mockCapturedLoginOptions.onError({ message: 'Invalid credentials' });
    });

    expect(mockNavigate).toHaveBeenCalledWith('/login', { replace: true });
  });

  it('navigates to plain /login when no redirect_to param exists', () => {
    renderProvider();

    act(() => {
      mockCapturedLoginOptions.onError({ message: 'Server error' });
    });

    expect(mockNavigate).toHaveBeenCalledWith('/login', { replace: true });
  });

  it('surfaces the cross-origin rejection code instead of the HTTP status message', () => {
    jest.useFakeTimers();
    const { getByTestId } = renderProvider();

    act(() => {
      mockCapturedLoginOptions.onError({
        message: 'Request failed with status code 403',
        response: { data: { message: 'Cross-site request rejected', code: 'auth_cross_origin' } },
      });
      jest.advanceTimersByTime(400);
    });

    expect(getByTestId('consumer')).toHaveAttribute('data-error', 'auth_cross_origin');
    jest.useRealTimers();
  });

  it('keeps the HTTP status message for other rejections that carry a code', () => {
    jest.useFakeTimers();
    const { getByTestId } = renderProvider();

    act(() => {
      mockCapturedLoginOptions.onError({
        message: 'Request failed with status code 429',
        response: { data: { message: 'Too many login attempts', code: 'something_else' } },
      });
      jest.advanceTimersByTime(400);
    });

    expect(getByTestId('consumer')).toHaveAttribute(
      'data-error',
      'Request failed with status code 429',
    );
    jest.useRealTimers();
  });

  it('preserves redirect_to with query params and hash', () => {
    const target = '/c/abc123?model=gpt-4#section';
    window.history.replaceState({}, '', `/login?redirect_to=${encodeURIComponent(target)}`);

    renderProvider();

    act(() => {
      mockCapturedLoginOptions.onError({ message: 'Invalid credentials' });
    });

    const navigatedUrl = mockNavigate.mock.calls[0][0] as string;
    const params = new URLSearchParams(navigatedUrl.split('?')[1]);
    expect(decodeURIComponent(params.get('redirect_to')!)).toBe(target);
  });
});

describe('AuthContextProvider — logout onSuccess/onError handling', () => {
  const mockSetTokenHeader = jest.requireMock('librechat-data-provider').setTokenHeader;

  beforeEach(() => {
    jest.clearAllMocks();
    window.history.replaceState({}, '', '/c/some-chat');
  });

  afterEach(() => {
    window.history.replaceState({}, '', '/');
  });

  it('calls window.location.replace and setTokenHeader(undefined) when redirect is present', () => {
    const replaceSpy = jest.spyOn(window.location, 'replace').mockImplementation(() => {});

    renderProvider();

    act(() => {
      mockCapturedLogoutOptions.onSuccess({
        message: 'Logout successful',
        redirect: 'https://idp.example.com/logout?id_token_hint=abc',
      });
    });

    expect(replaceSpy).toHaveBeenCalledWith('https://idp.example.com/logout?id_token_hint=abc');
    expect(mockSetTokenHeader).toHaveBeenCalledWith(undefined);
  });
  it('resets account-scoped chat filters at the logout session boundary', () => {
    /** Fake timers flush the provider's 50 ms session update here, so it can't fire in a later row. */
    jest.useFakeTimers();
    const jotaiStore = getDefaultStore();
    jotaiStore.set(chatFilterStatusAtom, 'archived');
    jotaiStore.set(chatFilterTagsAtom, ['legacy-bookmark']);
    jotaiStore.set(chatSortAtom, { field: 'title', direction: 'asc' });

    renderProvider();

    act(() => {
      mockCapturedLogoutOptions.onSuccess({ message: 'Logout successful' });
    });

    expect(jotaiStore.get(chatFilterStatusAtom)).toBe('active');
    expect(jotaiStore.get(chatFilterTagsAtom)).toEqual([]);
    expect(jotaiStore.get(chatSortAtom)).toEqual({ field: 'title', direction: 'asc' });
    jotaiStore.set(resetChatFilterSessionAtom);
    act(() => {
      jest.advanceTimersByTime(100);
    });
    jest.useRealTimers();
  });

  it('does not call window.location.replace when redirect is absent', async () => {
    jest.useFakeTimers();
    const replaceSpy = jest.spyOn(window.location, 'replace').mockImplementation(() => {});

    renderProvider();

    act(() => {
      mockCapturedLogoutOptions.onSuccess({ message: 'Logout successful' });
    });
    act(() => {
      jest.advanceTimersByTime(100);
    });
    jest.useRealTimers();

    expect(replaceSpy).not.toHaveBeenCalled();
  });

  it('does not trigger silentRefresh after OIDC redirect', () => {
    const replaceSpy = jest.spyOn(window.location, 'replace').mockImplementation(() => {});

    renderProviderLive();
    mockRefreshMutate.mockClear();

    act(() => {
      mockCapturedLogoutOptions.onSuccess({
        message: 'Logout successful',
        redirect: 'https://idp.example.com/logout?id_token_hint=abc',
      });
    });

    expect(replaceSpy).toHaveBeenCalled();
    expect(mockRefreshMutate).not.toHaveBeenCalled();
  });
});

describe('AuthContextProvider — silentRefresh post-login redirect', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    sessionStorage.clear();
  });

  afterEach(() => {
    sessionStorage.clear();
    window.history.replaceState({}, '', '/');
  });

  it('navigates to stored sessionStorage redirect after successful token refresh', () => {
    jest.useFakeTimers();
    sessionStorage.setItem(SESSION_KEY, '/c/new?endpoint=bedrock&model=claude-sonnet-4-6');

    renderProviderLive();

    expect(mockRefreshMutate).toHaveBeenCalledTimes(1);
    const [, refreshOptions] = mockRefreshMutate.mock.calls[0] as [
      unknown,
      { onSuccess: (data: unknown) => void },
    ];

    act(() => {
      refreshOptions.onSuccess({ user: { id: '1', role: 'USER' }, token: 'new-token' });
    });
    act(() => {
      jest.advanceTimersByTime(100);
    });

    expect(mockNavigate).toHaveBeenCalledWith('/c/new?endpoint=bedrock&model=claude-sonnet-4-6', {
      replace: true,
    });
    expect(sessionStorage.getItem(SESSION_KEY)).toBeNull();
    jest.useRealTimers();
  });

  it('navigates to current URL when no stored redirect exists', () => {
    jest.useFakeTimers();
    window.history.replaceState({}, '', '/c/new');

    renderProviderLive();

    expect(mockRefreshMutate).toHaveBeenCalledTimes(1);
    const [, refreshOptions] = mockRefreshMutate.mock.calls[0] as [
      unknown,
      { onSuccess: (data: unknown) => void },
    ];

    act(() => {
      refreshOptions.onSuccess({ user: { id: '1', role: 'USER' }, token: 'new-token' });
    });
    act(() => {
      jest.advanceTimersByTime(100);
    });

    expect(mockNavigate).toHaveBeenCalledWith('/c/new', { replace: true });
    jest.useRealTimers();
  });

  it('does not re-trigger silentRefresh after successful redirect', () => {
    jest.useFakeTimers();
    sessionStorage.setItem(SESSION_KEY, '/c/abc?endpoint=bedrock');

    renderProviderLive();

    expect(mockRefreshMutate).toHaveBeenCalledTimes(1);
    const [, refreshOptions] = mockRefreshMutate.mock.calls[0] as [
      unknown,
      { onSuccess: (data: unknown) => void },
    ];
    mockRefreshMutate.mockClear();

    act(() => {
      refreshOptions.onSuccess({ user: { id: '1', role: 'USER' }, token: 'new-token' });
    });
    act(() => {
      jest.advanceTimersByTime(100);
    });

    expect(mockNavigate).toHaveBeenCalledTimes(1);
    expect(mockNavigate).toHaveBeenCalledWith('/c/abc?endpoint=bedrock', { replace: true });
    expect(mockRefreshMutate).not.toHaveBeenCalled();
    jest.useRealTimers();
  });

  it('falls back to current URL for unsafe stored redirect', () => {
    jest.useFakeTimers();
    window.history.replaceState({}, '', '/c/new');
    sessionStorage.setItem(SESSION_KEY, 'https://evil.com/steal');

    renderProviderLive();

    expect(mockRefreshMutate).toHaveBeenCalledTimes(1);
    const [, refreshOptions] = mockRefreshMutate.mock.calls[0] as [
      unknown,
      { onSuccess: (data: unknown) => void },
    ];

    act(() => {
      refreshOptions.onSuccess({ user: { id: '1', role: 'USER' }, token: 'new-token' });
    });
    act(() => {
      jest.advanceTimersByTime(100);
    });

    expect(mockNavigate).toHaveBeenCalledWith('/c/new', { replace: true });
    expect(mockNavigate).not.toHaveBeenCalledWith('https://evil.com/steal', expect.anything());
    expect(sessionStorage.getItem(SESSION_KEY)).toBeNull();
    jest.useRealTimers();
  });
});

describe('AuthContextProvider — optional authentication', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    window.history.replaceState({}, '', '/share/share-1');
  });

  afterEach(() => {
    window.history.replaceState({}, '', '/');
  });

  it('keeps a public route visible when no refresh token exists', () => {
    renderOptionalProvider();

    const [, refreshOptions] = mockRefreshMutate.mock.calls[0] as [
      unknown,
      { onSuccess: (data: unknown) => void },
    ];
    act(() => {
      refreshOptions.onSuccess(undefined);
    });

    expect(mockNavigate).not.toHaveBeenCalled();
    expect(document.querySelector('[data-testid="consumer"]')).toHaveAttribute(
      'data-auth-ready',
      'true',
    );
  });

  it('keeps a public route visible when session refresh fails', () => {
    renderOptionalProvider();

    const [, refreshOptions] = mockRefreshMutate.mock.calls[0] as [
      unknown,
      { onError: (error: unknown) => void },
    ];
    act(() => {
      refreshOptions.onError(new Error('No session'));
    });

    expect(mockNavigate).not.toHaveBeenCalled();
    expect(document.querySelector('[data-testid="consumer"]')).toHaveAttribute(
      'data-auth-ready',
      'true',
    );
  });
});

describe('AuthContextProvider — silentRefresh subdirectory deployment', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    sessionStorage.clear();
    mockApiBaseUrl.mockReturnValue('/chat');
  });

  afterEach(() => {
    mockApiBaseUrl.mockReturnValue('');
    sessionStorage.clear();
    window.history.replaceState({}, '', '/');
  });

  it('strips base path from window.location.pathname before navigating (prevents /chat/chat doubling)', () => {
    jest.useFakeTimers();
    window.history.replaceState({}, '', '/chat/c/abc123?model=gpt-4');

    renderProviderLive();

    expect(mockRefreshMutate).toHaveBeenCalledTimes(1);
    const [, refreshOptions] = mockRefreshMutate.mock.calls[0] as [
      unknown,
      { onSuccess: (data: unknown) => void },
    ];

    act(() => {
      refreshOptions.onSuccess({ user: { id: '1', role: 'USER' }, token: 'new-token' });
    });
    act(() => {
      jest.advanceTimersByTime(100);
    });

    expect(mockNavigate).toHaveBeenCalledWith('/c/abc123?model=gpt-4', { replace: true });
    expect(mockNavigate).not.toHaveBeenCalledWith(
      expect.stringContaining('/chat/c/'),
      expect.anything(),
    );
    jest.useRealTimers();
  });

  it('falls back to root when window.location.pathname equals the base path', () => {
    jest.useFakeTimers();
    window.history.replaceState({}, '', '/chat');

    renderProviderLive();

    const [, refreshOptions] = mockRefreshMutate.mock.calls[0] as [
      unknown,
      { onSuccess: (data: unknown) => void },
    ];

    act(() => {
      refreshOptions.onSuccess({ user: { id: '1', role: 'USER' }, token: 'new-token' });
    });
    act(() => {
      jest.advanceTimersByTime(100);
    });

    expect(mockNavigate).toHaveBeenCalledWith('/', { replace: true });
    jest.useRealTimers();
  });
});

describe('AuthContextProvider — logout error handling', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    window.history.replaceState({}, '', '/c/some-chat');
  });

  afterEach(() => {
    window.history.replaceState({}, '', '/');
  });

  it('clears auth state on logout error without external redirect', () => {
    jest.useFakeTimers();
    const replaceSpy = jest.spyOn(window.location, 'replace').mockImplementation(() => {});
    const { getByTestId } = renderProvider();

    act(() => {
      mockCapturedLogoutOptions.onError(new Error('Logout failed'));
    });
    act(() => {
      jest.advanceTimersByTime(100);
    });

    expect(replaceSpy).not.toHaveBeenCalled();
    expect(getByTestId('consumer').getAttribute('data-authenticated')).toBe('false');
    jest.useRealTimers();
  });
});

describe('AuthContextProvider — custom role detection and fetching', () => {
  const mockUseGetRole = jest.requireMock('~/data-provider').useGetRole;
  const staffPermissions = {
    name: 'STAFF',
    permissions: { PROMPTS: { USE: true, CREATE: false } },
  };

  beforeEach(() => {
    jest.clearAllMocks();
    sessionStorage.clear();
  });

  afterEach(() => {
    sessionStorage.clear();
    window.history.replaceState({}, '', '/');
  });

  it('calls useGetRole with the custom role name and enabled: true for custom role users', () => {
    jest.useFakeTimers();

    renderProviderLive();

    const [, refreshOptions] = mockRefreshMutate.mock.calls[0] as [
      unknown,
      { onSuccess: (data: unknown) => void },
    ];

    act(() => {
      refreshOptions.onSuccess({ user: { id: '1', role: 'STAFF' }, token: 'tok' });
    });
    act(() => {
      jest.advanceTimersByTime(100);
    });

    const staffCalls = mockUseGetRole.mock.calls.filter(([name]: [string]) => name === 'STAFF');
    expect(staffCalls.length).toBeGreaterThan(0);
    const lastStaffCall = staffCalls[staffCalls.length - 1];
    expect(lastStaffCall[1]).toEqual(expect.objectContaining({ enabled: true }));

    jest.useRealTimers();
  });

  it('calls useGetRole with enabled: false for USER role users', () => {
    jest.useFakeTimers();

    renderProviderLive();

    const [, refreshOptions] = mockRefreshMutate.mock.calls[0] as [
      unknown,
      { onSuccess: (data: unknown) => void },
    ];

    act(() => {
      refreshOptions.onSuccess({ user: { id: '1', role: 'USER' }, token: 'tok' });
    });
    act(() => {
      jest.advanceTimersByTime(100);
    });

    const sentinelCalls = mockUseGetRole.mock.calls.filter(([name]: [string]) => name === '_');
    expect(sentinelCalls.length).toBeGreaterThan(0);
    for (const call of sentinelCalls) {
      expect(call[1]).toEqual(expect.objectContaining({ enabled: false }));
    }

    jest.useRealTimers();
  });

  it('calls useGetRole with enabled: false for ADMIN role users', () => {
    jest.useFakeTimers();

    renderProviderLive();

    const [, refreshOptions] = mockRefreshMutate.mock.calls[0] as [
      unknown,
      { onSuccess: (data: unknown) => void },
    ];

    act(() => {
      refreshOptions.onSuccess({ user: { id: '1', role: 'ADMIN' }, token: 'tok' });
    });
    act(() => {
      jest.advanceTimersByTime(100);
    });

    const sentinelCalls = mockUseGetRole.mock.calls.filter(([name]: [string]) => name === '_');
    expect(sentinelCalls.length).toBeGreaterThan(0);
    for (const call of sentinelCalls) {
      expect(call[1]).toEqual(expect.objectContaining({ enabled: false }));
    }

    jest.useRealTimers();
  });

  it('includes custom role data in the roles context map when loaded', () => {
    jest.useFakeTimers();
    mockUseGetRole.mockImplementation((name: string, opts?: { enabled?: boolean }) => {
      if (name === 'STAFF' && opts?.enabled) {
        return { data: staffPermissions };
      }
      return { data: null };
    });

    const { getByTestId } = renderProviderLive();

    const [, refreshOptions] = mockRefreshMutate.mock.calls[0] as [
      unknown,
      { onSuccess: (data: unknown) => void },
    ];

    act(() => {
      refreshOptions.onSuccess({ user: { id: '1', role: 'STAFF' }, token: 'tok' });
    });
    act(() => {
      jest.advanceTimersByTime(100);
    });

    const rolesAttr = getByTestId('consumer').getAttribute('data-roles') ?? '{}';
    const roles = JSON.parse(rolesAttr);
    expect(roles).toHaveProperty('STAFF');
    expect(roles.STAFF).toEqual(staffPermissions);

    mockUseGetRole.mockReturnValue({ data: null });
    jest.useRealTimers();
  });
});

describe('AuthContextProvider: the session answers for another account', () => {
  const savedLocation = window.location;
  /** An account change adds listeners to window that stay for the rest of the page; each row's are
   * removed after it, so no row's listeners answer another row's events. */
  let addListener: jest.SpyInstance;
  beforeEach(() => {
    addListener = jest.spyOn(window, 'addEventListener');
  });
  afterEach(() => {
    for (const [type, listener, options] of addListener.mock.calls) {
      window.removeEventListener(type, listener, options);
    }
    addListener.mockRestore();
    Object.defineProperty(window, 'location', {
      value: savedLocation,
      writable: true,
      configurable: true,
    });
    localStorage.clear();
    sessionStorage.clear();
    delete (window as unknown as Record<string, unknown>).__librechatAuthRecovery;
    mockClearStates.mockClear();
    mockClearStates.mockImplementation(
      () =>
        new Promise<void>((resolve) => {
          mockClearStatesDone = resolve;
        }),
    );
    mockClearStatesDone = null;
    mockUseGetUserQuery.mockReturnValue({ data: undefined, isError: false, error: null });
    jest.useRealTimers();
  });

  /** The request layer's state once a refresh answered for another account: the fresh load is pending. */
  const startFreshLoad = () => {
    (window as unknown as Record<string, unknown>).__librechatAuthRecovery = {
      lastRedirectStartedAt: 0,
      refreshPromise: null,
      freshLoadStarted: true,
    };
  };

  /** `account`: the app account id the new token names, as the request layer sends it. */
  const dispatchAccountChange = async (account?: string) => {
    await act(async () => {
      window.dispatchEvent(
        new CustomEvent(ACCOUNT_CHANGE_RELOAD_EVENT, {
          detail: account === undefined ? { href: '/c/new' } : { href: '/c/new', account },
          cancelable: true,
        }),
      );
      await Promise.resolve();
      await Promise.resolve();
    });
  };

  /** One account's keys in this browser, and two that every account shares. */
  const PER_USER: Record<string, string> = {
    [`${LocalStorageKeys.TEXT_DRAFT}conv-b`]: 'B-DRAFT',
    [`${LocalStorageKeys.FILES_DRAFT}conv-b`]: '{"fileIds":["file-b"]}',
    [`${LocalStorageKeys.LAST_CONVO_SETUP}_0`]: '{"model":"b"}',
    [`${LocalStorageKeys.LIVE_TAB_}tab-b`]: '{"seenAt":1,"attachments":{"0":["file-b"]}}',
  };
  const SHARED: Record<string, string> = {
    [LocalStorageKeys.LANGUAGE]: 'en-US',
    [LocalStorageKeys.CHAT_LIST_SORT]: 'updatedAt',
  };
  /** A draft another tab writes while the load is on its way. */
  const LATER = `${LocalStorageKeys.TEXT_DRAFT}conv-b2`;
  const read = (keys: string[]) =>
    Object.fromEntries(keys.map((key) => [key, localStorage.getItem(key)]));

  it('going back in history while the client state is still clearing does not start the load early', async () => {
    const assign = jest.spyOn(window.location, 'assign').mockImplementation(() => undefined);
    renderProvider();
    await dispatchAccountChange();
    /** The clear is still pending here (this describe's default `clearStates` mock). */
    window.dispatchEvent(new PopStateEvent('popstate'));
    const early = assign.mock.calls.length;
    await act(async () => {
      mockClearStatesDone?.();
      await Promise.resolve();
      await Promise.resolve();
    });
    const calls = assign.mock.calls.map(([to]) => to);
    assign.mockRestore();
    expect(early).toBe(0);
    expect(calls).toEqual(['/c/new']);
  });

  it("per-user keys recorded as the new account's own stay, before the load and as the page is left", async () => {
    const stored = { ...PER_USER, ...SHARED, [LocalStorageKeys.STORAGE_OWNER]: 'user-two' };
    const keys = [...Object.keys(stored), LATER];
    const atLoad: Array<Record<string, string | null>> = [];
    const assign = jest
      .spyOn(window.location, 'assign')
      .mockImplementation(() => void atLoad.push(read(keys)));
    mockClearStates.mockImplementation(() => Promise.resolve());
    for (const [key, value] of Object.entries(stored)) {
      localStorage.setItem(key, value);
    }
    renderProvider();
    await dispatchAccountChange('user-two');
    localStorage.setItem(LATER, 'B-LATER');
    window.dispatchEvent(new Event('pagehide'));
    assign.mockRestore();

    /** The in-memory state is still reset; localStorage is left to the owner rule. */
    expect(mockClearStates.mock.calls).toEqual([[undefined, true]]);
    expect(atLoad).toEqual([{ ...stored, [LATER]: null }]);
    expect(read(keys)).toEqual({ ...stored, [LATER]: 'B-LATER' });
  });

  it.each([
    ['no owner recorded', null, 'user-two'],
    ["another account's owner", 'user-one', 'user-two'],
    ['an empty owner', '', 'user-two'],
    ['a new token that names no app account', 'user-two', ''],
  ])(
    'with %s, the per-user keys are cleared before the load and as the page is left; shared keys stay',
    async (_what, owner, account) => {
      const perUser = [...Object.keys(PER_USER), LocalStorageKeys.STORAGE_OWNER, LATER];
      const leftAtLoad: string[][] = [];
      const assign = jest
        .spyOn(window.location, 'assign')
        .mockImplementation(
          () => void leftAtLoad.push(perUser.filter((key) => localStorage.getItem(key) != null)),
        );
      mockClearStates.mockImplementation(() => Promise.resolve());
      for (const [key, value] of Object.entries({ ...PER_USER, ...SHARED })) {
        localStorage.setItem(key, value);
      }
      if (owner != null) {
        localStorage.setItem(LocalStorageKeys.STORAGE_OWNER, owner);
      }
      renderProvider();
      await dispatchAccountChange(account);
      localStorage.setItem(LATER, 'LATER');
      window.dispatchEvent(new Event('pagehide'));
      assign.mockRestore();

      expect(leftAtLoad).toEqual([[]]);
      expect(perUser.filter((key) => localStorage.getItem(key) != null)).toEqual([]);
      expect(read(Object.keys(SHARED))).toEqual(SHARED);
    },
  );

  /** A boot of the provider, with fake timers, whose silent refresh answers for `user`. */
  const bootAs = (user: { id: string }, token: string) => {
    const view = renderProviderLive();
    const calls = mockRefreshMutate.mock.calls;
    const [, boot] = calls[calls.length - 1] as [unknown, { onSuccess: (data: unknown) => void }];
    act(() => boot.onSuccess({ user, token }));
    act(() => {
      jest.advanceTimersByTime(100);
    });
    return view;
  };

  /** The page this tab loads fresh: it boots as the account now signed in. Returns where it goes. */
  const freshLoadAsTwo = (first: { unmount: () => void }) => {
    first.unmount();
    window.history.replaceState({}, '', '/c/new');
    mockNavigate.mockClear();
    mockRefreshMutate.mockClear();
    mockUseGetUserQuery.mockReturnValue({ data: undefined, isError: false, error: null });
    bootAs({ id: 'two' }, 'tok-two');
    return mockNavigate.mock.calls.map(([to]) => to as string);
  };

  it('a 401 on the user query during the pending load: the fresh load lands on the new chat page', async () => {
    jest.useFakeTimers();
    const assign = jest.spyOn(window.location, 'assign').mockImplementation(() => undefined);
    mockClearStates.mockImplementation(() => Promise.resolve());
    window.history.replaceState({}, '', '/c/HER-CONVO');
    startFreshLoad();
    mockUseGetUserQuery.mockReturnValue({
      data: undefined,
      isError: true,
      error: new Error('Unauthorized'),
    });
    const first = bootAs({ id: 'one' }, 'tok-one');
    expect(mockNavigate.mock.calls).toContainEqual([
      '/login?redirect_to=%2Fc%2FHER-CONVO',
      { replace: true },
    ]);
    /** The sign-in page saves its `redirect_to` (Login.tsx). */
    persistRedirectToSession('/c/HER-CONVO');

    await dispatchAccountChange();
    window.dispatchEvent(new Event('pagehide'));

    expect(assign.mock.calls).toEqual([['/c/new']]);
    const went = freshLoadAsTwo(first);
    assign.mockRestore();
    expect(went).toEqual(['/c/new']);
    expect(went.filter((to) => to.includes('HER-CONVO'))).toEqual([]);
  });

  it('going back in history after the load started starts it again', async () => {
    const assign = jest.spyOn(window.location, 'assign').mockImplementation(() => undefined);
    mockClearStates.mockImplementation(() => Promise.resolve());
    renderProvider();
    await dispatchAccountChange();
    expect(assign.mock.calls).toEqual([['/c/new']]);

    /** Each call must be the new chat page. */
    window.dispatchEvent(new PopStateEvent('popstate'));
    const afterBack = assign.mock.calls.length;
    window.dispatchEvent(new Event('pageshow'));
    const afterShow = assign.mock.calls.length;
    const targets = new Set(assign.mock.calls.map(([to]) => to));
    assign.mockRestore();
    expect(afterBack).toBeGreaterThan(1);
    expect(afterShow).toBeGreaterThan(afterBack);
    expect([...targets]).toEqual(['/c/new']);
  });

  it.each([
    ['the sent-paste ledger', 'librechat-submitted-paste-file-ids', '{"file-one":1}'],
    [
      "a tab's live record",
      'librechat-live-tab:tab-one',
      '{"seenAt":1,"attachments":{"0":["file-one"]}}',
    ],
  ])('the fresh load starts without %s', async (_what, key, value) => {
    const leftAtLoad: Array<string | null> = [];
    const assign = jest
      .spyOn(window.location, 'assign')
      .mockImplementation(() => void leftAtLoad.push(localStorage.getItem(key)));
    mockClearStates.mockImplementation(() => Promise.resolve());
    localStorage.setItem(key, value);
    renderProvider();
    await dispatchAccountChange();
    /** Written again by this page after the clear, before the next page replaces it. */
    localStorage.setItem(key, value);
    window.dispatchEvent(new Event('pagehide'));
    assign.mockRestore();
    expect(leftAtLoad).toEqual([null]);
    expect(localStorage.getItem(key)).toBeNull();
  });

  it('a sign-out during the pending load: the fresh load lands on the new chat page', async () => {
    jest.useFakeTimers();
    const assign = jest.spyOn(window.location, 'assign').mockImplementation(() => undefined);
    mockClearStates.mockImplementation(() => Promise.resolve());
    window.history.replaceState({}, '', '/c/HER-CONVO');
    const first = bootAs({ id: 'one' }, 'tok-one');
    startFreshLoad();
    await dispatchAccountChange();
    expect(assign.mock.calls).toEqual([['/c/new']]);

    /** While the next document is on its way, she signs out: the request layer refuses the sign-out
     * and the silent refresh after it, and the tab goes to sign-in with the page it was on. */
    const refused = new Error('Not sent: the tab is loading fresh for the account now signed in.');
    mockNavigate.mockClear();
    const refreshesBefore = mockRefreshMutate.mock.calls.length;
    act(() => mockCapturedLogoutOptions.onError(refused));
    act(() => {
      jest.advanceTimersByTime(100);
    });
    const [, again] = mockRefreshMutate.mock.calls[refreshesBefore] as [
      unknown,
      { onError: (error: unknown) => void },
    ];
    act(() => again.onError(refused));
    expect(mockNavigate.mock.calls).toContainEqual(['/login?redirect_to=%2Fc%2FHER-CONVO']);
    /** The sign-in page saves its `redirect_to` (Login.tsx), after the load was started. */
    persistRedirectToSession('/c/HER-CONVO');
    window.dispatchEvent(new Event('pagehide'));

    const went = freshLoadAsTwo(first);
    assign.mockRestore();
    expect(went).toEqual(['/c/new']);
    expect(went.filter((to) => to.includes('HER-CONVO'))).toEqual([]);
  });

  it('clears the client state as a sign-out does, waits for it, then loads the new chat page', async () => {
    const draftsAtLoad: string[][] = [];
    const assign = jest.fn(() =>
      draftsAtLoad.push(Object.keys(localStorage).filter((k) => k.startsWith('textDraft_'))),
    );
    Object.defineProperty(window, 'location', {
      value: { ...savedLocation, assign },
      writable: true,
      configurable: true,
    });
    localStorage.setItem('textDraft_conv-1', 'ONE-DRAFT');
    renderProvider();

    const event = new CustomEvent(ACCOUNT_CHANGE_RELOAD_EVENT, {
      detail: { href: '/c/new' },
      cancelable: true,
    });
    act(() => {
      window.dispatchEvent(event);
    });

    expect(event.defaultPrevented).toBe(true);
    expect(mockClearStates).toHaveBeenCalledTimes(1);
    expect(assign).not.toHaveBeenCalled();

    await act(async () => {
      mockClearStatesDone?.();
      await Promise.resolve();
    });

    expect(assign.mock.calls).toEqual([['/c/new']]);
    expect(draftsAtLoad).toEqual([[]]);
  });

  it('when clearing the client state fails, storage is still cleared before the new chat page loads', async () => {
    const personal = ['textDraft_conv-1', 'lastConversationSetup_0', 'lastAgentModel'];
    const leftAtLoad: string[][] = [];
    const assign = jest.fn(() =>
      leftAtLoad.push(Object.keys(localStorage).filter((k) => personal.includes(k))),
    );
    Object.defineProperty(window, 'location', {
      value: { ...savedLocation, assign },
      writable: true,
      configurable: true,
    });
    for (const key of personal) {
      localStorage.setItem(key, 'ONE');
    }
    mockClearStates.mockImplementationOnce(() => Promise.reject(new Error('clear failed')));
    const consoleError = jest.spyOn(console, 'error').mockImplementation(() => undefined);
    renderProvider();

    await act(async () => {
      window.dispatchEvent(
        new CustomEvent(ACCOUNT_CHANGE_RELOAD_EVENT, {
          detail: { href: '/c/new' },
          cancelable: true,
        }),
      );
      await Promise.resolve();
      await Promise.resolve();
    });
    consoleError.mockRestore();

    expect(assign.mock.calls).toEqual([['/c/new']]);
    expect(leftAtLoad).toEqual([[]]);
  });

  it('when localStorage throws on access, the tab still loads the new chat page and nothing is sent', async () => {
    jest.useFakeTimers();
    const assign = jest.fn();
    Object.defineProperty(window, 'location', {
      value: { ...savedLocation, assign },
      writable: true,
      configurable: true,
    });
    const fetchSpy = jest.spyOn(globalThis, 'fetch');
    const consoleError = jest.spyOn(console, 'error').mockImplementation(() => undefined);
    mockClearStates.mockImplementationOnce(() => Promise.resolve());
    renderProvider();
    /** The provider's 50 ms session update, when one is scheduled, settles before storage throws. */
    act(() => {
      jest.advanceTimersByTime(100);
    });
    jest.useRealTimers();
    const storageDescriptor = Object.getOwnPropertyDescriptor(window, 'localStorage');
    const sentBefore = fetchSpy.mock.calls.length;
    const refusals: string[] = [];

    try {
      Object.defineProperty(window, 'localStorage', {
        configurable: true,
        get: () => {
          throw new Error('storage is off');
        },
      });
      startFreshLoad();
      await act(async () => {
        window.dispatchEvent(
          new CustomEvent(ACCOUNT_CHANGE_RELOAD_EVENT, {
            detail: { href: '/c/new' },
            cancelable: true,
          }),
        );
        await Promise.resolve();
        await Promise.resolve();
      });
      /** A send while the load is pending, by axios and by fetch, is refused before it goes out. */
      for (const send of [
        () => request.get('/api/convos/HER-CONVO'),
        () => request.authenticatedFetch('/api/messages/HER-CONVO'),
      ]) {
        await send().then(
          () => refusals.push('sent'),
          (error: Error) => refusals.push(error.message),
        );
      }
    } finally {
      if (storageDescriptor) {
        Object.defineProperty(window, 'localStorage', storageDescriptor);
      } else {
        delete (window as unknown as Record<string, unknown>).localStorage;
      }
      consoleError.mockRestore();
    }

    expect(assign.mock.calls).toEqual([['/c/new']]);
    expect(refusals).toEqual([
      'Not sent: the tab is loading fresh for the account now signed in.',
      'Not sent: the tab is loading fresh for the account now signed in.',
    ]);
    expect(fetchSpy.mock.calls.length).toBe(sentBefore);
    fetchSpy.mockRestore();
  });
});
