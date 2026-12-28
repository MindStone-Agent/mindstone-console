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
 *   A12 a page load whose refreshed session is another account than the tab's last, or has no account id, starts
 *       without the last account's saved chat setup and drafts: they are gone before the first signed-in render
 *   A13 a page load as the tab's last account, or in a tab with no account remembered, keeps them (control)
 *   A14 a first page load in the browser, with no owner of its saved data written and none of it saved, clears nothing
 *       (control)
 *   A15 saved data with no owner written (saved before the owner was kept) is cleared once, and the owner is written
 *   A16 a page load as another account than the saved data's owner, in a tab with no account remembered, waits for
 *       a clear slower than the 50 ms sign-in wait before it signs in
 *   A17 a clear that fails still leaves none of the last account's chat setup and drafts at the sign-in
 *   A18 a key that holds nothing of one account's own (the app title, a display preference), alone and with no
 *       owner written, clears nothing, and the owner is written as usual
 *   A19 a tab signed in as one account saves none of its chat setup, drafts, toggles or pins once the browser's
 *       saved data belongs to another account (signed in elsewhere)
 *   A20 the same once the browser's saved data has no owner (signed out elsewhere)
 *   A21 the same saves land while the saved data's owner is the tab's own account (control)
 *   A22 a tab reloaded as the account that signed in elsewhere (the saved data's owner) holds none of the last
 *       account's work from its session: the tab's last account clears every per-user sessionStorage key, keeps
 *       the others, and leaves localStorage to its owner
 *   A23 the same reload keeps the new account's own draft and chat setup, saved in localStorage from its own tab
 *   A24 a page load as the tab's last account still clears localStorage when its owner is another account
 *       (a regression pin: before the marker was limited to sessionStorage, either check cleared this case)
 *   A25 a form sign-in whose answer arrives after another tab saved its account's data meanwhile starts without it
 *   A26 a logout, then a form sign-in as another account in the same tab, drops the tab's own session work, and it
 *       stays gone after the new account's page load
 *   A27 a form sign-in writes its account as the owner of the saved data (a regression pin)
 *   A28 the file ids of sent pastes are kept: they stay through a page load as another account and through the first
 *       load after this update, and a tab whose other saves are refused still saves them
 *   A29 each tab's presence record, which names the files attached in that tab, is the account's saved data: cleared
 *       on a page load as another account and on the first load after this update, and a tab saves none while
 *       another account owns the saved data
 *   A28b a tab whose other saves are refused writes the mark of a paste it sent, and reads it back
 *   A30 the owner written over none clears the saved data first
 *   A31 a sign-in in this tab as another account, whose own favorites read fails, saves only its own favorite
 *   A32 a logout, then a form sign-in as another account in the same tab: the MCP pin and server choices read the
 *       new account's own
 *   A33 her logout, then her own sign-in by the form in the same tab and a reload, keep the mark of a paste she sent
 *       and its pending discard
 *   A34 a logout, then a form sign-in as another account in the same tab: the speech settings in memory are the new
 *       account's defaults, and the reset saves nothing
 *   A35 the prompt settings that act on a save or a choice (a new version made the production one, a chosen prompt
 *       sent at once) go with a page load as another account and stay with one as the same account
 *   A36 the custom keyboard shortcuts and the default for a message sent during a run go the same way
 *   TS0 a signed-in tab makes no deletion on its own once a save of its per-user data is refused, for the rest of the
 *       page; a signed-out tab's refused save doesn't stop them
 *
 * The chat settings include `prompt`, `q` and `submit`: A2, A4, A5, A8 and A11 check them too, and A3 and A9 keep them.
 * A8 also checks that the signed-in user reads with its id.
 * Each sign-in, refresh and logout answer here is the real controller's (`fixtures/authAnswers.json`, held to the
 * controllers by `api/server/controllers/__tests__/authAnswerFixture.spec.js`).
 */
import React from 'react';
import { getDefaultStore } from 'jotai';
import { MemoryRouter } from 'react-router-dom';
import { render, act } from '@testing-library/react';
import { RecoilRoot, useRecoilState, useSetRecoilState } from 'recoil';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  Constants,
  FileSources,
  LocalStorageKeys,
  LOCAL_STORAGE_KEYS_NOT_PER_USER,
} from 'librechat-data-provider';
import type { TConversation, TUser } from 'librechat-data-provider';
import type { RecoilState } from 'recoil';
import type { ReactNode } from 'react';
import {
  setDraft,
  SESSION_KEY,
  setTimestamp,
  setFilesDraft,
  isPasteSubmitted,
  markPasteSubmitted,
  recordStorageOwner,
  setStorageTabAccount,
  markPastedTextFile,
  publishTabAttachmentIds,
  retainFileDeletion,
  loadPendingDiscardIds,
  storePendingDiscardIds,
  isPastedTextFileMarked,
  withoutChatSettings,
  SIGNED_IN_ACCOUNT_KEY,
  storeEndpointSettings,
  updateLastSelectedModel,
  openFileDeletionRetention,
  takeRetainedFileDeletions,
  clearRetainedFileDeletion,
} from '~/utils';
import {
  PER_USER_SESSION_STORAGE_KEYS,
  SESSION_STORAGE_KEYS_NOT_PER_USER,
} from '~/utils/tabSessionStorage';
import {
  clearLocalStorage,
  saveLocalStorageItem,
  resetStorageGuardForTests,
} from '~/utils/localStorage';
import { AuthContextProvider, useAuthContext } from '../AuthContext';
import { mcpPinnedAtom, mcpValuesAtomFamily } from '~/store/mcp';
import useLocalStorageAlt from '~/hooks/useLocalStorageAlt';
import authAnswers from './fixtures/authAnswers.json';
import { favoritesAtom } from '~/store/favorites';
import useFavorites from '~/hooks/useFavorites';
import store from '~/store';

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
const mockUpdateFavorites = jest.fn();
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
  /** The favorites read fails, and their save is counted (A31). */
  useGetFavoritesQuery: jest.fn(() => ({
    data: undefined,
    isError: true,
    error: new Error('favorites read failed'),
    refetch: jest.fn(),
  })),
  useUpdateFavoritesMutation: jest.fn(() => ({ mutateAsync: mockUpdateFavorites })),
}));

