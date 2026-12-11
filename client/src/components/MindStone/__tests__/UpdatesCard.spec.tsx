import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import UpdatesCard, { isRunFor, localUpdateCommand, POLL_MS, updateCommand } from '../UpdatesCard';

const mockGet = jest.fn();
const mockPost = jest.fn();
const mockDelete = jest.fn();

jest.mock('librechat-data-provider', () => ({
  Constants: { VERSION: '0.1.0-beta' },
  request: {
    get: (...args: unknown[]) => mockGet(...args),
    post: (...args: unknown[]) => mockPost(...args),
    delete: (...args: unknown[]) => mockDelete(...args),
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
  installer: 'sh',
};

describe('UpdatesCard (MindStone-Agent #322)', () => {
  beforeEach(() => {
    mockGet.mockReset();
    mockPost.mockReset();
    mockDelete.mockReset();
  });

  it('shows both versions, the available update, the install command and the formatted notes', async () => {
    mockGet.mockResolvedValue(newer);
    const { container } = render(<UpdatesCard className="card" />);
    expect(await screen.findByTestId('ms-updates-available')).toBeInTheDocument();
    expect(mockGet).toHaveBeenCalledWith('/api/mindstone/admin/updates');
    expect(screen.getByTestId('ms-updates-current')).toHaveTextContent(
      'com_mindstone_updates_current:0.2.0-beta|0.1.0-beta',
    );
    expect(screen.getByTestId('ms-updates-command')).toHaveTextContent(
      'curl -fsSL https://raw.githubusercontent.com/MindStone-Agent/MindStone-Agent/v0.3.0-beta/install-stack.sh | bash -s -- --ref v0.3.0-beta --console-ref v0.2.0-beta',
    );
    // The release notes are untrusted: formatted as Markdown, with their HTML dropped (#173).
    const notes = screen.getByTestId('ms-release-notes');
    expect(notes.querySelector('strong')).toHaveTextContent('Bold');
    expect(notes).toHaveTextContent('Bold notes');
    expect(container.querySelector('img')).toBeNull();
    expect(notes.textContent).not.toMatch(/onerror|<img/);
    const link = screen.getByRole('link', { name: 'com_mindstone_updates_release_link' });
    expect(link).toHaveAttribute('href', newer.latest.url);
    expect(link).toHaveAttribute('rel', 'noopener noreferrer');
    // #178: the notes toggle, the release link and Check now are 44 px targets at phone width.
    expect(
      screen.getByText('com_mindstone_updates_notes:0.3.0-beta').closest('summary'),
    ).toHaveClass('py-3', 'sm:py-0');
    expect(link).toHaveClass('min-h-11', 'sm:min-h-0', 'inline-flex', 'items-center');
    expect(screen.getByRole('button', { name: 'com_mindstone_updates_check_now' })).toHaveClass(
      'min-h-11',
      'sm:min-h-0',
    );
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
    expect(updateCommand({ ...newer.latest, consoleVersion: null }, 'sh')).toBe(
      'curl -fsSL https://raw.githubusercontent.com/MindStone-Agent/MindStone-Agent/v0.3.0-beta/install-stack.sh | bash -s -- --ref v0.3.0-beta',
    );
    expect(updateCommand({ ...newer.latest, consoleVersion: null }, 'ps1')).toBe(
      '& ([scriptblock]::Create((irm https://raw.githubusercontent.com/MindStone-Agent/MindStone-Agent/v0.3.0-beta/install-stack.ps1))) -Ref v0.3.0-beta',
    );
  });

  it('a Windows install (MindStone-Agent #357) is shown the PowerShell command, and that the updater is not there yet', async () => {
    mockGet.mockResolvedValue({ ...newer, installer: 'ps1' });
    render(<UpdatesCard className="card" />);
    expect(await screen.findByTestId('ms-updates-command')).toHaveTextContent(
      '& ([scriptblock]::Create((irm https://raw.githubusercontent.com/MindStone-Agent/MindStone-Agent/v0.3.0-beta/install-stack.ps1))) -Ref v0.3.0-beta -ConsoleRef v0.2.0-beta',
    );
    expect(screen.getByTestId('ms-updates-command')).not.toHaveTextContent('install-stack.sh');
    expect(screen.getByTestId('ms-updates-no-updater')).toHaveTextContent(
      'com_mindstone_updates_no_updater_windows',
    );
    expect(screen.queryByText('com_mindstone_updates_no_updater')).not.toBeInTheDocument();
    // The install folder: -Dir on Windows, so a non-default install isn't installed again in the default folder.
    expect(screen.getByTestId('ms-updates-dir')).toHaveTextContent(
      'com_mindstone_updates_dir_windows',
    );
  });

  it('the command fetches the installer from the repo the gateway checks, and only an owner/name repo', () => {
    expect(updateCommand(newer.latest, 'sh', 'acme/fork-agent')).toContain(
      'https://raw.githubusercontent.com/acme/fork-agent/v0.3.0-beta/install-stack.sh',
    );
    expect(updateCommand(newer.latest, 'ps1', 'acme/fork; rm -rf /')).toContain(
      'https://raw.githubusercontent.com/MindStone-Agent/MindStone-Agent/v0.3.0-beta/install-stack.ps1',
    );
  });

  it('when the gateway cannot tell the installer, no command: a pointer to the README with the release', async () => {
    const { installer: _installer, ...unknown } = newer;
    mockGet.mockResolvedValue(unknown);
    render(<UpdatesCard className="card" />);
    expect(await screen.findByTestId('ms-updates-readme')).toHaveTextContent(
      'com_mindstone_updates_readme:v0.3.0-beta',
    );
    expect(screen.queryByTestId('ms-updates-command')).not.toBeInTheDocument();
    expect(screen.queryByTestId('ms-updates-no-updater')).not.toBeInTheDocument();
    expect(screen.queryByTestId('ms-updates-dir')).not.toBeInTheDocument();
  });
});

describe('UpdatesCard: an install built from local checkouts (MindStone-Agent #375)', () => {
  beforeEach(() => {
    mockGet.mockReset();
  });

  it('both halves local (one repository, or two checkouts): pull, then run the installer again with no ref', async () => {
    mockGet.mockResolvedValue({ ...newer, localSource: 'both' });
    render(<UpdatesCard className="card" />);
    expect(await screen.findByTestId('ms-updates-local')).toHaveTextContent(
      'com_mindstone_updates_local_both:v0.3.0-beta|v0.2.0-beta',
    );
    expect(screen.getByTestId('ms-updates-command')).toHaveTextContent(/^\.\/install-stack\.sh$/);
    expect(screen.getByTestId('ms-updates-dir')).toHaveTextContent(/^com_mindstone_updates_dir$/);
    expect(screen.queryByTestId('ms-updates-no-updater')).not.toBeInTheDocument();
    expect(screen.queryByTestId('ms-updates-readme')).not.toBeInTheDocument();
  });

  it('install-stack.ps1, both local: the PowerShell command from the checkout, with no -Ref', async () => {
    mockGet.mockResolvedValue({ ...newer, installer: 'ps1', localSource: 'both' });
    render(<UpdatesCard className="card" />);
    expect(await screen.findByTestId('ms-updates-command')).toHaveTextContent(
      /^powershell -ExecutionPolicy Bypass -File \.\\install-stack\.ps1$/,
    );
    expect(screen.getByTestId('ms-updates-dir')).toHaveTextContent(
      'com_mindstone_updates_dir_windows',
    );
  });

  it('only MindStone-Agent local: the re-run takes the Console release as its ref, since the Console is cloned at it', async () => {
    mockGet.mockResolvedValue({ ...newer, localSource: 'msa' });
    render(<UpdatesCard className="card" />);
    expect(await screen.findByTestId('ms-updates-local')).toHaveTextContent(
      'com_mindstone_updates_local_msa:v0.3.0-beta|v0.2.0-beta',
    );
    expect(screen.getByTestId('ms-updates-command')).toHaveTextContent(
      /^\.\/install-stack\.sh --console-ref v0\.2\.0-beta$/,
    );
    expect(localUpdateCommand(newer.latest, 'ps1', 'msa')).toBe(
      'powershell -ExecutionPolicy Bypass -File .\\install-stack.ps1 -ConsoleRef v0.2.0-beta',
    );
    expect(localUpdateCommand({ ...newer.latest, consoleVersion: null }, 'sh', 'msa')).toBe(
      './install-stack.sh',
    );
  });

  it('only the Console local: MindStone-Agent from GitHub at the release, with no Console ref', async () => {
    mockGet.mockResolvedValue({ ...newer, localSource: 'console' });
    render(<UpdatesCard className="card" />);
    expect(await screen.findByTestId('ms-updates-local')).toHaveTextContent(
      'com_mindstone_updates_local_console:v0.3.0-beta|v0.2.0-beta',
    );
    expect(screen.getByTestId('ms-updates-command')).toHaveTextContent(
      /^curl -fsSL https:\/\/raw\.githubusercontent\.com\/MindStone-Agent\/MindStone-Agent\/v0\.3\.0-beta\/install-stack\.sh \| bash -s -- --ref v0\.3\.0-beta$/,
    );
    expect(localUpdateCommand(newer.latest, 'ps1', 'console')).toBe(
      '& ([scriptblock]::Create((irm https://raw.githubusercontent.com/MindStone-Agent/MindStone-Agent/v0.3.0-beta/install-stack.ps1))) -Ref v0.3.0-beta',
    );
  });

  it('with the host updater installed, no Update button: the updater does not update a local-checkout install', async () => {
    mockGet.mockResolvedValue({
      ...newer,
      localSource: 'both',
      updater: { installed: true, lastSeen: '2026-12-06T01:00:00Z', status: null, pending: null },
    });
    render(<UpdatesCard className="card" />);
    expect(await screen.findByTestId('ms-updates-local')).toBeInTheDocument();
    expect(screen.queryByTestId('ms-updates-update')).not.toBeInTheDocument();
    expect(screen.getByTestId('ms-updates-command')).toHaveTextContent(/^\.\/install-stack\.sh$/);
  });

  it('an unknown installer: the pull-and-run-again words, with no command; no Console version names none', async () => {
    const { installer: _installer, ...unknown } = newer;
    mockGet.mockResolvedValue({
      ...unknown,
      latest: { ...newer.latest, consoleVersion: null },
      localSource: 'msa',
    });
    render(<UpdatesCard className="card" />);
    expect(await screen.findByTestId('ms-updates-local')).toHaveTextContent(
      'com_mindstone_updates_local_no_command:v0.3.0-beta|com_mindstone_updates_local_console_release',
    );
    expect(screen.queryByTestId('ms-updates-command')).not.toBeInTheDocument();
    expect(screen.queryByTestId('ms-updates-readme')).not.toBeInTheDocument();
  });

  it('localSource anything else is a release install, as before', async () => {
    mockGet.mockResolvedValue({ ...newer, localSource: true });
    render(<UpdatesCard className="card" />);
    expect(await screen.findByTestId('ms-updates-command')).toHaveTextContent('--ref v0.3.0-beta');
    expect(screen.getByTestId('ms-updates-command')).toHaveTextContent('--console-ref v0.2.0-beta');
    expect(screen.queryByTestId('ms-updates-local')).not.toBeInTheDocument();
    expect(localUpdateCommand(newer.latest, undefined, 'both')).toBeNull();
  });
});

describe('UpdatesCard: updating from the Console (MindStone-Agent #322 part C)', () => {
  const withUpdater = (updater: Record<string, unknown>) => ({
    ...newer,
    updater: {
      installed: true,
      lastSeen: '2026-12-06T01:00:00Z',
      status: null,
      pending: null,
      ...updater,
    },
  });

  beforeEach(() => {
    mockGet.mockReset();
    mockPost.mockReset();
    mockDelete.mockReset();
  });
  afterEach(() => {
    jest.useRealTimers();
  });

  it('without a running updater, shows the installer command and how to add the updater, and no Update', async () => {
    mockGet.mockResolvedValue({
      ...newer,
      updater: { installed: false, lastSeen: null, status: null, pending: null },
    });
    render(<UpdatesCard className="card" />);
    expect(await screen.findByTestId('ms-updates-command')).toBeInTheDocument();
    expect(screen.getByText('com_mindstone_updates_no_updater')).toBeInTheDocument();
    expect(screen.getByTestId('ms-updates-dir')).toHaveTextContent(/^com_mindstone_updates_dir$/);
    expect(screen.queryByTestId('ms-updates-update')).not.toBeInTheDocument();
  });

  it('with the updater, Update asks first, then requests exactly the newer version', async () => {
    mockGet.mockResolvedValue(withUpdater({}));
    mockPost.mockResolvedValue(
      withUpdater({
        pending: { version: '0.3.0-beta', requestedBy: 'u1', at: '2026-12-06T01:01:00Z' },
      }),
    );
    render(<UpdatesCard className="card" />);
    fireEvent.click(await screen.findByTestId('ms-updates-update'));
    expect(screen.getByTestId('ms-updates-confirm')).toHaveTextContent(
      'com_mindstone_updates_confirm:0.3.0-beta',
    );
    expect(mockPost).not.toHaveBeenCalled();
    fireEvent.click(screen.getByTestId('ms-updates-confirm-yes'));
    await waitFor(() =>
      expect(mockPost).toHaveBeenCalledWith('/api/mindstone/admin/updates/apply', {
        version: '0.3.0-beta',
      }),
    );
    expect(await screen.findByTestId('ms-updates-pending')).toHaveTextContent('0.3.0-beta|u1');
    expect(screen.queryByTestId('ms-updates-update')).not.toBeInTheDocument();
  });

  it('Cancel sends nothing', async () => {
    mockGet.mockResolvedValue(withUpdater({}));
    render(<UpdatesCard className="card" />);
    fireEvent.click(await screen.findByTestId('ms-updates-update'));
    fireEvent.click(screen.getByText('com_mindstone_updates_confirm_no'));
    expect(screen.queryByTestId('ms-updates-confirm')).not.toBeInTheDocument();
    expect(mockPost).not.toHaveBeenCalled();
  });

  it("shows the gateway's own reason when the request is refused (advanced settings off)", async () => {
    mockGet.mockResolvedValue(withUpdater({}));
    mockPost.mockRejectedValue({
      response: {
        status: 403,
        data: { ok: false, error: 'updating the server needs the advanced-settings permission' },
      },
    });
    render(<UpdatesCard className="card" />);
    fireEvent.click(await screen.findByTestId('ms-updates-update'));
    fireEvent.click(screen.getByTestId('ms-updates-confirm-yes'));
    expect(await screen.findByTestId('ms-updates-apply-error')).toHaveTextContent(
      'updating the server needs the advanced-settings permission',
    );
  });

  it('a waiting request can be withdrawn', async () => {
    mockGet
      .mockResolvedValueOnce(
        withUpdater({
          pending: { version: '0.3.0-beta', requestedBy: 'u1', at: '2026-12-06T01:01:00Z' },
        }),
      )
      .mockResolvedValue(withUpdater({}));
    mockDelete.mockResolvedValue({ ok: true });
    render(<UpdatesCard className="card" />);
    fireEvent.click(await screen.findByTestId('ms-updates-withdraw'));
    await waitFor(() =>
      expect(mockDelete).toHaveBeenCalledWith('/api/mindstone/admin/updates/request'),
    );
    expect(await screen.findByTestId('ms-updates-update')).toBeInTheDocument();
  });

  it('follows an update while it runs, and stops once it has finished', async () => {
    jest.useFakeTimers();
    mockGet
      .mockResolvedValueOnce(withUpdater({ status: { state: 'running', version: '0.3.0-beta' } }))
      .mockResolvedValueOnce(withUpdater({ status: { state: 'running', version: '0.3.0-beta' } }))
      .mockResolvedValue({
        ...withUpdater({
          status: { state: 'succeeded', version: '0.3.0-beta', finishedAt: '2026-12-06T01:05:00Z' },
        }),
        updateAvailable: false,
      });
    render(<UpdatesCard className="card" />);
    expect(await screen.findByTestId('ms-updates-run')).toHaveTextContent(
      'com_mindstone_updates_run_running:0.3.0-beta',
    );
    expect(screen.queryByTestId('ms-updates-update')).not.toBeInTheDocument();
    await act(async () => {
      jest.advanceTimersByTime(POLL_MS);
    });
    await act(async () => {
      jest.advanceTimersByTime(POLL_MS);
    });
    await waitFor(() =>
      expect(screen.getByTestId('ms-updates-run')).toHaveTextContent(
        'com_mindstone_updates_run_succeeded:0.3.0-beta',
      ),
    );
    const calls = mockGet.mock.calls.length;
    await act(async () => {
      jest.advanceTimersByTime(POLL_MS * 3);
    });
    // No more reads once it has finished.
    expect(mockGet.mock.calls.length).toBe(calls);
  });

  it('keeps following its own request through the gap between pickup and "running", without offering Update again', async () => {
    jest.useFakeTimers();
    const asked = '2026-12-06T02:00:00.500Z';
    const previous = {
      state: 'succeeded',
      version: '0.2.0-beta',
      startedAt: '2026-12-05T20:00:00Z',
      finishedAt: '2026-12-05T20:01:00Z',
    };
    mockGet
      .mockResolvedValueOnce(withUpdater({ status: previous }))
      // The updater took the request out of the gateway but hasn't written "running" yet.
      .mockResolvedValueOnce(withUpdater({ status: previous }))
      .mockResolvedValueOnce(
        withUpdater({
          status: { state: 'running', version: '0.3.0-beta', startedAt: '2026-12-06T02:00:40Z' },
        }),
      )
      .mockResolvedValue({
        ...withUpdater({
          status: {
            state: 'succeeded',
            version: '0.3.0-beta',
            startedAt: '2026-12-06T02:00:40Z',
            finishedAt: '2026-12-06T02:03:00Z',
          },
        }),
        updateAvailable: false,
      });
    mockPost.mockResolvedValue(
      withUpdater({
        status: previous,
        pending: { version: '0.3.0-beta', requestedBy: 'u1', at: asked },
      }),
    );
    render(<UpdatesCard className="card" />);
    fireEvent.click(await screen.findByTestId('ms-updates-update'));
    fireEvent.click(screen.getByTestId('ms-updates-confirm-yes'));
    expect(await screen.findByTestId('ms-updates-pending')).toBeInTheDocument();
    // The gap: nothing pending, the previous run's status. Still following, and no Update.
    await act(async () => {
      jest.advanceTimersByTime(POLL_MS);
    });
    expect(await screen.findByTestId('ms-updates-starting')).toHaveTextContent(
      'com_mindstone_updates_starting:0.3.0-beta',
    );
    expect(screen.queryByTestId('ms-updates-update')).not.toBeInTheDocument();
    await act(async () => {
      jest.advanceTimersByTime(POLL_MS);
    });
    expect(await screen.findByTestId('ms-updates-run')).toHaveTextContent(
      'com_mindstone_updates_run_running:0.3.0-beta',
    );
    await act(async () => {
      jest.advanceTimersByTime(POLL_MS);
    });
    await waitFor(() =>
      expect(screen.getByTestId('ms-updates-run')).toHaveTextContent(
        'com_mindstone_updates_run_succeeded:0.3.0-beta',
      ),
    );
    const calls = mockGet.mock.calls.length;
    await act(async () => {
      jest.advanceTimersByTime(POLL_MS * 3);
    });
    // Its run has ended: no more reads.
    expect(mockGet.mock.calls.length).toBe(calls);
  });

  it('a card opened while a request waits (a reload, another admin) follows it through the gap too', async () => {
    jest.useFakeTimers();
    const previous = {
      state: 'succeeded',
      version: '0.2.0-beta',
      startedAt: '2026-12-05T20:00:00Z',
      finishedAt: '2026-12-05T20:01:00Z',
    };
    mockGet
      .mockResolvedValueOnce(
        withUpdater({
          status: previous,
          pending: {
            version: '0.3.0-beta',
            requestedBy: 'other-admin',
            at: '2026-12-06T02:00:00.500Z',
          },
        }),
      )
      .mockResolvedValue(withUpdater({ status: previous }));
    render(<UpdatesCard className="card" />);
    expect(await screen.findByTestId('ms-updates-pending')).toBeInTheDocument();
    await act(async () => {
      jest.advanceTimersByTime(POLL_MS);
    });
    expect(await screen.findByTestId('ms-updates-starting')).toBeInTheDocument();
    expect(screen.queryByTestId('ms-updates-update')).not.toBeInTheDocument();
    const calls = mockGet.mock.calls.length;
    await act(async () => {
      jest.advanceTimersByTime(POLL_MS * 2);
    });
    // Still following.
    expect(mockGet.mock.calls.length).toBeGreaterThan(calls);
  });

  it('a request that waits longer than the follow time is still followed when the updater takes it', async () => {
    jest.useFakeTimers();
    const previous = {
      state: 'succeeded',
      version: '0.2.0-beta',
      startedAt: '2026-12-05T20:00:00Z',
      finishedAt: '2026-12-05T20:01:00Z',
    };
    const waiting = withUpdater({
      status: previous,
      pending: { version: '0.3.0-beta', requestedBy: 'u1', at: '2026-12-06T02:00:00.500Z' },
    });
    let pickedUp = false;
    mockGet.mockImplementation(async () =>
      pickedUp ? withUpdater({ status: previous }) : waiting,
    );
    render(<UpdatesCard className="card" />);
    expect(await screen.findByTestId('ms-updates-pending')).toBeInTheDocument();
    // Twenty minutes of waiting (the updater late: a stale lock, a timer that isn't running).
    await act(async () => {
      jest.advanceTimersByTime(20 * 60_000);
    });
    pickedUp = true;
    await act(async () => {
      jest.advanceTimersByTime(POLL_MS);
    });
    expect(await screen.findByTestId('ms-updates-starting')).toBeInTheDocument();
    expect(screen.queryByTestId('ms-updates-update')).not.toBeInTheDocument();
  });

  it('a request withdrawn elsewhere (no run follows) stops being followed after the pickup grace', async () => {
    jest.useFakeTimers();
    const previous = {
      state: 'succeeded',
      version: '0.2.0-beta',
      startedAt: '2026-12-05T20:00:00Z',
      finishedAt: '2026-12-05T20:01:00Z',
    };
    mockGet
      .mockResolvedValueOnce(
        withUpdater({
          status: previous,
          pending: {
            version: '0.3.0-beta',
            requestedBy: 'other-admin',
            at: '2026-12-06T02:00:00.500Z',
          },
        }),
      )
      .mockResolvedValue(withUpdater({ status: previous }));
    render(<UpdatesCard className="card" />);
    expect(await screen.findByTestId('ms-updates-pending')).toBeInTheDocument();
    await act(async () => {
      jest.advanceTimersByTime(POLL_MS);
    });
    expect(await screen.findByTestId('ms-updates-starting')).toBeInTheDocument();
    // The grace is a minute (the literal, not the code's own constant): still following just before it,
    await act(async () => {
      jest.advanceTimersByTime(55_000);
    });
    expect(screen.getByTestId('ms-updates-starting')).toBeInTheDocument();
    expect(screen.queryByTestId('ms-updates-update')).not.toBeInTheDocument();
    // and back to normal just after it.
    await act(async () => {
      jest.advanceTimersByTime(10_000);
    });
    // No run showed up: it was withdrawn. Back to normal, Update offered, no more reads.
    expect(await screen.findByTestId('ms-updates-update')).toBeInTheDocument();
    expect(screen.queryByTestId('ms-updates-starting')).not.toBeInTheDocument();
    const calls = mockGet.mock.calls.length;
    await act(async () => {
      jest.advanceTimersByTime(POLL_MS * 3);
    });
    expect(mockGet.mock.calls.length).toBe(calls);
  });

  it('isRunFor: the same version, started no earlier than the request (a second of slack)', () => {
    const at = '2026-12-06T02:00:00.500Z';
    expect(
      isRunFor(
        { state: 'running', version: '0.3.0-beta', startedAt: '2026-12-06T02:00:00Z' },
        { version: '0.3.0-beta', at },
      ),
    ).toBe(true);
    expect(
      isRunFor(
        { state: 'refused', version: '0.3.0-beta', finishedAt: '2026-12-06T02:01:00Z' },
        { version: '0.3.0-beta', at },
      ),
    ).toBe(true);
    expect(
      isRunFor(
        { state: 'succeeded', version: '0.3.0-beta', startedAt: '2026-12-06T01:00:00Z' },
        { version: '0.3.0-beta', at },
      ),
    ).toBe(false);
    expect(
      isRunFor(
        { state: 'succeeded', version: '0.2.0-beta', startedAt: '2026-12-06T02:05:00Z' },
        { version: '0.3.0-beta', at },
      ),
    ).toBe(false);
    expect(isRunFor(null, { version: '0.3.0-beta', at })).toBe(false);
  });

  it('a rolled-back update says so, in the updater’s own words', async () => {
    mockGet.mockResolvedValue(
      withUpdater({
        status: {
          state: 'rolled_back',
          version: '0.3.0-beta',
          error:
            'the update to v0.3.0-beta did not come up healthy; rolled back to the previous version',
        },
      }),
    );
    render(<UpdatesCard className="card" />);
    expect(await screen.findByTestId('ms-updates-run')).toHaveTextContent(
      'com_mindstone_updates_run_rolled_back:0.3.0-beta|the update to v0.3.0-beta did not come up healthy',
    );
    // Not under way: Update is offered again.
    expect(screen.getByTestId('ms-updates-update')).toBeInTheDocument();
  });
});

describe('UpdatesCard: the host updater on by default (MindStone-Agent #453)', () => {
  const view = (updater: Record<string, unknown>, extra: Record<string, unknown> = {}) => ({
    ...newer,
    ...extra,
    updater: { installed: false, lastSeen: null, status: null, pending: null, ...updater },
  });

  // The whole text, so one key never passes for another that starts with it.
  const exact = (key: string) => new RegExp(`^${key}$`);

  beforeEach(() => {
    mockGet.mockReset();
    mockPost.mockReset();
    mockDelete.mockReset();
  });

  it('turned off with --without-updater: no button, the command, and why', async () => {
    mockGet.mockResolvedValue(view({ mode: 'off' }));
    render(<UpdatesCard className="card" />);
    expect(await screen.findByTestId('ms-updates-no-updater')).toHaveTextContent(
      exact('com_mindstone_updates_updater_off'),
    );
    expect(screen.queryByTestId('ms-updates-update')).not.toBeInTheDocument();
    expect(screen.getByTestId('ms-updates-command')).toBeInTheDocument();
    expect(screen.queryByTestId('ms-updates-not-running-fix')).not.toBeInTheDocument();
  });

  it('on but not checking in: says it is not running, and where its log is', async () => {
    mockGet.mockResolvedValue(view({ mode: 'on', lastSeen: '2026-12-01T00:00:00Z' }));
    render(<UpdatesCard className="card" />);
    expect(await screen.findByTestId('ms-updates-no-updater')).toHaveTextContent(
      exact('com_mindstone_updates_updater_not_running'),
    );
    expect(screen.getByTestId('ms-updates-not-running-fix')).toHaveTextContent(
      exact('com_mindstone_updates_not_running_log'),
    );
    expect(screen.queryByTestId('ms-updates-update')).not.toBeInTheDocument();
  });

  it('on but not checking in, and its Linux user does not linger: gives the lingering fix', async () => {
    mockGet.mockResolvedValue(view({ mode: 'on', linger: false }));
    render(<UpdatesCard className="card" />);
    expect(await screen.findByTestId('ms-updates-not-running-fix')).toHaveTextContent(
      exact('com_mindstone_updates_linger_not_running'),
    );
  });

  it('a pre-#453 installer or gateway (no mode): the newest installer installs it by default', async () => {
    mockGet.mockResolvedValue(view({}));
    render(<UpdatesCard className="card" />);
    expect(await screen.findByTestId('ms-updates-no-updater')).toHaveTextContent(
      exact('com_mindstone_updates_no_updater'),
    );
    expect(screen.queryByTestId('ms-updates-not-running-fix')).not.toBeInTheDocument();
  });

  it('Windows: as before, whatever the mode', async () => {
    mockGet.mockResolvedValue(view({ mode: 'on' }, { installer: 'ps1' }));
    render(<UpdatesCard className="card" />);
    expect(await screen.findByTestId('ms-updates-no-updater')).toHaveTextContent(
      exact('com_mindstone_updates_no_updater_windows'),
    );
    expect(screen.queryByTestId('ms-updates-not-running-fix')).not.toBeInTheDocument();
  });

  it('running on Linux without lingering: Update is offered, with the warning', async () => {
    mockGet.mockResolvedValue(view({ installed: true, mode: 'on', linger: false }));
    render(<UpdatesCard className="card" />);
    expect(await screen.findByTestId('ms-updates-update')).toBeInTheDocument();
    expect(screen.getByTestId('ms-updates-linger')).toHaveTextContent(
      exact('com_mindstone_updates_linger'),
    );
  });

  it('running with no linger field (macOS): no lingering warning', async () => {
    mockGet.mockResolvedValue(view({ installed: true, mode: 'on' }));
    render(<UpdatesCard className="card" />);
    expect(await screen.findByTestId('ms-updates-update')).toBeInTheDocument();
    expect(screen.queryByTestId('ms-updates-linger')).not.toBeInTheDocument();
  });

  it('the confirmation names the version updated from and to', async () => {
    mockGet.mockResolvedValue(view({ installed: true, mode: 'on' }));
    render(<UpdatesCard className="card" />);
    fireEvent.click(await screen.findByTestId('ms-updates-update'));
    expect(screen.getByTestId('ms-updates-confirm')).toHaveTextContent(
      'com_mindstone_updates_confirm:0.3.0-beta|0.2.0-beta',
    );
  });

  it('release checks off, updater on: Update is still offered for the release the last check found', async () => {
    mockGet.mockResolvedValue(
      view({ installed: true, mode: 'on' }, { check: { ...newer.check, check: false } }),
    );
    render(<UpdatesCard className="card" />);
    expect(await screen.findByTestId('ms-updates-update')).toBeInTheDocument();
    expect(screen.getByTestId('ms-updates-off')).toBeInTheDocument();
  });

  it('release checks off and the updater turned off, at once: both say so, Check now is disabled, no Update button', async () => {
    mockGet.mockResolvedValue(
      view({ installed: true, mode: 'off' }, { check: { ...newer.check, check: false } }),
    );
    render(<UpdatesCard className="card" />);
    expect(await screen.findByTestId('ms-updates-off')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'com_mindstone_updates_check_now' })).toBeDisabled();
    expect(screen.getByTestId('ms-updates-no-updater')).toHaveTextContent(
      exact('com_mindstone_updates_updater_off'),
    );
    expect(screen.queryByTestId('ms-updates-update')).not.toBeInTheDocument();
    expect(screen.getByTestId('ms-updates-command')).toBeInTheDocument();
  });

  it('release checks off and the updater not checking in, at once: both say so, with the fix, and no Update button', async () => {
    mockGet.mockResolvedValue(
      view({ mode: 'on', linger: false }, { check: { ...newer.check, check: false } }),
    );
    render(<UpdatesCard className="card" />);
    expect(await screen.findByTestId('ms-updates-off')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'com_mindstone_updates_check_now' })).toBeDisabled();
    expect(screen.getByTestId('ms-updates-no-updater')).toHaveTextContent(
      exact('com_mindstone_updates_updater_not_running'),
    );
    expect(screen.getByTestId('ms-updates-not-running-fix')).toHaveTextContent(
      exact('com_mindstone_updates_linger_not_running'),
    );
    expect(screen.queryByTestId('ms-updates-update')).not.toBeInTheDocument();
  });

  it('a finished update names the version it came from', async () => {
    mockGet.mockResolvedValue({
      ...view({
        installed: true,
        mode: 'on',
        status: {
          state: 'succeeded',
          version: '0.3.0-beta',
          fromVersion: '0.2.0-beta',
          finishedAt: '2026-12-06T01:05:00Z',
        },
      }),
      updateAvailable: false,
    });
    render(<UpdatesCard className="card" />);
    expect(await screen.findByTestId('ms-updates-run')).toHaveTextContent(
      /com_mindstone_updates_run_succeeded_from:0\.3\.0-beta\|.*\|0\.2\.0-beta/,
    );
  });

  it('a heartbeat still fresh after --without-updater: no Update button, and it says it is off', async () => {
    mockGet.mockResolvedValue(view({ installed: true, mode: 'off' }));
    render(<UpdatesCard className="card" />);
    expect(await screen.findByTestId('ms-updates-no-updater')).toHaveTextContent(
      exact('com_mindstone_updates_updater_off'),
    );
    expect(screen.queryByTestId('ms-updates-update')).not.toBeInTheDocument();
    expect(screen.getByTestId('ms-updates-command')).toBeInTheDocument();
  });

  it('a machine that cannot run the updater: says so, not that it was turned off', async () => {
    mockGet.mockResolvedValue(view({ mode: 'unavailable' }));
    render(<UpdatesCard className="card" />);
    expect(await screen.findByTestId('ms-updates-no-updater')).toHaveTextContent(
      exact('com_mindstone_updates_updater_unavailable'),
    );
    expect(screen.queryByTestId('ms-updates-not-running-fix')).not.toBeInTheDocument();
  });

  it('with no update waiting, it still says why the updater is not there', async () => {
    mockGet.mockResolvedValue({ ...view({ mode: 'off' }), updateAvailable: false });
    render(<UpdatesCard className="card" />);
    expect(await screen.findByTestId('ms-updates-current-latest')).toBeInTheDocument();
    expect(screen.getByTestId('ms-updates-no-updater')).toHaveTextContent(
      exact('com_mindstone_updates_updater_off'),
    );
    expect(screen.queryByTestId('ms-updates-command')).not.toBeInTheDocument();
  });

  it('with no update waiting, the Linux lingering warning still shows', async () => {
    mockGet.mockResolvedValue({
      ...view({ installed: true, mode: 'on', linger: false }),
      updateAvailable: false,
    });
    render(<UpdatesCard className="card" />);
    expect(await screen.findByTestId('ms-updates-linger')).toHaveTextContent(
      exact('com_mindstone_updates_linger'),
    );
    expect(screen.queryByTestId('ms-updates-no-updater')).not.toBeInTheDocument();
  });

  it('a fresh heartbeat from a machine marked unavailable: no Update button', async () => {
    mockGet.mockResolvedValue(view({ installed: true, mode: 'unavailable' }));
    render(<UpdatesCard className="card" />);
    expect(await screen.findByTestId('ms-updates-no-updater')).toHaveTextContent(
      exact('com_mindstone_updates_updater_unavailable'),
    );
    expect(screen.queryByTestId('ms-updates-update')).not.toBeInTheDocument();
  });

  it('not running on Linux without lingering: one lingering fix, not two', async () => {
    mockGet.mockResolvedValue(view({ mode: 'on', linger: false }));
    render(<UpdatesCard className="card" />);
    expect(await screen.findByTestId('ms-updates-not-running-fix')).toHaveTextContent(
      exact('com_mindstone_updates_linger_not_running'),
    );
    expect(screen.queryByTestId('ms-updates-linger')).not.toBeInTheDocument();
  });

  it('a run whose updater stopped checking in (a logout, a reboot): it says so, with the fix', async () => {
    mockGet.mockResolvedValue({
      ...view({
        mode: 'on',
        linger: false,
        status: { state: 'running', version: '0.3.0-beta', startedAt: '2026-12-06T01:00:00Z' },
      }),
      updateAvailable: false,
    });
    render(<UpdatesCard className="card" />);
    expect(await screen.findByTestId('ms-updates-run')).toHaveTextContent(
      exact('com_mindstone_updates_run_stalled:0.3.0-beta'),
    );
    expect(screen.getByTestId('ms-updates-no-updater')).toHaveTextContent(
      exact('com_mindstone_updates_updater_not_running'),
    );
    expect(screen.getByTestId('ms-updates-not-running-fix')).toHaveTextContent(
      exact('com_mindstone_updates_linger_not_running'),
    );
  });

  it('a run rolling back when its updater stopped checking in: it says it stopped too', async () => {
    mockGet.mockResolvedValue({
      ...view({
        mode: 'on',
        status: { state: 'rolling_back', version: '0.3.0-beta', startedAt: '2026-12-06T01:00:00Z' },
      }),
      updateAvailable: false,
    });
    render(<UpdatesCard className="card" />);
    expect(await screen.findByTestId('ms-updates-run')).toHaveTextContent(
      exact('com_mindstone_updates_run_stalled:0.3.0-beta'),
    );
  });

  it('a run with the updater turned off or unavailable is not called stalled: off says so on its own', async () => {
    for (const mode of ['off', 'unavailable']) {
      mockGet.mockResolvedValue({
        ...view({
          mode,
          status: { state: 'running', version: '0.3.0-beta', startedAt: '2026-12-06T01:00:00Z' },
        }),
        updateAvailable: false,
      });
      const { unmount } = render(<UpdatesCard className="card" />);
      expect(await screen.findByTestId('ms-updates-run')).toHaveTextContent(
        exact('com_mindstone_updates_run_running:0.3.0-beta'),
      );
      unmount();
    }
  });

  it('a run the updater marked failed after it was interrupted: it did not finish, and where its backup and log are', async () => {
    mockGet.mockResolvedValue(
      view({
        installed: true,
        mode: 'on',
        status: {
          state: 'failed',
          version: '0.3.0-beta',
          startedAt: '2026-12-06T01:00:00Z',
          finishedAt: '2026-12-06T01:20:00Z',
          backup: '/home/ms/mindstone/backups/20261206T010000Z',
          error: 'the update was interrupted (the updater stopped before it finished)',
        },
      }),
    );
    render(<UpdatesCard className="card" />);
    expect(await screen.findByTestId('ms-updates-run')).toHaveTextContent(
      exact(
        'com_mindstone_updates_run_interrupted:0\\.3\\.0-beta\\|the update was interrupted \\(the updater stopped before it finished\\)\\|/home/ms/mindstone/backups/20261206T010000Z',
      ),
    );
  });

  it('a failed run the updater did not mark interrupted (no backup folder in its status) keeps the failure line', async () => {
    mockGet.mockResolvedValue(
      view({
        installed: true,
        mode: 'on',
        status: {
          state: 'failed',
          version: '0.3.0-beta',
          finishedAt: '2026-12-06T01:00:00Z',
          error: 'Console v0.3.0-beta could not be resolved to a commit',
        },
      }),
    );
    render(<UpdatesCard className="card" />);
    expect(await screen.findByTestId('ms-updates-run')).toHaveTextContent(
      exact(
        'com_mindstone_updates_run_other:0\\.3\\.0-beta\\|Console v0\\.3\\.0-beta could not be resolved to a commit',
      ),
    );
  });

  it('a waiting request while the updater checks in: it is picked up within a minute', async () => {
    mockGet.mockResolvedValue(
      view({
        installed: true,
        mode: 'on',
        pending: { version: '0.3.0-beta', requestedBy: 'admin1', at: '2026-12-06T01:00:00Z' },
      }),
    );
    render(<UpdatesCard className="card" />);
    expect(await screen.findByTestId('ms-updates-pending')).toHaveTextContent(
      /^com_mindstone_updates_pending:0\.3\.0-beta/,
    );
    expect(screen.queryByTestId('ms-updates-updater-state')).not.toBeInTheDocument();
  });

  it('a waiting request when the updater is not checking in says it waits, not that it is picked up in a minute', async () => {
    mockGet.mockResolvedValue(
      view({
        mode: 'on',
        linger: false,
        pending: { version: '0.3.0-beta', requestedBy: 'admin1', at: '2026-12-06T01:00:00Z' },
      }),
    );
    render(<UpdatesCard className="card" />);
    const pending = await screen.findByTestId('ms-updates-pending');
    expect(pending).toHaveTextContent('com_mindstone_updates_pending_waiting:0.3.0-beta');
    expect(pending).not.toHaveTextContent('com_mindstone_updates_pending:');
    expect(screen.getByTestId('ms-updates-not-running-fix')).toHaveTextContent(
      exact('com_mindstone_updates_linger_not_running'),
    );
  });
});
