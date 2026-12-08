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
      expect(mockPut).toHaveBeenLastCalledWith('/api/mindstone-appearance', {
        theme: 'aviator',
        mode: 'dark',
      }),
    );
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