/** The page's clear, counted, run as written unless a test stands in for it (`real` runs the written one). */
let mockClearCalls = 0;
let mockClearStandIn: ((real: () => Promise<void>) => Promise<void>) | undefined;
jest.mock('../Config/useClearStates', () => {
  const actual = jest.requireActual('../Config/useClearStates');
  return {
    __esModule: true,
    default: () => {
      const real = actual.default() as (...args: unknown[]) => Promise<void>;
      return (...args: unknown[]) => {
        mockClearCalls += 1;
        return mockClearStandIn ? mockClearStandIn(() => real(...args)) : real(...args);
      };
    },
  };
});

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
async function refreshAs(account: string, call = 0) {
  const [, refresh] = mockRefreshMutate.mock.calls[call] as [unknown, Options];
  await act(async () => {
    refresh.onSuccess(answerFor('refresh', account));
    // Whatever the page awaits before it signs the user in.
    for (let i = 0; i < 50; i += 1) await Promise.resolve();
  });
  settle();
}

/** User one's draft in the new chat's box. */
const ONE_DRAFT = 'MARKER-ONE-DRAFT';
const DRAFT_KEY = `${LocalStorageKeys.TEXT_DRAFT}${Constants.NEW_CONVO}`;
const SETUP_KEY = `${LocalStorageKeys.LAST_CONVO_SETUP}_0`;
/** The account the saved data belongs to, for every tab. */
const OWNER_KEY = LocalStorageKeys.STORAGE_OWNER;
/** The keys that hold nothing of one account's own. */
const KEPT_KEYS = Object.keys(LOCAL_STORAGE_KEYS_NOT_PER_USER);

/** What User one's tab leaves in storage: her draft, and her new chat's agent and instructions. */
function leaveOnesStorage() {
  localStorage.setItem(DRAFT_KEY, ONE_DRAFT);
  localStorage.setItem(
    SETUP_KEY,
    JSON.stringify({ endpoint: 'MindStone', model: 'mindstone/analyst', promptPrefix: MARKER }),
  );
  localStorage.setItem(
    LocalStorageKeys.LAST_MODEL,
    JSON.stringify({ MindStone: 'mindstone/analyst' }),
  );
}

/** Everything in localStorage, as one text. */
const storageText = () =>
  JSON.stringify(Object.keys(localStorage).map((key) => [key, localStorage.getItem(key)]));

/** localStorage as the first render with a signed-in user saw it. */
let firstSignedIn: string | undefined;
function FirstSignedIn() {
  const { isAuthenticated } = useAuthContext();
  if (isAuthenticated && firstSignedIn === undefined) firstSignedIn = storageText();
  return null;
}
/** What the first signed-in render saw, read after the test's own resets. */
const firstRender = (): string | undefined => firstSignedIn;

beforeEach(() => {
  jest.useFakeTimers();
  jest.clearAllMocks();
  sessionStorage.clear();
  localStorage.clear();
  mockClearCalls = 0;
  mockClearStandIn = undefined;
});

