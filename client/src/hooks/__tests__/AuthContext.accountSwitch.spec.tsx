/**
 * @jest-environment @happy-dom/jest-environment
 */
/**
 * One browser tab, one account after another (console #268). A new chat's settings (its endpoint, model and
 * instructions) are kept in the page's address, and a sign-in follows the address the last session left. So:
 *
 *   A1  an explicit logout lands on a plain /login: nothing of the open chat's address goes with it
 *   A1b the same when the logout request fails
 *   A2  a sign-in as another account than the tab's last follows the address's path, never its chat settings
 *   A3  the same account signing in again, as after its session ran out, follows all of it (control)
 *   A4  a sign-in in a tab with no account remembered (a new tab opened with a sign-in link) drops the settings too
 *   A5  a refreshed session that is another account (signed in from another tab) drops them too
 *   A6  a page opened while signed in, in a new tab, is not a sign-in: its link's settings stay (control)
 *   A7  only the chat settings go: the path, any other query key and the hash stay
 *
 * The chat settings include a new chat's message text and its send flag (`prompt`, `q`, `submit`): A2, A4 and A8
 * check them too, and A3 keeps them.
 *   A8  a sign-in through another site in a tab with no account remembered (the address the sign-in page stored)
 *       follows the path and drops the settings too
 */
import React from 'react';
import { RecoilRoot } from 'recoil';
import { MemoryRouter } from 'react-router-dom';
import { render, act } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { SESSION_KEY, SIGNED_IN_ACCOUNT_KEY, withoutChatSettings } from '~/utils';
import { AuthContextProvider } from '../AuthContext';

const mockNavigate = jest.fn();
jest.mock('react-router-dom', () => ({
  ...jest.requireActual('react-router-dom'),
  useNavigate: () => mockNavigate,
}));

jest.mock('librechat-data-provider', () => ({
  ...jest.requireActual('librechat-data-provider'),
  setTokenHeader: jest.fn(),
  apiBaseUrl: () => '',
}));

type Options = { onSuccess: (...args: unknown[]) => void; onError: (...args: unknown[]) => void };
let mockLogin: Options;
let mockLogout: Options;
const mockRefreshMutate = jest.fn();

jest.mock('~/data-provider', () => ({
  useLoginUserMutation: jest.fn((options: Options) => {
    mockLogin = options;
    return { mutate: jest.fn() };
  }),
  useLogoutUserMutation: jest.fn((options: Options) => {
    mockLogout = options;
    return { mutate: jest.fn() };
  }),
  useRefreshTokenMutation: jest.fn(() => ({ mutate: mockRefreshMutate })),
  useGetUserQuery: jest.fn(() => ({ data: undefined, isError: false, error: null })),
  useGetRole: jest.fn(() => ({ data: null })),
  useListRoles: jest.fn(() => ({ data: undefined })),
}));

const MARKER = 'MARKER-ONE-INSTRUCTIONS';
/** User one's message text. */
const ONE_TEXT = 'MARKER-ONE-TEXT';
/** User one's new chat as its address holds it: a configured agent, her instructions and her message. */
const ONE_CHAT = `/c/new?endpoint=MindStone&model=mindstone%2Fanalyst&promptPrefix=${MARKER}&prompt=${ONE_TEXT}&submit=true`;

/** Neither User one's message text nor its send flag is anywhere the page was sent. */
function expectNoMessage() {
  expect(navigated()).not.toContain(ONE_TEXT);
  expect(navigated()).not.toContain('submit');
  expect(navigated()).not.toContain('prompt=');
}

function renderProvider(live = false) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <RecoilRoot>
        <MemoryRouter>
          <AuthContextProvider authConfig={{ loginRedirect: '/login', test: !live }}>
            <div />
          </AuthContextProvider>
        </MemoryRouter>
      </RecoilRoot>
    </QueryClientProvider>,
  );
}

const settle = () =>
  act(() => {
    jest.advanceTimersByTime(100);
  });

/** Every place the page was sent, as one text. */
const navigated = () => JSON.stringify(mockNavigate.mock.calls);

function signIn(id: string) {
  act(() => {
    mockLogin.onSuccess({ user: { id, role: 'USER' }, token: `token-${id}` });
  });
  settle();
}

beforeEach(() => {
  jest.useFakeTimers();
  jest.clearAllMocks();
  sessionStorage.clear();
});

afterEach(() => {
  jest.useRealTimers();
  sessionStorage.clear();
  window.history.replaceState({}, '', '/');
});

