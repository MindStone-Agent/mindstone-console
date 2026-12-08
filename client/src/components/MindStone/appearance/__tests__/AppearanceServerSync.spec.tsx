import { act, render, waitFor } from '@testing-library/react';
import { AppearanceProvider, useAppearance } from '../AppearanceProvider';
import AppearanceServerSync from '../AppearanceServerSync';

jest.mock('@librechat/client', () => ({
  ...jest.requireActual('@librechat/client'),
  useTheme: () => ({ setTheme: jest.fn() }),
}));
jest.mock('~/data-provider', () => ({ useGetStartupConfig: () => ({ data: {} }) }));
let mockAuth: { isAuthenticated: boolean; user?: { id: string } } = { isAuthenticated: false };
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
const signIn = (id: string) => (mockAuth = { isAuthenticated: true, user: { id } });
const signOut = () => (mockAuth = { isAuthenticated: false });

beforeEach(() => {
  localStorage.clear();
  mockGet.mockReset();
  mockPut.mockReset().mockResolvedValue({});
  signOut();
});

describe('AppearanceServerSync (console #154)', () => {
  it('signed out: never calls the server', () => {
    render(tree());
    act(() => api.setAppearance({ theme: 'classic' }));
    expect(mockGet).not.toHaveBeenCalled();
    expect(mockPut).not.toHaveBeenCalled();
  });

  it("on sign-in, applies the person's saved Theme and Mode, and writes nothing", async () => {
    mockGet.mockResolvedValue({ theme: 'classic', mode: 'dark' });
    signIn('u1');
    render(tree());
    await waitFor(() => expect(api.theme).toBe('classic'));
    expect(api.mode).toBe('dark');
    expect(mockGet).toHaveBeenCalledWith(URL);
    expect(mockPut).not.toHaveBeenCalled();
    expect(localStorage.getItem('ms-theme')).toBe('classic');
  });

  it('an account with nothing saved keeps the look on screen, and nothing is written for it', async () => {
    localStorage.setItem('ms-theme', 'high-contrast');
    localStorage.setItem('ms-theme-mode', 'light');
    mockGet.mockResolvedValue({ theme: null, mode: null });
    signIn('u1');
    render(tree());
    await waitFor(() => expect(mockGet).toHaveBeenCalled());
    await act(async () => undefined);
    expect(api.theme).toBe('high-contrast');
    expect(mockPut).not.toHaveBeenCalled();
  });

  it('both choices made on the sign-in page are saved at sign-in, and nothing is loaded over them', async () => {
    mockGet.mockResolvedValue({ theme: 'aviator', mode: 'light' });
    const view = render(tree());
    act(() => api.setAppearance({ theme: 'classic', mode: 'dark' }));
    signIn('u1');
    view.rerender(tree());
    await waitFor(() =>
      expect(mockPut).toHaveBeenCalledWith(URL, { theme: 'classic', mode: 'dark' }),
    );
    expect(mockGet).not.toHaveBeenCalled();
    expect(api.theme).toBe('classic');
  });

  it("one choice made on the sign-in page saves only that one; the other comes from the person's account", async () => {
    localStorage.setItem('ms-theme', 'classic');
    localStorage.setItem('ms-theme-mode', 'dark');
    mockGet.mockResolvedValue({ theme: 'high-contrast', mode: 'system' });
    const view = render(tree());
    act(() => api.setAppearance({ mode: 'light' }));
    signIn('bob');
    view.rerender(tree());
    await waitFor(() => expect(api.theme).toBe('high-contrast'));
    expect(api.mode).toBe('light');
    expect(mockPut).toHaveBeenCalledTimes(1);
    expect(mockPut).toHaveBeenCalledWith(URL, { mode: 'light' });
  });

  it('a choice made on the register or reset page, moving to the sign-in page, is saved at sign-in', async () => {
    mockGet.mockResolvedValue({ theme: null, mode: null });
    // The register page has no sync; the provider above the router stays mounted.
    const view = render(tree(false));
    act(() => api.setAppearance({ theme: 'high-contrast' }));
    view.rerender(tree(true));
    signIn('u1');
    view.rerender(tree(true));
    await waitFor(() => expect(mockPut).toHaveBeenCalledWith(URL, { theme: 'high-contrast' }));
    expect(api.theme).toBe('high-contrast');
  });

  it("signing out and in as someone else in the same tab: loads theirs, never saves the first person's", async () => {
    mockGet.mockResolvedValueOnce({ theme: 'aviator', mode: 'system' });
    signIn('alice');
    const view = render(tree());
    await waitFor(() => expect(mockGet).toHaveBeenCalledTimes(1));
    act(() => api.setAppearance({ theme: 'aviator', mode: 'light' }));
    await waitFor(() => expect(mockPut).toHaveBeenCalledTimes(1));
    signOut();
    view.rerender(tree());
    mockGet.mockResolvedValueOnce({ theme: 'high-contrast', mode: 'dark' });
    signIn('bob');
    view.rerender(tree());
    await waitFor(() => expect(api.theme).toBe('high-contrast'));
    expect(api.mode).toBe('dark');
    expect(mockPut).toHaveBeenCalledTimes(1);
  });

  it("the next person with nothing saved: nothing of the last person's is written to their account", async () => {
    mockGet.mockResolvedValueOnce({ theme: 'classic', mode: 'dark' });
    signIn('alice');
    const view = render(tree());
    await waitFor(() => expect(api.theme).toBe('classic'));
    signOut();
    view.rerender(tree());
    mockGet.mockResolvedValueOnce({ theme: null, mode: null });
    signIn('bob');
    view.rerender(tree());
    await waitFor(() => expect(mockGet).toHaveBeenCalledTimes(2));
    await act(async () => undefined);
    expect(mockPut).not.toHaveBeenCalled();
    act(() => api.setAppearance({ mode: 'light' }));
    await waitFor(() => expect(mockPut).toHaveBeenCalledWith(URL, { mode: 'light' }));
    expect(mockPut).toHaveBeenCalledTimes(1);
  });

  it('a sign-in-page choice whose save failed is never saved to the next account that signs in', async () => {
    mockPut.mockRejectedValueOnce(new Error('offline'));
    mockGet.mockResolvedValue({ theme: null, mode: null });
    const view = render(tree());
    act(() => api.setAppearance({ theme: 'classic' }));
    signIn('alice');
    view.rerender(tree());
    await waitFor(() => expect(mockPut).toHaveBeenCalledTimes(1));
    signOut();
    view.rerender(tree());
    signIn('bob');
    view.rerender(tree());
    // Alice's sign-in loaded her Mode; Bob's loads his account.
    await waitFor(() => expect(mockGet).toHaveBeenCalledTimes(2));
    await act(async () => undefined);
    expect(mockPut).toHaveBeenCalledTimes(1);
  });

  it('after someone signs out, a choice made on the sign-in page is saved to the next account', async () => {
    mockGet.mockResolvedValue({ theme: 'aviator', mode: 'system' });
    signIn('alice');
    const view = render(tree());
    await waitFor(() => expect(mockGet).toHaveBeenCalledTimes(1));
    signOut();
    view.rerender(tree());
    act(() => api.setAppearance({ theme: 'high-contrast' }));
    signIn('bob');
    view.rerender(tree());
    await waitFor(() => expect(mockPut).toHaveBeenCalledWith(URL, { theme: 'high-contrast' }));
    await waitFor(() => expect(mockGet).toHaveBeenCalledTimes(2));
    expect(api.theme).toBe('high-contrast');
  });

  it('after sign-in, each change saves just the choice that changed', async () => {
    mockGet.mockResolvedValue({ theme: 'aviator', mode: 'system' });
    signIn('u1');
    render(tree());
    await waitFor(() => expect(api.theme).toBe('aviator'));
    act(() => api.setAppearance({ mode: 'dark' }));
    await waitFor(() => expect(mockPut).toHaveBeenLastCalledWith(URL, { mode: 'dark' }));
    act(() => api.setAppearance({ theme: 'classic' }));
    await waitFor(() => expect(mockPut).toHaveBeenLastCalledWith(URL, { theme: 'classic' }));
  });

  it('a change made while the saved choice is loading wins, on screen and on the server', async () => {
    let answer: (value: unknown) => void = () => undefined;
    mockGet.mockReturnValue(new Promise((resolve) => (answer = resolve)));
    signIn('u1');
    render(tree());
    await waitFor(() => expect(mockGet).toHaveBeenCalled());
    act(() => api.setAppearance({ theme: 'high-contrast' }));
    await waitFor(() => expect(mockPut).toHaveBeenCalledWith(URL, { theme: 'high-contrast' }));
    await act(async () => answer({ theme: 'aviator', mode: 'light' }));
    expect(api.theme).toBe('high-contrast');
    expect(api.mode).toBe('light');
    expect(localStorage.getItem('ms-theme')).toBe('high-contrast');
    expect(mockPut).toHaveBeenCalledTimes(1);
  });

  it('a change made and changed back while loading still wins over the loaded value', async () => {
    localStorage.setItem('ms-theme', 'classic');
    let answer: (value: unknown) => void = () => undefined;
    mockGet.mockReturnValue(new Promise((resolve) => (answer = resolve)));
    signIn('u1');
    render(tree());
    await waitFor(() => expect(mockGet).toHaveBeenCalled());
    act(() => api.setAppearance({ theme: 'aviator' }));
    act(() => api.setAppearance({ theme: 'classic' }));
    await act(async () => answer({ theme: 'high-contrast', mode: 'system' }));
    expect(api.theme).toBe('classic');
    expect(mockPut).toHaveBeenLastCalledWith(URL, { theme: 'classic' });
  });

  it('a failed load leaves the look on screen and writes nothing', async () => {
    localStorage.setItem('ms-theme', 'classic');
    mockGet.mockRejectedValue(new Error('network'));
    signIn('u1');
    render(tree());
    await waitFor(() => expect(mockGet).toHaveBeenCalled());
    await act(async () => undefined);
    expect(api.theme).toBe('classic');
    expect(mockPut).not.toHaveBeenCalled();
  });
});