afterEach(() => {
  resetStorageGuardForTests();
  jest.useRealTimers();
  sessionStorage.clear();
  localStorage.clear();
  window.history.replaceState({}, '', '/');
  readUser = undefined;
  firstSignedIn = undefined;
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

  it('A5 a refreshed session that is another account follows the path and drops the chat settings', async () => {
    sessionStorage.setItem(SIGNED_IN_ACCOUNT_KEY, 'user-one');
    window.history.replaceState({}, '', ONE_CHAT);
    renderProvider(true);
    expect(mockRefreshMutate).toHaveBeenCalledTimes(1);
    await refreshAs('user-two');
    expect(mockNavigate).toHaveBeenCalledWith('/c/new', { replace: true });
    expect(navigated()).not.toContain(MARKER);
    expect(navigated()).not.toContain('analyst');
    expectNoMessage();
    expect(sessionStorage.getItem(SIGNED_IN_ACCOUNT_KEY)).toBe('user-two');
  });

  it("A6 a page opened while signed in, in a new tab, is not a sign-in: its link's settings stay (control)", async () => {
    window.history.replaceState({}, '', ONE_CHAT);
    renderProvider(true);
    await refreshAs('user-one');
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

  it('A8 a sign-in through another site in a tab with no account remembered follows the path and drops the settings', async () => {
    sessionStorage.setItem(SESSION_KEY, ONE_CHAT);
    window.history.replaceState({}, '', '/oauth/success');
    renderProvider(true, <ReadUser />);
    await refreshAs('user-two');
    expect(mockNavigate).toHaveBeenCalledWith('/c/new', { replace: true });
    expect(navigated()).not.toContain(MARKER);
    expectNoMessage();
    expect(readUser?.id).toBe('user-two');
  });

  it('A9 a sign-in through the form, then a refreshed session of the same account, is one account: the link is followed whole (control)', async () => {
    window.history.replaceState({}, '', '/login');
    const first = renderProvider(true);
    signIn('user-one');
    expect(sessionStorage.getItem(SIGNED_IN_ACCOUNT_KEY)).toBe('user-one');
    first.unmount();
    mockNavigate.mockClear();
    // The tab then opens User one's link: the page loads again and its session is refreshed.
    window.history.replaceState({}, '', ONE_CHAT);
    renderProvider(true);
    await refreshAs('user-one', mockRefreshMutate.mock.calls.length - 1);
    expect(mockNavigate).toHaveBeenCalledWith(ONE_CHAT, { replace: true });
    expect(navigated()).toContain(ONE_TEXT);
    expect(sessionStorage.getItem(SIGNED_IN_ACCOUNT_KEY)).toBe('user-one');
  });

  it("A10 a refreshed session's user reads with its id, as a signed-in one's does", async () => {
    window.history.replaceState({}, '', '/c/new');
    renderProvider(true, <ReadUser />);
    await refreshAs('user-two');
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

  it("A12 a page load as another account than the tab's last, or with no account id, starts without the last account's chat setup and drafts", async () => {
    for (const account of ['user-two', '']) {
      sessionStorage.clear();
      localStorage.clear();
      mockRefreshMutate.mockClear();
      firstSignedIn = undefined;
      sessionStorage.setItem(SIGNED_IN_ACCOUNT_KEY, 'user-one');
      localStorage.setItem(OWNER_KEY, 'user-one');
      leaveOnesStorage();
      window.history.replaceState({}, '', '/c/new');
      const view = renderProvider(true, <FirstSignedIn />);
      await refreshAs(account);
      expect([account, typeof firstRender()]).toEqual([account, 'string']);
      for (const text of [ONE_DRAFT, 'analyst', MARKER]) {
        // Gone before anything renders for the new account, and still gone after.
        expect([account, text, firstRender()?.includes(text)]).toEqual([account, text, false]);
        expect([account, text, storageText().includes(text)]).toEqual([account, text, false]);
      }
      expect([account, localStorage.getItem(DRAFT_KEY), localStorage.getItem(SETUP_KEY)]).toEqual([
        account,
        null,
        null,
      ]);
      expect(sessionStorage.getItem(SIGNED_IN_ACCOUNT_KEY)).toBe(
        account === '' ? 'user-one' : account,
      );
      view.unmount();
    }
  });

  it('A13 a page load as the same account, in its tab or in a new tab with no account remembered, keeps its chat setup and drafts (control)', async () => {
    for (const remembered of ['user-one', null]) {
      sessionStorage.clear();
      localStorage.clear();
      mockRefreshMutate.mockClear();
      firstSignedIn = undefined;
      if (remembered != null) sessionStorage.setItem(SIGNED_IN_ACCOUNT_KEY, remembered);
      localStorage.setItem(OWNER_KEY, 'user-one');
      leaveOnesStorage();
      window.history.replaceState({}, '', '/c/new');
      const view = renderProvider(true, <FirstSignedIn />);
      await refreshAs('user-one');
      for (const text of [ONE_DRAFT, 'analyst', MARKER]) {
        expect([remembered, text, firstRender()?.includes(text)]).toEqual([remembered, text, true]);
        expect([remembered, text, storageText().includes(text)]).toEqual([remembered, text, true]);
      }
      view.unmount();
    }
  });

  it('A35 the prompt settings that act on a save or a choice go with a page load as another account, and stay with one as the same account', async () => {
    for (const [account, kept] of [
      ['user-two', false],
      ['user-one', true],
    ] as const) {
      sessionStorage.clear();
      localStorage.clear();
      mockRefreshMutate.mockClear();
      sessionStorage.setItem(SIGNED_IN_ACCOUNT_KEY, 'user-one');
      localStorage.setItem(OWNER_KEY, 'user-one');
      localStorage.setItem(LocalStorageKeys.ALWAYS_MAKE_PROD, 'false');
      localStorage.setItem(LocalStorageKeys.AUTO_SEND_PROMPTS, 'false');
      window.history.replaceState({}, '', '/c/new');
      const view = renderProvider(true);
      await refreshAs(account);
      const left = [LocalStorageKeys.ALWAYS_MAKE_PROD, LocalStorageKeys.AUTO_SEND_PROMPTS].map(
        (key) => localStorage.getItem(key),
      );
      expect([account, left]).toEqual([account, kept ? ['false', 'false'] : [null, null]]);
      view.unmount();
    }
  });

  it('A36 the custom keyboard shortcuts and the default for a message sent during a run go with a page load as another account, and stay with one as the same account', async () => {
    for (const [account, kept] of [
      ['user-two', false],
      ['user-one', true],
    ] as const) {
      sessionStorage.clear();
      localStorage.clear();
      mockRefreshMutate.mockClear();
      sessionStorage.setItem(SIGNED_IN_ACCOUNT_KEY, 'user-one');
      localStorage.setItem(OWNER_KEY, 'user-one');
      localStorage.setItem(LocalStorageKeys.CUSTOM_KEYBOARD_SHORTCUTS, '{"archive":"mod+a"}');
      localStorage.setItem(LocalStorageKeys.STEER_INTERRUPTS_BY_DEFAULT, 'true');
      window.history.replaceState({}, '', '/c/new');
      const view = renderProvider(true);
      await refreshAs(account);
      const left = [
        LocalStorageKeys.CUSTOM_KEYBOARD_SHORTCUTS,
        LocalStorageKeys.STEER_INTERRUPTS_BY_DEFAULT,
      ].map((key) => localStorage.getItem(key));
      expect([account, left]).toEqual([
        account,
        kept ? ['{"archive":"mod+a"}', 'true'] : [null, null],
      ]);
      view.unmount();
    }
  });

  it('A14 a first page load, with no owner of the saved data and none of it saved, clears nothing (control)', async () => {
    // A key that isn't one of the code's per-user keys.
    localStorage.setItem('outsideThePerUserKeys', 'kept');
    window.history.replaceState({}, '', '/c/new');
    renderProvider(true, <FirstSignedIn />);
    await refreshAs('user-one');
    expect(typeof firstRender()).toBe('string');
    expect(mockClearCalls).toBe(0);
    expect(localStorage.getItem('outsideThePerUserKeys')).toBe('kept');
  });

  it('A15 saved data with no owner written is cleared once before the first signed-in render, and the owner is written', async () => {
    leaveOnesStorage();
    window.history.replaceState({}, '', '/c/new');
    const view = renderProvider(true, <FirstSignedIn />);
    await refreshAs('user-one');
    expect(typeof firstRender()).toBe('string');
    for (const text of [ONE_DRAFT, 'analyst', MARKER]) {
      expect([text, firstRender()?.includes(text)]).toEqual([text, false]);
    }
    expect(mockClearCalls).toBe(1);
    expect(localStorage.getItem(OWNER_KEY)).toBe('user-one');
    view.unmount();
    // Each of the code's own per-user keys, alone, counts as saved data.
    const perUser = (Object.values(LocalStorageKeys) as string[]).filter(
      (key) => key !== OWNER_KEY && !KEPT_KEYS.includes(key),
    );
    expect(perUser.length).toBeGreaterThan(20);
    for (const key of perUser) {
      sessionStorage.clear();
      localStorage.clear();
      mockRefreshMutate.mockClear();
      mockClearCalls = 0;
      localStorage.setItem(key, '{}');
      const each = renderProvider(true);
      await refreshAs('user-one');
      expect([key, mockClearCalls, localStorage.getItem(OWNER_KEY)]).toEqual([key, 1, 'user-one']);
      each.unmount();
    }
  });

  it("A16 a page load as another account than the saved data's owner, in a new tab, waits for a slow clear before it signs in", async () => {
    localStorage.setItem(OWNER_KEY, 'user-one');
    leaveOnesStorage();
    let clearEnded = false;
    mockClearStandIn = async (real) => {
      await new Promise((resolve) => setTimeout(resolve, 200));
      await real();
      clearEnded = true;
    };
    let endedAtFirstRender: boolean | undefined;
    function ClearEndedAtFirstRender() {
      const { isAuthenticated } = useAuthContext();
      if (isAuthenticated && endedAtFirstRender === undefined) endedAtFirstRender = clearEnded;
      return null;
    }
    window.history.replaceState({}, '', '/c/new');
    renderProvider(
      true,
      <>
        <FirstSignedIn />
        <ClearEndedAtFirstRender />
      </>,
    );
    await refreshAs('user-two');
    // 100 ms on, past the 50 ms sign-in wait: the clear is still running, and nothing is signed in.
    expect(firstRender()).toBeUndefined();
    await act(async () => {
      jest.advanceTimersByTime(200);
      for (let i = 0; i < 50; i += 1) await Promise.resolve();
    });
    settle();
    expect(typeof firstRender()).toBe('string');
    expect(endedAtFirstRender).toBe(true);
    for (const text of [ONE_DRAFT, 'analyst', MARKER]) {
      expect([text, firstRender()?.includes(text)]).toEqual([text, false]);
    }
    expect(localStorage.getItem(OWNER_KEY)).toBe('user-two');
  });

  it("A17 a clear that fails still leaves none of the last account's chat setup and drafts at the sign-in", async () => {
    sessionStorage.setItem(SIGNED_IN_ACCOUNT_KEY, 'user-one');
    localStorage.setItem(OWNER_KEY, 'user-one');
    leaveOnesStorage();
    mockClearStandIn = () => Promise.reject(new Error('clear failed'));
    const logged = jest.spyOn(console, 'error').mockImplementation(() => undefined);
    window.history.replaceState({}, '', '/c/new');
    const view = renderProvider(true, <FirstSignedIn />);
    await refreshAs('user-two');
    expect(mockClearCalls).toBe(1);
    expect(typeof firstRender()).toBe('string');
    for (const text of [ONE_DRAFT, 'analyst', MARKER]) {
      expect([text, firstRender()?.includes(text)]).toEqual([text, false]);
    }
    expect(localStorage.getItem(OWNER_KEY)).toBe('user-two');
    // The same failed clear while a sign-out to another site begins: the sign-in stops before the owner is written,
    // so only the clear's own `finally` leaves her chat setup gone.
    view.unmount();
    sessionStorage.clear();
    localStorage.clear();
    mockRefreshMutate.mockClear();
    firstSignedIn = undefined;
    sessionStorage.setItem(SIGNED_IN_ACCOUNT_KEY, 'user-one');
    localStorage.setItem(OWNER_KEY, 'user-one');
    leaveOnesStorage();
    const replaced = jest.spyOn(window.location, 'replace').mockImplementation(() => undefined);
    mockClearStandIn = () => {
      mockLogout.onSuccess({ ...authAnswers.logout, redirect: 'https://idp.example.com/logout' });
      return Promise.reject(new Error('clear failed'));
    };
    renderProvider(true, <FirstSignedIn />);
    await refreshAs('user-two');
    expect(replaced).toHaveBeenCalledWith('https://idp.example.com/logout');
    expect(firstRender()).toBeUndefined();
    for (const text of ['analyst', MARKER]) {
      expect([text, storageText().includes(text)]).toEqual([text, false]);
    }
    replaced.mockRestore();
    logged.mockRestore();
  });

  it("A18 a key that holds nothing of one account's own, alone with no owner written, clears nothing, and the owner is written", async () => {
    expect(KEPT_KEYS[0]).toBe(LocalStorageKeys.APP_TITLE);
    for (const key of KEPT_KEYS) {
      sessionStorage.clear();
      localStorage.clear();
      mockRefreshMutate.mockClear();
      mockClearCalls = 0;
      localStorage.setItem(key, 'kept');
      const view = renderProvider(true);
      await refreshAs('user-one');
      expect([
        key,
        mockClearCalls,
        localStorage.getItem(key),
        localStorage.getItem(OWNER_KEY),
      ]).toEqual([key, 0, 'kept', 'user-one']);
      view.unmount();
    }
  });

  /** The new chat's draft id. */
  const NEW_CHAT: string = Constants.NEW_CONVO;
  /** A tool toggle's pin, as the toggle keeps it. */
  const PIN_KEY = `${LocalStorageKeys.LAST_CODE_TOGGLE_}pinned`;
  /** Each key the page's saves below write, as the signed-in page writes them. */
  const SAVED_KEYS = [
    DRAFT_KEY,
    `${LocalStorageKeys.FILES_DRAFT}${Constants.NEW_CONVO}`,
    SETUP_KEY,
    LocalStorageKeys.LAST_MODEL,
    LocalStorageKeys.LAST_SPEC,
    LocalStorageKeys.LAST_TOOLS,
    `${LocalStorageKeys.AGENT_ID_PREFIX}0`,
    `${LocalStorageKeys.LAST_CODE_TOGGLE_}${Constants.NEW_CONVO}_TIMESTAMP`,
    LocalStorageKeys.PIN_MCP_,
    PIN_KEY,
  ];
  /** The per-user keys in localStorage, the owner left out. */
  const perUserKeysSaved = () =>
    Object.keys(localStorage)
      .filter((key) => key !== OWNER_KEY && !KEPT_KEYS.includes(key))
      .filter((key) =>
        (Object.values(LocalStorageKeys) as string[]).some((prefix) => key.startsWith(prefix)),
      )
      .sort();

  /** The signed-in page's own saves: a draft, a files draft, the chat setup and model, a toggle, the pins. */
  let runSaves: (() => void) | undefined;
  function Saves() {
    const setConversation = useSetRecoilState(store.conversationByIndex(0));
    const [, setPin] = useLocalStorageAlt<boolean>(PIN_KEY, false);
    runSaves = () => {
      setDraft({ id: NEW_CHAT, value: ONE_DRAFT });
      setFilesDraft(NEW_CHAT, { fileIds: ['file-one'], pendingPastes: {} });
      const conversation = {
        conversationId: NEW_CHAT,
        endpoint: 'MindStone',
        model: 'mindstone/analyst',
        spec: 'analyst',
        agent_id: 'agent_one',
        tools: ['web_search'],
        promptPrefix: MARKER,
      } as unknown as TConversation;
      storeEndpointSettings(conversation);
      updateLastSelectedModel({ endpoint: 'MindStone', model: 'mindstone/analyst' });
      setTimestamp(`${LocalStorageKeys.LAST_CODE_TOGGLE_}${Constants.NEW_CONVO}`);
      getDefaultStore().set(mcpPinnedAtom, false);
      setPin(true);
      setConversation(conversation);
    };
    return null;
  }
  function SavesWhenSignedIn() {
    const { isAuthenticated } = useAuthContext();
    return isAuthenticated ? <Saves /> : null;
  }

  /** Signs the tab in as `user-one`, sets the browser's saved data's owner to `owner`, and runs the page's saves on
   * a storage that holds no per-user key but the owner. */
  async function savesWithOwner(owner: string | null) {
    runSaves = undefined;
    window.history.replaceState({}, '', '/c/new');
    const view = renderProvider(true, <SavesWhenSignedIn />);
    await refreshAs('user-one');
    expect(localStorage.getItem(OWNER_KEY)).toBe('user-one');
    expect(typeof runSaves).toBe('function');
    localStorage.clear();
    if (owner != null) localStorage.setItem(OWNER_KEY, owner);
    await act(async () => {
      runSaves?.();
      for (let i = 0; i < 50; i += 1) await Promise.resolve();
    });
    settle();
    return view;
  }

  it('A19 a tab signed in as one account saves none of its chat setup, drafts, toggles or pins once the saved data belongs to another account', async () => {
    const view = await savesWithOwner('user-two');
    expect(perUserKeysSaved()).toEqual([]);
    expect(storageText()).not.toContain('analyst');
    expect(localStorage.getItem(OWNER_KEY)).toBe('user-two');
    view.unmount();
  });

  it('A20 a tab signed in as one account saves none of them once the saved data has no owner (signed out elsewhere)', async () => {
    const view = await savesWithOwner(null);
    expect(perUserKeysSaved()).toEqual([]);
    expect(storageText()).not.toContain('analyst');
    expect(localStorage.getItem(OWNER_KEY)).toBeNull();
    view.unmount();
  });

  it("A21 the same saves land while the saved data's owner is the tab's own account (control)", async () => {
    const view = await savesWithOwner('user-one');
    const saved = perUserKeysSaved();
    for (const key of SAVED_KEYS) {
      expect([key, saved.includes(key)]).toEqual([key, true]);
    }
    expect(localStorage.getItem(SETUP_KEY)).toContain('mindstone/analyst');
    view.unmount();
  });

  it("A22 a tab reloaded as the account that signed in elsewhere holds none of the last account's work from its session", async () => {
    // User one's tab: its last account, and a file deletion of hers waiting for a retry, kept in the tab's session.
    sessionStorage.setItem(SIGNED_IN_ACCOUNT_KEY, 'user-one');
    openFileDeletionRetention();
    retainFileDeletion({
      file_id: 'file-one',
      embedded: false,
      filepath: '/uploads/user-one/file-one.txt',
      source: FileSources.local,
    });
    expect(takeRetainedFileDeletions().map((record) => record.file_id)).toEqual(['file-one']);
    // A paste of hers, marked in the tab's memory as well as its session.
    markPastedTextFile('her-paste');
    expect(isPastedTextFileMarked('her-paste')).toBe(true);
    // Every other per-user key of the tab's session, and every kept one, with a value of its own.
    const perUserKeys = Object.keys(PER_USER_SESSION_STORAGE_KEYS).filter(
      (key) => key !== 'librechat-retained-file-deletions',
    );
    const keptKeys = Object.keys(SESSION_STORAGE_KEYS_NOT_PER_USER).filter(
      (key) => key !== SIGNED_IN_ACCOUNT_KEY,
    );
    expect(perUserKeys.length).toBeGreaterThan(5);
    for (const key of [...perUserKeys, ...keptKeys]) sessionStorage.setItem(`${key}x`, 'one');
    // User two signed in by the form in another tab: the browser's saved data is his.
    localStorage.setItem(OWNER_KEY, 'user-two');
    window.history.replaceState({}, '', '/c/new');
    renderProvider(true, <FirstSignedIn />);
    await refreshAs('user-two');
    expect(typeof firstRender()).toBe('string');
    // The owner is his, so localStorage isn't cleared.
    expect(mockClearCalls).toBe(0);
    expect(takeRetainedFileDeletions()).toEqual([]);
    // Retention is open for the new session: a failed deletion of the new account is kept for its retry.
    retainFileDeletion({
      file_id: 'his-file',
      embedded: false,
      filepath: '/uploads/user-two/his-file.txt',
      source: FileSources.local,
    });
    expect(takeRetainedFileDeletions().map((record) => record.file_id)).toEqual(['his-file']);
    clearRetainedFileDeletion('his-file');
    expect(isPastedTextFileMarked('her-paste')).toBe(false);
    expect(JSON.stringify(Object.entries(sessionStorage))).not.toContain('file-one');
    for (const key of perUserKeys) {
      expect([key, sessionStorage.getItem(`${key}x`)]).toEqual([key, null]);
    }
    for (const key of keptKeys) {
      expect([key, sessionStorage.getItem(`${key}x`)]).toEqual([key, 'one']);
    }
    expect(localStorage.getItem(OWNER_KEY)).toBe('user-two');
  });

  it("A23 a tab reloaded as the account that signed in elsewhere keeps that account's own draft and chat setup", async () => {
    // User one's tab, while User two signed in by the form in another tab and saved a draft and a setup there.
    const twoDraft = 'MARKER-TWO-DRAFT';
    sessionStorage.setItem(SIGNED_IN_ACCOUNT_KEY, 'user-one');
    localStorage.setItem(OWNER_KEY, 'user-two');
    localStorage.setItem(DRAFT_KEY, twoDraft);
    localStorage.setItem(
      SETUP_KEY,
      JSON.stringify({ endpoint: 'MindStone', model: 'mindstone/default', promptPrefix: 'TWO' }),
    );
    window.history.replaceState({}, '', '/c/new');
    renderProvider(true, <FirstSignedIn />);
    await refreshAs('user-two');
    expect(typeof firstRender()).toBe('string');
    expect(firstRender()).toContain(twoDraft);
    expect(firstRender()).toContain('mindstone/default');
    expect(mockClearCalls).toBe(0);
    expect(localStorage.getItem(DRAFT_KEY)).toBe(twoDraft);
    expect(localStorage.getItem(SETUP_KEY)).toContain('mindstone/default');
    expect(localStorage.getItem(OWNER_KEY)).toBe('user-two');
    expect(sessionStorage.getItem(SIGNED_IN_ACCOUNT_KEY)).toBe('user-two');
  });

  it("A24 a page load as the tab's last account still clears localStorage when its owner is another account (regression pin)", async () => {
    sessionStorage.setItem(SIGNED_IN_ACCOUNT_KEY, 'user-two');
    localStorage.setItem(OWNER_KEY, 'user-one');
    leaveOnesStorage();
    window.history.replaceState({}, '', '/c/new');
    renderProvider(true, <FirstSignedIn />);
    await refreshAs('user-two');
    expect(typeof firstRender()).toBe('string');
    for (const text of [ONE_DRAFT, 'analyst', MARKER]) {
      expect([text, firstRender()?.includes(text)]).toEqual([text, false]);
    }
    expect(mockClearCalls).toBe(1);
    expect(localStorage.getItem(OWNER_KEY)).toBe('user-two');
  });

  it('A25 a form sign-in whose answer arrives after another tab saved its account data meanwhile starts without it', async () => {
    window.history.replaceState({}, '', '/login');
    renderProvider(true, <FirstSignedIn />);
    // The sign-in's own clear ran when it was sent; a page load as User one in another tab then wrote her owner and
    // her chat setup before the answer arrived.
    localStorage.setItem(OWNER_KEY, 'user-one');
    leaveOnesStorage();
    act(() => {
      mockLogin.onSuccess(answerFor('login', 'user-two'));
    });
    settle();
    expect(typeof firstRender()).toBe('string');
    for (const text of [ONE_DRAFT, 'analyst', MARKER]) {
      expect([text, firstRender()?.includes(text)]).toEqual([text, false]);
    }
    expect(localStorage.getItem(OWNER_KEY)).toBe('user-two');
  });

  it("A26 a logout, then a form sign-in as another account in the same tab, drops the tab's own session work", async () => {
    // User one signed in in this tab, with her session work: every listed per-user key, a pending discard, a paste
    // mark and the setup banner dismissed. The kept keys have values of their own.
    sessionStorage.setItem(SIGNED_IN_ACCOUNT_KEY, 'user-one');
    localStorage.setItem(OWNER_KEY, 'user-one');
    const perUserKeys = Object.keys(PER_USER_SESSION_STORAGE_KEYS);
    const keptKeys = Object.keys(SESSION_STORAGE_KEYS_NOT_PER_USER).filter(
      (key) => key !== SIGNED_IN_ACCOUNT_KEY,
    );
    for (const key of [...perUserKeys, ...keptKeys]) sessionStorage.setItem(`${key}x`, 'one');
    storePendingDiscardIds(0, ['her-file']);
    markPastedTextFile('her-paste');
    sessionStorage.setItem('mindstone:setup-banner-dismissed', '1');
    window.history.replaceState({}, '', '/c/new');
    const view = renderProvider(true);
    await refreshAs('user-one');
    expect(loadPendingDiscardIds(0)).toEqual(['her-file']);
    act(() => {
      getDefaultStore().set(favoritesAtom, [{ model: 'mindstone/analyst', endpoint: 'MindStone' }]);
    });
    // Her logout, then his sign-in by the form in the same tab.
    act(() => {
      mockLogout.onSuccess(authAnswers.logout);
    });
    settle();
    signIn('user-two');
    const herWorkGone = (when: string) => {
      for (const key of perUserKeys) {
        expect([when, key, sessionStorage.getItem(`${key}x`)]).toEqual([when, key, null]);
      }
      for (const key of keptKeys) {
        expect([when, key, sessionStorage.getItem(`${key}x`)]).toEqual([when, key, 'one']);
      }
      expect([when, loadPendingDiscardIds(0)]).toEqual([when, []]);
      expect([when, isPastedTextFileMarked('her-paste')]).toEqual([when, false]);
      expect([when, sessionStorage.getItem('mindstone:setup-banner-dismissed')]).toEqual([
        when,
        null,
      ]);
    };
    herWorkGone('after his sign-in');
    // Her favorites, held in memory by this tab, are gone from it too.
    expect(getDefaultStore().get(favoritesAtom)).toEqual([]);
    // Retention is open for the new session: a failed deletion of the new account is kept for its retry.
    retainFileDeletion({
      file_id: 'his-file',
      embedded: false,
      filepath: '/uploads/user-two/his-file.txt',
      source: FileSources.local,
    });
    expect(takeRetainedFileDeletions().map((record) => record.file_id)).toEqual(['his-file']);
    clearRetainedFileDeletion('his-file');
    expect(sessionStorage.getItem(SIGNED_IN_ACCOUNT_KEY)).toBe('user-two');
    // His page load in the same tab.
    view.unmount();
    mockRefreshMutate.mockClear();
    renderProvider(true);
    await refreshAs('user-two');
    herWorkGone('after his page load');
  });

  it('A27 a form sign-in writes its account as the owner of the saved data (regression pin)', () => {
    window.history.replaceState({}, '', '/login');
    renderProvider(true);
    signIn('user-one');
    expect(localStorage.getItem(OWNER_KEY)).toBe('user-one');
  });

  /** One of the account's own keys, holding `text`: cleared by the owner's rules, and never saved by a tab whose
   * account isn't the owner (`save` makes the page's own save of it). */
  async function ownersRulesClear(key: string, text: string, value: string, save: () => void) {
    // A page load as another account than the saved data's owner.
    localStorage.setItem(OWNER_KEY, 'user-one');
    localStorage.setItem(key, value);
    window.history.replaceState({}, '', '/c/new');
    let view = renderProvider(true, <FirstSignedIn />);
    await refreshAs('user-two');
    expect(['owner', typeof firstRender(), firstRender()?.includes(text)]).toEqual([
      'owner',
      'string',
      false,
    ]);
    view.unmount();
    // The first load after this update: saved data with no owner written.
    sessionStorage.clear();
    localStorage.clear();
    mockRefreshMutate.mockClear();
    mockClearCalls = 0;
    firstSignedIn = undefined;
    localStorage.setItem(key, value);
    view = renderProvider(true, <FirstSignedIn />);
    await refreshAs('user-one');
    expect(['upgrade', mockClearCalls, firstRender()?.includes(text)]).toEqual([
      'upgrade',
      1,
      false,
    ]);
    // The tab, signed in as User one, once User two owns the saved data.
    localStorage.clear();
    localStorage.setItem(OWNER_KEY, 'user-two');
    act(() => {
      save();
    });
    expect(['saved', storageText().includes(text)]).toEqual(['saved', false]);
    view.unmount();
  }

  it('A28 the file ids of sent pastes are kept through the clears, and saved by a tab whose other saves are refused', async () => {
    // The key as the paste code keeps it, on the list of keys the clears keep.
    const key = 'librechat-submitted-paste-file-ids';
    expect(LocalStorageKeys.SUBMITTED_PASTES ?? key).toBe(key);
    expect(KEPT_KEYS).toContain(key);
    const value = JSON.stringify({ 'her-paste': 1 });
    // A page load as another account than the saved data's owner: the clear runs and keeps it.
    localStorage.setItem(OWNER_KEY, 'user-one');
    localStorage.setItem(key, value);
    leaveOnesStorage();
    window.history.replaceState({}, '', '/c/new');
    let view = renderProvider(true, <FirstSignedIn />);
    await refreshAs('user-two');
    expect([
      'owner',
      mockClearCalls,
      localStorage.getItem(key),
      localStorage.getItem(DRAFT_KEY),
    ]).toEqual(['owner', 1, value, null]);
    view.unmount();
    // The first load after this update: saved data with no owner written is cleared once, and this is kept.
    sessionStorage.clear();
    localStorage.clear();
    mockRefreshMutate.mockClear();
    mockClearCalls = 0;
    localStorage.setItem(key, value);
    leaveOnesStorage();
    view = renderProvider(true, <FirstSignedIn />);
    await refreshAs('user-one');
    expect([
      'upgrade',
      mockClearCalls,
      localStorage.getItem(key),
      localStorage.getItem(DRAFT_KEY),
    ]).toEqual(['upgrade', 1, value, null]);
    // The tab, signed in as User one, once User two owns the saved data: a draft is refused, a sent mark is saved.
    localStorage.setItem(OWNER_KEY, 'user-two');
    expect(saveLocalStorageItem(DRAFT_KEY, 'x')).toBe(false);
    act(() => {
      markPasteSubmitted('her-second-paste');
    });
    expect(localStorage.getItem(key)).toContain('her-second-paste');
    view.unmount();
  });

  it("A29 each tab's presence record, naming the files attached in it, is the account's saved data, cleared and guarded with it", async () => {
    const prefix = 'librechat-live-tab:';
    expect(LocalStorageKeys.TAB_PRESENCE_ ?? prefix).toBe(prefix);
    await ownersRulesClear(
      `${prefix}her-tab`,
      'her-file',
      JSON.stringify({ seenAt: Date.now(), attachments: [{ id: 'her-file', index: 0 }] }),
      () => publishTabAttachmentIds(0, ['her-file']),
    );
  });

  it('A28b a tab whose other saves are refused writes the mark of a paste it sent, and reads it back', () => {
    setStorageTabAccount({ id: 'user-one' });
    localStorage.setItem(OWNER_KEY, 'user-two');
    expect(saveLocalStorageItem(DRAFT_KEY, 'x')).toBe(false);
    markPasteSubmitted('her-sent-paste');
    expect(localStorage.getItem(LocalStorageKeys.SUBMITTED_PASTES)).toContain('her-sent-paste');
    expect(isPasteSubmitted('her-sent-paste')).toBe(true);
  });

  it('A30 the owner written over none clears the saved data first', () => {
    localStorage.setItem(SETUP_KEY, JSON.stringify({ model: 'mindstone/analyst' }));
    recordStorageOwner({ id: 'user-two' });
    expect(localStorage.getItem(SETUP_KEY)).toBeNull();
    expect(localStorage.getItem(OWNER_KEY)).toBe('user-two');
  });

  it('A31 a sign-in in this tab as another account, whose own favorites read fails, saves only its own favorite', async () => {
    let addFavoriteSpec: ((spec: string) => void) | undefined;
    function Favorites() {
      addFavoriteSpec = useFavorites().addFavoriteSpec;
      return null;
    }
    mockUpdateFavorites.mockReset();
    mockUpdateFavorites.mockResolvedValue(undefined);
    // User one signed in in this tab, with her favorites in memory; the favorites stay mounted throughout.
    sessionStorage.setItem(SIGNED_IN_ACCOUNT_KEY, 'user-one');
    localStorage.setItem(OWNER_KEY, 'user-one');
    window.history.replaceState({}, '', '/c/new');
    renderProvider(true, <Favorites />);
    await refreshAs('user-one');
    act(() => {
      getDefaultStore().set(favoritesAtom, [{ model: 'mindstone/analyst', endpoint: 'MindStone' }]);
    });
    // Her logout, then his sign-in by the form in the same tab; his favorites read fails.
    act(() => {
      mockLogout.onSuccess(authAnswers.logout);
    });
    settle();
    signIn('user-two');
    await act(async () => {
      addFavoriteSpec?.('his-spec');
      for (let i = 0; i < 20; i += 1) await Promise.resolve();
    });
    expect(mockUpdateFavorites).toHaveBeenCalledTimes(1);
    expect(mockUpdateFavorites).toHaveBeenCalledWith([{ spec: 'his-spec' }]);
  });

  it('A32 a logout, then a form sign-in as another account in the same tab: the MCP pin and server choices read his own', async () => {
    sessionStorage.setItem(SIGNED_IN_ACCOUNT_KEY, 'user-one');
    localStorage.setItem(OWNER_KEY, 'user-one');
    window.history.replaceState({}, '', '/c/new');
    renderProvider(true);
    await refreshAs('user-one');
    // Her pin (off) and her server choice, in this tab's memory.
    act(() => {
      getDefaultStore().set(mcpPinnedAtom, false);
      getDefaultStore().set(mcpValuesAtomFamily(null), ['her-server']);
    });
    act(() => {
      mockLogout.onSuccess(authAnswers.logout);
    });
    settle();
    signIn('user-two');
    expect(getDefaultStore().get(mcpPinnedAtom)).toBe(true);
    expect(getDefaultStore().get(mcpValuesAtomFamily(null))).toEqual([]);
  });

  it('A33 her logout, then her own sign-in by the form in the same tab and a reload, keep the mark of a paste she sent and its pending discard', async () => {
    sessionStorage.setItem(SIGNED_IN_ACCOUNT_KEY, 'user-one');
    localStorage.setItem(OWNER_KEY, 'user-one');
    window.history.replaceState({}, '', '/c/new');
    const view = renderProvider(true);
    await refreshAs('user-one');
    // A paste she sent, and a discard of it still waiting for its record.
    storePendingDiscardIds(0, ['sent-paste']);
    markPasteSubmitted('sent-paste');
    // The logout mutation's own clear, the logout, then the form sign-in's clear and her sign-in.
    clearLocalStorage();
    act(() => {
      mockLogout.onSuccess(authAnswers.logout);
    });
    settle();
    clearLocalStorage();
    signIn('user-one');
    const kept = (when: string) => {
      expect([when, loadPendingDiscardIds(0)]).toEqual([when, ['sent-paste']]);
      expect([when, isPasteSubmitted('sent-paste')]).toEqual([when, true]);
    };
    kept('after her sign-in');
    // Her reload in the same tab: a page load as the same account, so no clear runs.
    view.unmount();
    mockRefreshMutate.mockClear();
    renderProvider(true);
    await refreshAs('user-one');
    kept('after her reload');
  });

  it('A34 a logout, then a form sign-in as another account in the same tab: the speech settings in memory are his defaults', async () => {
    sessionStorage.setItem(SIGNED_IN_ACCOUNT_KEY, 'user-one');
    localStorage.setItem(OWNER_KEY, 'user-one');
    window.history.replaceState({}, '', '/c/new');
    const set: Record<string, (value: never) => void> = {};
    const read: Record<string, unknown> = {};
    function Speech() {
      const [voice, setVoice] = useRecoilState(store.voice as RecoilState<unknown>);
      const [engineTTS, setEngineTTS] = useRecoilState(store.engineTTS as RecoilState<unknown>);
      const [automaticPlayback, setAutomaticPlayback] = useRecoilState(
        store.automaticPlayback as RecoilState<unknown>,
      );
      Object.assign(read, { voice, engineTTS, automaticPlayback });
      Object.assign(set, {
        voice: setVoice,
        engineTTS: setEngineTTS,
        automaticPlayback: setAutomaticPlayback,
      });
      return null;
    }
    renderProvider(true, <Speech />);
    await refreshAs('user-one');
    // Her choices, in this page's memory.
    act(() => {
      set.voice('her-voice' as never);
      set.engineTTS('external' as never);
      set.automaticPlayback(true as never);
    });
    expect(read).toEqual({ voice: 'her-voice', engineTTS: 'external', automaticPlayback: true });
    act(() => {
      mockLogout.onSuccess(authAnswers.logout);
    });
    settle();
    signIn('user-two');
    expect(read).toEqual({ voice: undefined, engineTTS: 'browser', automaticPlayback: false });
    // The reset is in memory only: nothing is saved for him, so the server's defaults still apply.
    expect(
      ['voice', 'engineTTS', 'automaticPlayback'].map((key) => localStorage.getItem(key)),
    ).toEqual([null, null, null]);
  });

  it('TS0 a signed-in tab makes no deletion on its own once a save of its per-user data is refused, for the rest of the page', () => {
    type Guard = typeof import('~/utils/localStorage');
    const freshPage = (): Guard => {
      let guard: Guard | undefined;
      jest.isolateModules(() => {
        guard = jest.requireActual<Guard>('~/utils/localStorage');
      });
      return guard as Guard;
    };
    // A signed-out tab: its refused save stops nothing.
    let guard = freshPage();
    expect(guard.deferredDeletionsAllowed()).toBe(true);
    expect(guard.saveLocalStorageItem(DRAFT_KEY, 'x')).toBe(false);
    expect(guard.deferredDeletionsAllowed()).toBe(true);
    // Signed in as the saved data's owner: allowed.
    guard.setStorageTabAccount({ id: 'user-one' });
    guard.recordStorageOwner({ id: 'user-one' });
    expect(guard.deferredDeletionsAllowed()).toBe(true);
    // Another account signs in elsewhere, and this tab's save is refused: stopped, and still stopped once the owner
    // is this tab's own again.
    localStorage.setItem(OWNER_KEY, 'user-two');
    expect(guard.saveLocalStorageItem(DRAFT_KEY, 'x')).toBe(false);
    localStorage.setItem(OWNER_KEY, 'user-one');
    expect(guard.deferredDeletionsAllowed()).toBe(false);
    // A new page signed in while another account, or none, owns the saved data: stopped before any save.
    for (const owner of ['user-two', null]) {
      guard = freshPage();
      guard.setStorageTabAccount({ id: 'user-one' });
      if (owner == null) localStorage.removeItem(OWNER_KEY);
      else localStorage.setItem(OWNER_KEY, owner);
      expect([owner, guard.deferredDeletionsAllowed()]).toEqual([owner, false]);
    }
    // A new page, signed in as the owner, is allowed again.
    guard = freshPage();
    guard.setStorageTabAccount({ id: 'user-one' });
    localStorage.setItem(OWNER_KEY, 'user-one');
    expect(guard.deferredDeletionsAllowed()).toBe(true);
  });
});
