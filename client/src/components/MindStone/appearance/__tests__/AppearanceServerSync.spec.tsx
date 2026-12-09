import { act, render, waitFor } from '@testing-library/react';
import { AppearanceProvider, useAppearance } from '../AppearanceProvider';
import AppearanceServerSync from '../AppearanceServerSync';

jest.mock('@librechat/client', () => ({
  ...jest.requireActual('@librechat/client'),
  useTheme: () => ({ setTheme: jest.fn() }),
}));
jest.mock('~/data-provider', () => ({ useGetStartupConfig: () => ({ data: {} }) }));
type Personalization = { theme?: string | null; themeMode?: string | null };
let mockAuth: {
  isAuthenticated: boolean;
  user?: { id: string; personalization?: Personalization };
} = { isAuthenticated: false };
jest.mock('~/hooks', () => ({ useAuthContext: () => mockAuth }));
const mockGet = jest.fn();
const mockPut = jest.fn();
jest.mock('librechat-data-provider', () => ({
  ...jest.requireActual('librechat-data-provider'),
  request: {
    get: (...args: unknown[]) => mockGet(...args),
    put: (...args: unknown[]) => mockPut(...args),
  },
}));

const URL = '/api/mindstone-appearance';
let api: ReturnType<typeof useAppearance>;
function Probe() {
  api = useAppearance();
  return null;
}
/** The provider stays mounted across pages; the sync is mounted on some and not others. */
const tree = (withSync = true) => (
  <AppearanceProvider>
    <Probe />
    {withSync && <AppearanceServerSync />}
  </AppearanceProvider>
);
/** Signed in, with the account's saved choice as the sign-in or refresh response carries it. */
const signIn = (id: string, personalization: Personalization = {}) =>
  (mockAuth = { isAuthenticated: true, user: { id, personalization } });
const signOut = () => (mockAuth = { isAuthenticated: false });

beforeEach(() => {
  localStorage.clear();
  mockGet.mockReset();
  mockPut.mockReset().mockResolvedValue({});
  signOut();
});

afterEach(() => {
  // The account's choice comes with the signed-in user: nothing is fetched to load it, in any test.
  // eslint-disable-next-line jest/no-standalone-expect -- a check every test in this file must pass
  expect(mockGet).not.toHaveBeenCalled();
});

