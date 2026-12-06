import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import MindStoneUpdateBanner, { UPDATE_BANNER_DISMISSED_KEY } from '../UpdateBanner';
import { SETUP_DONE_KEY } from '../SetupBanner';

let mockRole: string | undefined;
const mockGet = jest.fn();

jest.mock('librechat-data-provider', () => ({
  request: { get: (...args: unknown[]) => mockGet(...args) },
  SystemRoles: { ADMIN: 'ADMIN', USER: 'USER' },
}));
const mockLocalize = (key: string, values?: Record<string, string>) =>
  values ? `${key}:${Object.values(values).join('|')}` : key;
jest.mock('~/hooks', () => ({
  useLocalize: () => mockLocalize,
  useAuthContext: () => ({ user: mockRole ? { id: 'u1', role: mockRole } : undefined }),
}));

const updates = (updateAvailable: boolean, version = '0.3.0-beta') => ({
  ok: true,
  current: { version: '0.2.0-beta' },
  latest: { version, tag: `v${version}` },
  updateAvailable,
});

function serve(answers: Record<string, unknown>) {
  mockGet.mockImplementation((url: string) =>
    url in answers ? Promise.resolve(answers[url]) : Promise.reject(new Error(`unexpected ${url}`)),
  );
}

/** Let every pending request and state update settle. */
const settle = () => act(() => new Promise((resolve) => setTimeout(resolve, 0)));

function renderBanner() {
  return render(
    <MemoryRouter initialEntries={['/c/new']}>
      <Routes>
        <Route path="/c/new" element={<MindStoneUpdateBanner />} />
        <Route path="/mindstone" element={<p data-testid="settings-page" />} />
      </Routes>
    </MemoryRouter>,
  );
}

describe('MindStoneUpdateBanner (MindStone-Agent #322)', () => {
  beforeEach(() => {
    sessionStorage.clear();
    mockGet.mockReset();
    mockRole = 'ADMIN';
  });

  it('shows an admin the update once setup is done, and opens the Updates card', async () => {
    sessionStorage.setItem(SETUP_DONE_KEY, '1');
    serve({ '/api/mindstone/admin/updates': updates(true) });
    renderBanner();
    const banner = await screen.findByTestId('mindstone-update-banner');
    expect(banner).toHaveTextContent('com_mindstone_update_banner:0.3.0-beta');
    expect(banner).toHaveTextContent('com_mindstone_update_banner_current:0.2.0-beta');
    // Setup is known done: no status call.
    expect(mockGet).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', { name: 'com_mindstone_update_banner_action' }));
    expect(await screen.findByTestId('settings-page')).toBeInTheDocument();
  });

  it('asks the status once when setup is not known to be done, and shows when it is', async () => {
    serve({
      '/api/mindstone/admin/updates': updates(true),
      '/api/mindstone/admin/status': { onboarded: true },
    });
    renderBanner();
    expect(await screen.findByTestId('mindstone-update-banner')).toBeInTheDocument();
    expect(mockGet).toHaveBeenCalledWith('/api/mindstone/admin/status');
    // Remembered for the tab, so neither banner asks the status again.
    expect(sessionStorage.getItem(SETUP_DONE_KEY)).toBe('1');
  });

  it('stays hidden while setup is not done, so it never sits on the setup banner', async () => {
    serve({
      '/api/mindstone/admin/updates': updates(true),
      '/api/mindstone/admin/status': { onboarded: false },
    });
    renderBanner();
    await waitFor(() => expect(mockGet).toHaveBeenCalledWith('/api/mindstone/admin/status'));
    await settle();
    expect(screen.queryByTestId('mindstone-update-banner')).toBeNull();
    expect(sessionStorage.getItem(SETUP_DONE_KEY)).toBeNull();
  });

  it('stays hidden, and asks nothing else, when there is no update', async () => {
    serve({ '/api/mindstone/admin/updates': updates(false) });
    renderBanner();
    await settle();
    expect(mockGet).toHaveBeenCalledTimes(1);
    expect(screen.queryByTestId('mindstone-update-banner')).toBeNull();
  });

  it('stays hidden, without an error, when the call fails', async () => {
    serve({});
    renderBanner();
    await settle();
    expect(mockGet).toHaveBeenCalled();
    expect(screen.queryByTestId('mindstone-update-banner')).toBeNull();
  });

  it('never shows to, or asks for, a regular user', async () => {
    mockRole = 'USER';
    serve({ '/api/mindstone/admin/updates': updates(true) });
    renderBanner();
    await settle();
    expect(mockGet).not.toHaveBeenCalled();
    expect(screen.queryByTestId('mindstone-update-banner')).toBeNull();
  });

  it('dismissing lasts for that version, and a newer version shows again', async () => {
    sessionStorage.setItem(SETUP_DONE_KEY, '1');
    serve({ '/api/mindstone/admin/updates': updates(true) });
    const first = renderBanner();
    fireEvent.click(
      await screen.findByRole('button', { name: 'com_mindstone_update_banner_dismiss' }),
    );
    expect(screen.queryByTestId('mindstone-update-banner')).toBeNull();
    expect(sessionStorage.getItem(UPDATE_BANNER_DISMISSED_KEY)).toBe('0.3.0-beta');
    first.unmount();
    renderBanner();
    await settle();
    expect(mockGet).toHaveBeenCalledTimes(2);
    expect(screen.queryByTestId('mindstone-update-banner')).toBeNull();
    serve({ '/api/mindstone/admin/updates': updates(true, '0.4.0-beta') });
    renderBanner();
    expect(await screen.findByTestId('mindstone-update-banner')).toHaveTextContent('0.4.0-beta');
  });
});
