/**
 * @jest-environment @happy-dom/jest-environment
 */
/**
 * One browser tab, one account after another (console #268): a model and settings are kept across a sign-in
 * only for the tab's last account.
 *
 *   A1  an explicit logout lands on a plain /login: nothing of the open chat's address goes with it
 *   A1b the same when the logout request fails
 *   A2  a sign-in as another account than the tab's last follows the address's path, never its chat settings
 *   A3  the same account signing in again, as after its session ran out, follows all of it (control)
 *   A4  a sign-in in a tab with no account remembered (a new tab opened with a sign-in link) drops the settings too
 *   A5  a refreshed session that is another account (signed in from another tab) drops them too
 *   A6  a page opened while signed in, in a new tab, is not a sign-in: its link's settings stay (control)
 *   A7  only the chat settings go: the path, any other query key and the hash stay
 *   A8  a sign-in through another site in a tab with no account remembered (the address the sign-in page stored)
 *       follows the path and drops the settings too
 *   A9  a sign-in through the form, then a refreshed session of the same account, is one account: the link is
 *       followed whole (control)
 *   A10 a refreshed session's user reads with its id, as a signed-in one's does
 *   A11 an account id that is empty or missing is never the same account as another
 *
 * The chat settings include `prompt`, `q` and `submit`: A2, A4, A5, A8 and A11 check them too, and A3 and A9 keep them.
 * A8 also checks that the signed-in user reads with its id.
 * Each sign-in, refresh and logout answer here is the real controller's (`fixtures/authAnswers.json`, held to the
 * controllers by `api/server/controllers/__tests__/authAnswerFixture.spec.js`).
 */
import React from 'react';
import { RecoilRoot } from 'recoil';
import { MemoryRouter } from 'react-router-dom';
import { render, act } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { TUser } from 'librechat-data-provider';
import type { ReactNode } from 'react';
import { SESSION_KEY, SIGNED_IN_ACCOUNT_KEY, withoutChatSettings } from '~/utils';
import { AuthContextProvider, useAuthContext } from '../AuthContext';
import authAnswers from './fixtures/authAnswers.json';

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

/** None of User one's text, `prompt=` or `submit` is anywhere the page was sent. */
function expectNoMessage() {
  expect(navigated()).not.toContain(ONE_TEXT);
  expect(navigated()).not.toContain('submit');
  expect(navigated()).not.toContain('prompt=');
}

/**
 * A real controller's sign-in or refresh answer for `account`: its user's id fields, whichever of `_id` and `id` the
 * answer carries, hold `account`.
 */
function answerFor(name: 'login' | 'refresh', account: string) {
  const user: Record<string, unknown> = { ...authAnswers[name].user };
  for (const key of ['_id', 'id']) {
    if (key in user) user[key] = account;
  }
  return { ...authAnswers[name], user, token: `token-${account}` };
}

/** The user the page reads from the auth context, as every reader of the signed-in user does. */
let readUser: TUser | undefined;
function ReadUser() {
  readUser = useAuthContext().user;
  return null;
}

function renderProvider(live = false, children: ReactNode = <div />) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <RecoilRoot>
        <MemoryRouter>
          <AuthContextProvider authConfig={{ loginRedirect: '/login', test: !live }}>
            {children}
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
    mockLogin.onSuccess(answerFor('login', id));
  });
  settle();
}

/** The page's refresh, the `call`th since the test began, answers as `account`. */
function refreshAs(account: string, call = 0) {
  const [, refresh] = mockRefreshMutate.mock.calls[call] as [unknown, Options];
  act(() => {
    refresh.onSuccess(answerFor('refresh', account));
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
  readUser = undefined;
});

describe('one account after another in one tab (console #268)', () => {
  it("A1 an explicit logout lands on a plain /login: nothing of the open chat's address goes with it", () => {
    window.history.replaceState({}, '', ONE_CHAT);
    renderProvider();
    act(() => {
      mockLogout.onSuccess(authAnswers.logout);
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
    refreshAs('user-two');
    expect(mockNavigate).toHaveBeenCalledWith('/c/new', { replace: true });
    expect(navigated()).not.toContain(MARKER);
    expect(navigated()).not.toContain('analyst');
    expectNoMessage();
    expect(sessionStorage.getItem(SIGNED_IN_ACCOUNT_KEY)).toBe('user-two');
  });

  it("A6 a page opened while signed in, in a new tab, is not a sign-in: its link's settings stay (control)", () => {
    window.history.replaceState({}, '', ONE_CHAT);
    renderProvider(true);
    refreshAs('user-one');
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
    renderProvider(true, <ReadUser />);
    refreshAs('user-two');
    expect(mockNavigate).toHaveBeenCalledWith('/c/new', { replace: true });
    expect(navigated()).not.toContain(MARKER);
    expectNoMessage();
    expect(readUser?.id).toBe('user-two');
  });

  it('A9 a sign-in through the form, then a refreshed session of the same account, is one account: the link is followed whole (control)', () => {
    window.history.replaceState({}, '', '/login');
    const first = renderProvider(true);
    signIn('user-one');
    expect(sessionStorage.getItem(SIGNED_IN_ACCOUNT_KEY)).toBe('user-one');
    first.unmount();
    mockNavigate.mockClear();
    // The tab then opens User one's link: the page loads again and its session is refreshed.
    window.history.replaceState({}, '', ONE_CHAT);
    renderProvider(true);
    refreshAs('user-one', mockRefreshMutate.mock.calls.length - 1);
    expect(mockNavigate).toHaveBeenCalledWith(ONE_CHAT, { replace: true });
    expect(navigated()).toContain(ONE_TEXT);
    expect(sessionStorage.getItem(SIGNED_IN_ACCOUNT_KEY)).toBe('user-one');
  });

  it("A10 a refreshed session's user reads with its id, as a signed-in one's does", () => {
    window.history.replaceState({}, '', '/c/new');
    renderProvider(true, <ReadUser />);
    refreshAs('user-two');
    expect(readUser?.id).toBe('user-two');
  });

  it('A11 an account id that is empty or missing is never the same account as another: the path is followed and the settings drop', () => {
    const cases: Array<{ remembered: string; ids: 'empty' | 'missing' }> = [
      { remembered: 'user-one', ids: 'empty' },
      { remembered: 'user-one', ids: 'missing' },
      { remembered: '', ids: 'missing' },
      { remembered: '', ids: 'empty' },
    ];
    for (const { remembered, ids } of cases) {
      sessionStorage.clear();
      mockNavigate.mockClear();
      sessionStorage.setItem(SIGNED_IN_ACCOUNT_KEY, remembered);
      window.history.replaceState({}, '', `/login?redirect_to=${encodeURIComponent(ONE_CHAT)}`);
      const view = renderProvider();
      const answer = answerFor('login', 'user-two');
      const user: Record<string, unknown> = { ...answer.user };
      for (const key of ['_id', 'id']) {
        if (ids === 'empty') user[key] = '';
        else delete user[key];
      }
      act(() => {
        mockLogin.onSuccess({ ...answer, user });
      });
      settle();
      expect(mockNavigate).toHaveBeenCalledWith('/c/new', { replace: true });
      expect(navigated()).not.toContain(MARKER);
      expectNoMessage();
      expect(sessionStorage.getItem(SIGNED_IN_ACCOUNT_KEY)).toBe(remembered);
      view.unmount();
    }
  });
});