describe('AppearanceServerSync (console #154)', () => {
  it('signed out: never calls the server', () => {
    render(tree());
    act(() => api.setAppearance({ theme: 'classic' }));
    expect(mockPut).not.toHaveBeenCalled();
  });

  it("on sign-in, applies the account's saved Theme and Mode from the signed-in user, and writes nothing", async () => {
    signIn('u1', { theme: 'classic', themeMode: 'dark' });
    render(tree());
    await waitFor(() => expect(api.theme).toBe('classic'));
    expect(api.mode).toBe('dark');
    expect(mockPut).not.toHaveBeenCalled();
    expect(localStorage.getItem('ms-theme')).toBe('classic');
  });

  it('an unknown saved value is ignored', async () => {
    localStorage.setItem('ms-theme', 'classic');
    signIn('u1', { theme: 'neon', themeMode: 'dusk' });
    render(tree());
    await act(async () => undefined);
    expect(api.theme).toBe('classic');
    expect(api.mode).toBe('system');
  });

  it('an account with nothing saved keeps the look on screen, and nothing is written for it', async () => {
    localStorage.setItem('ms-theme', 'high-contrast');
    localStorage.setItem('ms-theme-mode', 'light');
    signIn('u1', { theme: null, themeMode: null });
    render(tree());
    await act(async () => undefined);
    expect(api.theme).toBe('high-contrast');
    expect(mockPut).not.toHaveBeenCalled();
  });

  it("both choices made on the sign-in page are saved at sign-in, over the account's older ones", async () => {
    const view = render(tree());
    act(() => api.setAppearance({ theme: 'classic', mode: 'dark' }));
    signIn('u1', { theme: 'aviator', themeMode: 'light' });
    view.rerender(tree());
    await waitFor(() =>
      expect(mockPut).toHaveBeenCalledWith(URL, { theme: 'classic', mode: 'dark' }),
    );
    expect(api.theme).toBe('classic');
    expect(api.mode).toBe('dark');
  });

  it("one choice made on the sign-in page saves only that one; the other comes from the person's account", async () => {
    localStorage.setItem('ms-theme', 'classic');
    localStorage.setItem('ms-theme-mode', 'dark');
    const view = render(tree());
    act(() => api.setAppearance({ mode: 'light' }));
    signIn('bob', { theme: 'high-contrast', themeMode: 'system' });
    view.rerender(tree());
    await waitFor(() => expect(api.theme).toBe('high-contrast'));
    expect(api.mode).toBe('light');
    expect(mockPut).toHaveBeenCalledTimes(1);
    expect(mockPut).toHaveBeenCalledWith(URL, { mode: 'light' });
  });

  it('a choice made on a page without the sync, reached without a page load, is saved at sign-in', async () => {
    // The provider above the router stays mounted across client-side navigation.
    const view = render(tree(false));
    act(() => api.setAppearance({ theme: 'high-contrast' }));
    view.rerender(tree(true));
    signIn('u1');
    view.rerender(tree(true));
    await waitFor(() => expect(mockPut).toHaveBeenCalledWith(URL, { theme: 'high-contrast' }));
    expect(api.theme).toBe('high-contrast');
  });

  it("signing out and in as someone else in the same tab: applies theirs, never saves the first person's", async () => {
    signIn('alice', { theme: 'aviator', themeMode: 'system' });
    const view = render(tree());
    await act(async () => undefined);
    act(() => api.setAppearance({ theme: 'aviator', mode: 'light' }));
    await waitFor(() => expect(mockPut).toHaveBeenCalledTimes(1));
    signOut();
    view.rerender(tree());
    signIn('bob', { theme: 'high-contrast', themeMode: 'dark' });
    view.rerender(tree());
    await waitFor(() => expect(api.theme).toBe('high-contrast'));
    expect(api.mode).toBe('dark');
    expect(mockPut).toHaveBeenCalledTimes(1);
  });

  it("the next person with nothing saved: nothing of the last person's is written to their account", async () => {
    signIn('alice', { theme: 'classic', themeMode: 'dark' });
    const view = render(tree());
    await waitFor(() => expect(api.theme).toBe('classic'));
    signOut();
    view.rerender(tree());
    signIn('bob');
    view.rerender(tree());
    await act(async () => undefined);
    expect(mockPut).not.toHaveBeenCalled();
    act(() => api.setAppearance({ mode: 'light' }));
    await waitFor(() => expect(mockPut).toHaveBeenCalledWith(URL, { mode: 'light' }));
    expect(mockPut).toHaveBeenCalledTimes(1);
  });

  it('a sign-in-page choice whose save failed is never saved to the next account that signs in', async () => {
    mockPut.mockRejectedValueOnce(new Error('offline'));
    const view = render(tree());
    act(() => api.setAppearance({ theme: 'classic' }));
    signIn('alice');
    view.rerender(tree());
    await waitFor(() => expect(mockPut).toHaveBeenCalledTimes(1));
    signOut();
    view.rerender(tree());
    signIn('bob');
    view.rerender(tree());
    await act(async () => undefined);
    expect(mockPut).toHaveBeenCalledTimes(1);
  });

  it('after someone signs out, a choice made on the sign-in page is saved to the next account', async () => {
    signIn('alice', { theme: 'aviator', themeMode: 'system' });
    const view = render(tree());
    await act(async () => undefined);
    signOut();
    view.rerender(tree());
    act(() => api.setAppearance({ theme: 'high-contrast' }));
    signIn('bob', { theme: 'classic', themeMode: 'system' });
    view.rerender(tree());
    await waitFor(() => expect(mockPut).toHaveBeenCalledWith(URL, { theme: 'high-contrast' }));
    expect(api.theme).toBe('high-contrast');
  });

  it('after sign-in, each change saves just the choice that changed', async () => {
    signIn('u1', { theme: 'aviator', themeMode: 'system' });
    render(tree());
    await waitFor(() => expect(api.theme).toBe('aviator'));
    act(() => api.setAppearance({ mode: 'dark' }));
    await waitFor(() => expect(mockPut).toHaveBeenLastCalledWith(URL, { mode: 'dark' }));
    act(() => api.setAppearance({ theme: 'classic' }));
    await waitFor(() => expect(mockPut).toHaveBeenLastCalledWith(URL, { theme: 'classic' }));
  });

  it("a later token refresh (the same account) doesn't reapply the account's older choice over a change", async () => {
    signIn('u1', { theme: 'aviator', themeMode: 'system' });
    const view = render(tree());
    await waitFor(() => expect(api.theme).toBe('aviator'));
    act(() => api.setAppearance({ theme: 'classic' }));
    // The refreshed user object still carries the value from before the change.
    signIn('u1', { theme: 'aviator', themeMode: 'system' });
    view.rerender(tree());
    await act(async () => undefined);
    expect(api.theme).toBe('classic');
  });
});
