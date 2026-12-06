import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import UpdatesCard, { updateCommand } from '../UpdatesCard';

const mockGet = jest.fn();
const mockPost = jest.fn();

jest.mock('librechat-data-provider', () => ({
  Constants: { VERSION: '0.1.0-beta' },
  request: {
    get: (...args: unknown[]) => mockGet(...args),
    post: (...args: unknown[]) => mockPost(...args),
  },
}));
const mockLocalize = (key: string, values?: Record<string, string>) =>
  values ? `${key}:${Object.values(values).join('|')}` : key;
jest.mock('~/hooks', () => ({ useLocalize: () => mockLocalize }));

const newer = {
  ok: true,
  current: { version: '0.2.0-beta' },
  check: { check: true, intervalHours: 24, repo: 'MindStone-Agent/MindStone-Agent' },
  checkedAt: '2026-12-06T01:00:00.000Z',
  latest: {
    version: '0.3.0-beta',
    tag: 'v0.3.0-beta',
    url: 'https://github.com/MindStone-Agent/MindStone-Agent/releases/tag/v0.3.0-beta',
    prerelease: true,
    notes: '<img src=x onerror=alert(1)> **Bold** notes',
    consoleVersion: '0.2.0-beta',
  },
  updateAvailable: true,
  error: null,
};

describe('UpdatesCard (MindStone-Agent #322)', () => {
  beforeEach(() => {
    mockGet.mockReset();
    mockPost.mockReset();
  });

  it('shows both versions, the available update, the install command and the notes as text', async () => {
    mockGet.mockResolvedValue(newer);
    const { container } = render(<UpdatesCard className="card" />);
    expect(await screen.findByTestId('ms-updates-available')).toBeInTheDocument();
    expect(mockGet).toHaveBeenCalledWith('/api/mindstone/admin/updates');
    expect(screen.getByTestId('ms-updates-current')).toHaveTextContent(
      'com_mindstone_updates_current:0.2.0-beta|0.1.0-beta',
    );
    expect(screen.getByTestId('ms-updates-command')).toHaveTextContent(
      'install-stack.sh --ref v0.3.0-beta --console-ref v0.2.0-beta',
    );
    // The release notes are untrusted: shown as text, never as markup.
    expect(
      screen.getByText(/<img src=x onerror=alert\(1\)> \*\*Bold\*\* notes/),
    ).toBeInTheDocument();
    expect(container.querySelector('img')).toBeNull();
    expect(container.querySelector('strong')).toBeNull();
    const link = screen.getByRole('link', { name: 'com_mindstone_updates_release_link' });
    expect(link).toHaveAttribute('href', newer.latest.url);
    expect(link).toHaveAttribute('rel', 'noopener noreferrer');
  });

  it('says up to date when the newest release is not newer', async () => {
    mockGet.mockResolvedValue({
      ...newer,
      updateAvailable: false,
      latest: { ...newer.latest, version: '0.2.0-beta' },
    });
    render(<UpdatesCard className="card" />);
    expect(await screen.findByTestId('ms-updates-current-latest')).toHaveTextContent(
      'com_mindstone_updates_up_to_date:0.2.0-beta',
    );
    expect(screen.queryByTestId('ms-updates-available')).toBeNull();
  });

  it('drops a release link that is not a GitHub page', async () => {
    mockGet.mockResolvedValue({
      ...newer,
      latest: { ...newer.latest, url: 'https://evil.example/x' },
    });
    render(<UpdatesCard className="card" />);
    await screen.findByTestId('ms-updates-notes');
    expect(screen.queryByRole('link', { name: 'com_mindstone_updates_release_link' })).toBeNull();
  });

  it('checks now and shows the new answer', async () => {
    mockGet.mockResolvedValue({ ...newer, checkedAt: null, latest: null, updateAvailable: false });
    mockPost.mockResolvedValue(newer);
    render(<UpdatesCard className="card" />);
    fireEvent.click(await screen.findByRole('button', { name: 'com_mindstone_updates_check_now' }));
    expect(await screen.findByTestId('ms-updates-available')).toBeInTheDocument();
    expect(mockPost).toHaveBeenCalledWith('/api/mindstone/admin/updates/check', {});
  });

  it("shows the gateway's reason when a check is refused", async () => {
    mockGet.mockResolvedValue({ ...newer, latest: null, updateAvailable: false });
    mockPost.mockRejectedValue({ response: { data: { error: 'update checks are off' } } });
    render(<UpdatesCard className="card" />);
    fireEvent.click(await screen.findByRole('button', { name: 'com_mindstone_updates_check_now' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('update checks are off');
  });

  it('says checks are off and disables Check now', async () => {
    mockGet.mockResolvedValue({
      ...newer,
      check: { check: false },
      checkedAt: null,
      latest: null,
      updateAvailable: false,
    });
    render(<UpdatesCard className="card" />);
    expect(await screen.findByTestId('ms-updates-off')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'com_mindstone_updates_check_now' })).toBeDisabled();
  });

  it("shows the last check's error", async () => {
    mockGet.mockResolvedValue({ ...newer, error: 'the releases API answered 500' });
    render(<UpdatesCard className="card" />);
    expect(await screen.findByTestId('ms-updates-error')).toHaveTextContent(
      'com_mindstone_updates_error:the releases API answered 500',
    );
  });

  it('shows no card for a gateway without release checks (404)', async () => {
    mockGet.mockRejectedValue({
      response: { status: 404, data: { error: 'unknown admin endpoint' } },
    });
    const { container } = render(<UpdatesCard className="card" />);
    await waitFor(() => expect(mockGet).toHaveBeenCalled());
    await waitFor(() => expect(container.querySelector('[data-testid="ms-updates"]')).toBeNull());
    expect(screen.queryByText(/unknown admin endpoint/)).toBeNull();
  });

  it("shows the proxy's own words for a load error other than 404", async () => {
    mockGet.mockRejectedValue({
      response: { status: 503, data: { error: 'MINDSTONE_GATEWAY_URL must be set' } },
    });
    render(<UpdatesCard className="card" />);
    await waitFor(() =>
      expect(screen.getByRole('alert')).toHaveTextContent('MINDSTONE_GATEWAY_URL must be set'),
    );
  });

  it('says so when the updates cannot be loaded', async () => {
    mockGet.mockRejectedValue(new Error('network'));
    render(<UpdatesCard className="card" />);
    await waitFor(() =>
      expect(screen.getByRole('alert')).toHaveTextContent('com_mindstone_updates_load_failed'),
    );
  });

  it('leaves the Console ref out when the notes name none', () => {
    expect(updateCommand({ ...newer.latest, consoleVersion: null })).toBe(
      'install-stack.sh --ref v0.3.0-beta',
    );
  });
});
