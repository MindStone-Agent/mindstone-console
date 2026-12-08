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

let api: ReturnType<typeof useAppearance>;
function Probe() {
  api = useAppearance();
  return null;
}
const tree = () => (
  <AppearanceProvider>
    <Probe />
    <AppearanceServerSync />
  </AppearanceProvider>
);

beforeEach(() => {
  localStorage.clear();
  mockGet.mockReset();
  mockPut.mockReset().mockResolvedValue({});
  mockAuth = { isAuthenticated: false };
});

describe('AppearanceServerSync (console #154)', () => {
  it('signed out: never calls the server', () => {
    render(tree());
    act(() => api.setAppearance({ theme: 'classic' }));
    expect(mockGet).not.toHaveBeenCalled();
    expect(mockPut).not.toHaveBeenCalled();
  });

  it("on sign-in, applies the person's saved Theme and Mode", async () => {
    mockGet.mockResolvedValue({ theme: 'classic', mode: 'dark' });
    mockAuth = { isAuthenticated: true, user: { id: 'u1' } };
    render(tree());
    await waitFor(() => expect(api.theme).toBe('classic'));
    expect(api.mode).toBe('dark');
    expect(mockGet).toHaveBeenCalledWith('/api/mindstone-appearance');
    expect(mockPut).not.toHaveBeenCalled();
    expect(localStorage.getItem('ms-theme')).toBe('classic');
  });

  it("on sign-in with nothing saved yet, saves this browser's choice", async () => {
    localStorage.setItem('ms-theme', 'high-contrast');
    localStorage.setItem('ms-theme-mode', 'light');
    mockGet.mockResolvedValue({ theme: null, mode: null });
    mockAuth = { isAuthenticated: true, user: { id: 'u1' } };
    render(tree());
    await waitFor(() =>
      expect(mockPut).toHaveBeenCalledWith('/api/mindstone-appearance', {
        theme: 'high-contrast',
        mode: 'light',
      }),
    );
  });

  it('a choice made on the sign-in page, before signing in, wins over the older saved one', async () => {
    mockGet.mockResolvedValue({ theme: 'aviator', mode: 'light' });
    const view = render(tree());
    act(() => api.setAppearance({ theme: 'classic', mode: 'dark' }));
    mockAuth = { isAuthenticated: true, user: { id: 'u1' } };
    view.rerender(tree());
    await waitFor(() =>
      expect(mockPut).toHaveBeenCalledWith('/api/mindstone-appearance', {
        theme: 'classic',
        mode: 'dark',
      }),
    );
    expect(mockGet).not.toHaveBeenCalled();
    expect(api.theme).toBe('classic');
  });

  it('after sign-in, each change the person makes is saved', async () => {
    mockGet.mockResolvedValue({ theme: 'aviator', mode: 'system' });
    mockAuth = { isAuthenticated: true, user: { id: 'u1' } };
    render(tree());
    await waitFor(() => expect(mockGet).toHaveBeenCalled());
    await waitFor(() => expect(api.theme).toBe('aviator'));
    act(() => api.setAppearance({ mode: 'dark' }));
    await waitFor(() =>
      expect(mockPut).toHaveBeenLastCalledWith('/api/mindstone-appearance', { mode: 'dark' }),
    );
  });

  it("signing out and in as someone else in the same tab: loads theirs, never saves the first person's", async () => {
    mockGet.mockResolvedValueOnce({ theme: 'aviator', mode: 'system' });
    mockAuth = { isAuthenticated: true, user: { id: 'alice' } };
    const view = render(tree());
    await waitFor(() => expect(mockGet).toHaveBeenCalledTimes(1));
    act(() => api.setAppearance({ theme: 'aviator', mode: 'light' }));
    await waitFor(() => expect(mockPut).toHaveBeenCalledTimes(1));
    mockAuth = { isAuthenticated: false };
    view.rerender(tree());
    mockGet.mockResolvedValueOnce({ theme: 'high-contrast', mode: 'dark' });
    mockAuth = { isAuthenticated: true, user: { id: 'bob' } };
    view.rerender(tree());
    await waitFor(() => expect(api.theme).toBe('high-contrast'));
    expect(api.mode).toBe('dark');
    expect(mockGet).toHaveBeenCalledTimes(2);
    expect(mockPut).toHaveBeenCalledTimes(1);
  });

  it("someone else with nothing saved gets the default, not the last person's choice, and nothing is saved", async () => {
    mockGet.mockResolvedValueOnce({ theme: 'classic', mode: 'dark' });
    mockAuth = { isAuthenticated: true, user: { id: 'alice' } };
    const view = render(tree());
    await waitFor(() => expect(api.theme).toBe('classic'));
    mockAuth = { isAuthenticated: false };
    view.rerender(tree());
    mockGet.mockResolvedValueOnce({ theme: null, mode: null });
    mockAuth = { isAuthenticated: true, user: { id: 'bob' } };
    view.rerender(tree());
    await waitFor(() => expect(api.theme).toBe('aviator'));
    expect(api.mode).toBe('system');
    expect(api.chosen).toBe(false);
    expect(localStorage.getItem('ms-theme')).toBeNull();
    expect(mockPut).not.toHaveBeenCalled();
  });

  it('the account a browser last synced for is remembered across reloads, so a new tab never fills another account', async () => {
    localStorage.setItem('ms-theme', 'classic');
    localStorage.setItem('ms-theme-account', 'alice');
    mockGet.mockResolvedValue({ theme: null, mode: null });
    mockAuth = { isAuthenticated: true, user: { id: 'bob' } };
    render(tree());
    await waitFor(() => expect(api.theme).toBe('aviator'));
    expect(mockPut).not.toHaveBeenCalled();
    expect(localStorage.getItem('ms-theme-account')).toBe('bob');
  });

  it('the same person signing back in, with nothing changed here, gets what they saved elsewhere since', async () => {
    mockGet.mockResolvedValueOnce({ theme: 'aviator', mode: 'system' });
    mockAuth = { isAuthenticated: true, user: { id: 'alice' } };
    const view = render(tree());
    await waitFor(() => expect(mockGet).toHaveBeenCalledTimes(1));
    act(() => api.setAppearance({ theme: 'classic' }));
    await waitFor(() => expect(mockPut).toHaveBeenCalledTimes(1));
    mockAuth = { isAuthenticated: false };
    view.rerender(tree());
    mockGet.mockResolvedValueOnce({ theme: 'high-contrast', mode: 'light' });
    mockAuth = { isAuthenticated: true, user: { id: 'alice' } };
    view.rerender(tree());
    await waitFor(() => expect(api.theme).toBe('high-contrast'));
    expect(mockPut).toHaveBeenCalledTimes(1);
  });

  it('a change made while the saved choice is loading wins, on screen and on the server', async () => {
    let answer: (value: unknown) => void = () => undefined;
    mockGet.mockReturnValue(new Promise((resolve) => (answer = resolve)));
    mockAuth = { isAuthenticated: true, user: { id: 'u1' } };
    render(tree());
    await waitFor(() => expect(mockGet).toHaveBeenCalled());
    act(() => api.setAppearance({ theme: 'high-contrast' }));
    await waitFor(() =>
      expect(mockPut).toHaveBeenCalledWith('/api/mindstone-appearance', { theme: 'high-contrast' }),
    );
    await act(async () => answer({ theme: 'aviator', mode: 'light' }));
    expect(api.theme).toBe('high-contrast');
    expect(localStorage.getItem('ms-theme')).toBe('high-contrast');
    expect(mockPut).toHaveBeenCalledTimes(1);
  });

  it("a change to one choice on the sign-in page saves only that one; the other comes from the person's account", async () => {
    localStorage.setItem('ms-theme', 'classic');
    localStorage.setItem('ms-theme-mode', 'dark');
    localStorage.setItem('ms-theme-account', 'alice');
    mockGet.mockResolvedValue({ theme: 'high-contrast', mode: 'system' });
    const view = render(tree());
    act(() => api.setAppearance({ mode: 'light' }));
    mockAuth = { isAuthenticated: true, user: { id: 'bob' } };
    view.rerender(tree());
    await waitFor(() => expect(api.theme).toBe('high-contrast'));
    expect(mockPut).toHaveBeenCalledTimes(1);
    expect(mockPut).toHaveBeenCalledWith('/api/mindstone-appearance', { mode: 'light' });
    expect(api.mode).toBe('light');
  });

  it("another account's choice goes back to the default at sign-in even when loading fails, and is never saved", async () => {
    localStorage.setItem('ms-theme', 'classic');
    localStorage.setItem('ms-theme-mode', 'dark');
    localStorage.setItem('ms-theme-account', 'alice');
    mockGet.mockRejectedValue(new Error('network'));
    mockAuth = { isAuthenticated: true, user: { id: 'bob' } };
    render(tree());
    await waitFor(() => expect(api.theme).toBe('aviator'));
    expect(api.mode).toBe('system');
    act(() => api.setAppearance({ mode: 'light' }));
    await waitFor(() => expect(mockPut).toHaveBeenCalledTimes(1));
    expect(mockPut).toHaveBeenCalledWith('/api/mindstone-appearance', { mode: 'light' });
  });

  it('a choice made on another page before signing in (register, reset, a redirect) survives the page change', async () => {
    localStorage.setItem('ms-theme-account', 'alice');
    const first = render(tree());
    act(() => api.setAppearance({ theme: 'high-contrast' }));
    first.unmount();
    mockGet.mockResolvedValue({ theme: null, mode: null });
    mockAuth = { isAuthenticated: true, user: { id: 'bob' } };
    render(tree());
    await waitFor(() =>
      expect(mockPut).toHaveBeenCalledWith('/api/mindstone-appearance', { theme: 'high-contrast' }),
    );
    expect(api.theme).toBe('high-contrast');
    expect(localStorage.getItem('ms-theme-pending')).toBeNull();
  });

  it("a save sends only what was changed, so another tab's change to the other choice stands", async () => {
    mockGet.mockResolvedValue({ theme: 'classic', mode: 'system' });
    mockAuth = { isAuthenticated: true, user: { id: 'u1' } };
    render(tree());
    await waitFor(() => expect(api.theme).toBe('classic'));
    act(() => api.setAppearance({ mode: 'dark' }));
    await waitFor(() =>
      expect(mockPut).toHaveBeenCalledWith('/api/mindstone-appearance', { mode: 'dark' }),
    );
  });

  it('a failed save stays pending and is sent again on the next load, not replaced by the older saved one', async () => {
    mockGet.mockResolvedValue({ theme: 'aviator', mode: 'system' });
    mockPut.mockRejectedValueOnce(new Error('offline'));
    mockAuth = { isAuthenticated: true, user: { id: 'u1' } };
    const first = render(tree());
    await waitFor(() => expect(api.theme).toBe('aviator'));
    act(() => api.setAppearance({ theme: 'classic' }));
    await waitFor(() => expect(mockPut).toHaveBeenCalledTimes(1));
    expect(JSON.parse(localStorage.getItem('ms-theme-pending') ?? '{}').fields).toEqual(['theme']);
    first.unmount();
    render(tree());
    await waitFor(() => expect(mockPut).toHaveBeenCalledTimes(2));
    expect(mockPut).toHaveBeenLastCalledWith('/api/mindstone-appearance', { theme: 'classic' });
    await waitFor(() => expect(mockGet).toHaveBeenCalledTimes(2));
    expect(api.theme).toBe('classic');
  });

  it("an unsaved change left by another account is never saved into this one's record, and is removed", async () => {
    // Alice changed the theme, the save failed, then she signed out; Bob signs in on this browser.
    localStorage.setItem('ms-theme', 'classic');
    localStorage.setItem('ms-theme-account', 'alice');
    localStorage.setItem(
      'ms-theme-pending',
      JSON.stringify({ account: 'alice', fields: ['theme'] }),
    );
    mockGet.mockResolvedValue({ theme: null, mode: null });
    mockAuth = { isAuthenticated: true, user: { id: 'bob' } };
    render(tree());
    await waitFor(() => expect(mockGet).toHaveBeenCalled());
    await waitFor(() => expect(api.theme).toBe('aviator'));
    expect(mockPut).not.toHaveBeenCalled();
    expect(localStorage.getItem('ms-theme-pending')).toBeNull();
  });

  it('a server without the route (an error) leaves the browser’s choice applied', async () => {
    localStorage.setItem('ms-theme', 'classic');
    mockGet.mockRejectedValue(new Error('404'));
    mockAuth = { isAuthenticated: true, user: { id: 'u1' } };
    render(tree());
    await waitFor(() => expect(mockGet).toHaveBeenCalled());
    expect(api.theme).toBe('classic');
  });
});