describe('one account after another in one tab (console #268)', () => {
  it("A1 an explicit logout lands on a plain /login: nothing of the open chat's address goes with it", () => {
    window.history.replaceState({}, '', ONE_CHAT);
    renderProvider();
    act(() => {
      mockLogout.onSuccess({ message: 'Logout successful' });
    });
    settle();
    expect(mockNavigate).toHaveBeenCalledWith('/login', { replace: true });
    expect(navigated()).not.toContain(MARKER);
    expect(navigated()).not.toContain('redirect_to');
  });

  it('A1b a logout whose request fails still lands on a plain /login', () => {
    window.history.replaceState({}, '', ONE_CHAT);
    renderProvider();
    act(() => {
      mockLogout.onError(new Error('network'));
    });
    settle();
    expect(mockNavigate).toHaveBeenCalledWith('/login', { replace: true });
    expect(navigated()).not.toContain(MARKER);
    expect(navigated()).not.toContain('redirect_to');
  });

  it("A2 a sign-in as another account than the tab's last follows the address's path, never its chat settings", () => {
    sessionStorage.setItem(SIGNED_IN_ACCOUNT_KEY, 'user-one');
    window.history.replaceState({}, '', `/login?redirect_to=${encodeURIComponent(ONE_CHAT)}`);
    renderProvider();
    signIn('user-two');
    expect(mockNavigate).toHaveBeenCalledWith('/c/new', { replace: true });
    expect(navigated()).not.toContain(MARKER);
    expect(navigated()).not.toContain('analyst');
    expectNoMessage();
    expect(sessionStorage.getItem(SIGNED_IN_ACCOUNT_KEY)).toBe('user-two');
  });

  it('A3 the same account signing in again, as after its session ran out, follows all of it (control)', () => {
    sessionStorage.setItem(SIGNED_IN_ACCOUNT_KEY, 'user-one');
    window.history.replaceState({}, '', `/login?redirect_to=${encodeURIComponent(ONE_CHAT)}`);
    renderProvider();
    signIn('user-one');
    expect(mockNavigate).toHaveBeenCalledWith(ONE_CHAT, { replace: true });
    expect(navigated()).toContain(ONE_TEXT);
  });

  it('A4 a sign-in in a tab with no account remembered follows the path and drops the chat settings', () => {
    window.history.replaceState({}, '', `/login?redirect_to=${encodeURIComponent(ONE_CHAT)}`);
    renderProvider();
    signIn('user-two');
    expect(mockNavigate).toHaveBeenCalledWith('/c/new', { replace: true });
    expect(navigated()).not.toContain(MARKER);
    expect(navigated()).not.toContain('analyst');
    expectNoMessage();
    expect(sessionStorage.getItem(SIGNED_IN_ACCOUNT_KEY)).toBe('user-two');
  });

  it('A5 a refreshed session that is another account follows the path and drops the chat settings', () => {
    sessionStorage.setItem(SIGNED_IN_ACCOUNT_KEY, 'user-one');
    window.history.replaceState({}, '', ONE_CHAT);
    renderProvider(true);
    expect(mockRefreshMutate).toHaveBeenCalledTimes(1);
    const [, refresh] = mockRefreshMutate.mock.calls[0] as [unknown, Options];
    act(() => {
      refresh.onSuccess({ user: { id: 'user-two', role: 'USER' }, token: 'token-two' });
    });
    settle();
    expect(mockNavigate).toHaveBeenCalledWith('/c/new', { replace: true });
    expect(navigated()).not.toContain(MARKER);
  });

  it("A6 a page opened while signed in, in a new tab, is not a sign-in: its link's settings stay (control)", () => {
    window.history.replaceState({}, '', ONE_CHAT);
    renderProvider(true);
    const [, refresh] = mockRefreshMutate.mock.calls[0] as [unknown, Options];
    act(() => {
      refresh.onSuccess({ user: { id: 'user-one', role: 'USER' }, token: 'token-one' });
    });
    settle();
    expect(mockNavigate).toHaveBeenCalledWith(ONE_CHAT, { replace: true });
  });

  it('A7 only the chat settings go: the path, any other query key and the hash stay', () => {
    expect(
      withoutChatSettings(
        '/c/abc?endpoint=MindStone&model=mindstone%2Fanalyst&promptPrefix=x&temperature=0.2&agent_id=a1&assistant_id=s1&spec=p&keep=1#part',
      ),
    ).toBe('/c/abc?keep=1#part');
    expect(withoutChatSettings('/c/new?promptPrefix=x')).toBe('/c/new');
    expect(withoutChatSettings('/c/new')).toBe('/c/new');
    expect(withoutChatSettings('/c/new?prompt=x&q=y&submit=true&keep=1')).toBe('/c/new?keep=1');
    expect(withoutChatSettings('/search?q=hello')).toBe('/search');
  });

  it('A8 a sign-in through another site in a tab with no account remembered follows the path and drops the settings', () => {
    sessionStorage.setItem(SESSION_KEY, ONE_CHAT);
    window.history.replaceState({}, '', '/oauth/success');
    renderProvider(true);
    const [, refresh] = mockRefreshMutate.mock.calls[0] as [unknown, Options];
    act(() => {
      refresh.onSuccess({ user: { id: 'user-two', role: 'USER' }, token: 'token-two' });
    });
    settle();
    expect(mockNavigate).toHaveBeenCalledWith('/c/new', { replace: true });
    expect(navigated()).not.toContain(MARKER);
    expectNoMessage();
  });
});
