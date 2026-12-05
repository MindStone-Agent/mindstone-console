import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import UnlockBanner, { RECHECK_MS, untilTime } from '../UnlockBanner';

const mockLocalize = (key: string, values?: Record<string, string>) =>
  values ? `${key}:${Object.values(values).join('|')}` : key;
jest.mock('~/hooks', () => ({
  useLocalize: () => mockLocalize,
}));

const mockGet = jest.fn();
const mockPost = jest.fn();
jest.mock('librechat-data-provider', () => ({
  ...jest.requireActual('librechat-data-provider'),
  request: {
    get: (...args: unknown[]) => mockGet(...args),
    post: (...args: unknown[]) => mockPost(...args),
  },
}));

/** An hour from now, as a fresh grant would say. */
const EXPIRES = new Date(Date.now() + 3_600_000).toISOString();

function locked() {
  mockGet.mockResolvedValue({ permissions: { advancedSettings: false } });
}

describe('UnlockBanner (punch list #3)', () => {
  afterEach(() => {
    jest.clearAllMocks();
    jest.useRealTimers();
  });

  it('shows "Changes are locked" with an unlock button when advanced settings are off', async () => {
    locked();
    render(<UnlockBanner />);
    const banner = await screen.findByTestId('ms-unlock-banner');
    expect(banner).toHaveAttribute('data-state', 'locked');
    expect(banner).toHaveTextContent('com_mindstone_unlock_locked');
    expect(screen.getByTestId('ms-unlock-open')).toHaveTextContent('com_mindstone_unlock_button');
  });

  it('sends the grant only after the dialog is confirmed, then refreshes the page', async () => {
    locked();
    const onChange = jest.fn();
    mockPost.mockResolvedValue({ permissions: { advancedSettings: true, expiresAt: EXPIRES } });
    render(<UnlockBanner onChange={onChange} />);

    fireEvent.click(await screen.findByTestId('ms-unlock-open'));
    expect(await screen.findByText('com_mindstone_unlock_dialog_body')).toBeInTheDocument();
    expect(mockPost).not.toHaveBeenCalled();

    fireEvent.click(screen.getByTestId('ms-unlock-confirm'));
    await waitFor(() => expect(onChange).toHaveBeenCalledTimes(1));
    expect(mockPost).toHaveBeenCalledTimes(1);
    expect(mockPost).toHaveBeenCalledWith('/api/mindstone/admin/permissions/advanced', {
      enabled: true,
      confirm: 'enable advanced settings',
    });
    const banner = screen.getByTestId('ms-unlock-banner');
    await waitFor(() => expect(banner).toHaveAttribute('data-state', 'unlocked'));
    expect(banner).toHaveTextContent(`com_mindstone_unlock_until:${untilTime(EXPIRES)}`);
    expect(screen.getByTestId('ms-unlock-lock-now')).toBeInTheDocument();
  });

  it('sends nothing when the dialog is cancelled', async () => {
    locked();
    render(<UnlockBanner />);
    fireEvent.click(await screen.findByTestId('ms-unlock-open'));
    fireEvent.click(await screen.findByRole('button', { name: /cancel/i }));
    await waitFor(() =>
      expect(screen.queryByText('com_mindstone_unlock_dialog_body')).not.toBeInTheDocument(),
    );
    expect(mockPost).not.toHaveBeenCalled();
  });

  it('locks again with Lock now', async () => {
    mockGet.mockResolvedValue({ permissions: { advancedSettings: true, expiresAt: EXPIRES } });
    mockPost.mockResolvedValue({ permissions: { advancedSettings: false } });
    const onChange = jest.fn();
    render(<UnlockBanner onChange={onChange} />);
    fireEvent.click(await screen.findByTestId('ms-unlock-lock-now'));
    await waitFor(() => expect(onChange).toHaveBeenCalled());
    expect(mockPost).toHaveBeenCalledWith('/api/mindstone/admin/permissions/advanced', {
      enabled: false,
    });
    await waitFor(() =>
      expect(screen.getByTestId('ms-unlock-banner')).toHaveAttribute('data-state', 'locked'),
    );
  });

  it("shows the gateway's refusal and stays locked", async () => {
    locked();
    mockPost.mockRejectedValue({ response: { status: 400, data: { error: 'refused here' } } });
    render(<UnlockBanner />);
    fireEvent.click(await screen.findByTestId('ms-unlock-open'));
    fireEvent.click(await screen.findByTestId('ms-unlock-confirm'));
    expect(await screen.findByRole('alert')).toHaveTextContent('refused here');
    expect(screen.getByTestId('ms-unlock-banner')).toHaveAttribute('data-state', 'locked');
  });

  it('reads the permissions again when the grant runs out, and refreshes the page', async () => {
    jest.useFakeTimers();
    const soon = new Date(Date.now() + 5_000).toISOString();
    mockGet
      .mockResolvedValueOnce({ permissions: { advancedSettings: true, expiresAt: soon } })
      .mockResolvedValue({ permissions: { advancedSettings: false } });
    const onChange = jest.fn();
    render(<UnlockBanner onChange={onChange} />);
    await act(async () => {
      await Promise.resolve();
    });
    expect(screen.getByTestId('ms-unlock-banner')).toHaveAttribute('data-state', 'unlocked');
    await act(async () => {
      jest.advanceTimersByTime(7_000);
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(mockGet).toHaveBeenCalledTimes(2);
    expect(screen.getByTestId('ms-unlock-banner')).toHaveAttribute('data-state', 'locked');
    expect(onChange).toHaveBeenCalledTimes(1);
  });

  it('asks slowly when the gateway still says unlocked after the end by this clock', async () => {
    jest.useFakeTimers();
    // This browser's clock is ahead: the grant ended a minute ago here, but not on the gateway.
    const past = new Date(Date.now() - 60_000).toISOString();
    // A fresh answer each time, as from the network.
    mockGet.mockImplementation(async () => ({
      permissions: { advancedSettings: true, expiresAt: past },
    }));
    const onChange = jest.fn();
    render(<UnlockBanner onChange={onChange} />);
    /** Steps the clock in small slices, letting each read's promise settle in between. */
    const run = async (ms: number) => {
      for (let step = 0; step < ms / 100; step++) {
        await act(async () => {
          jest.advanceTimersByTime(100);
          for (let tick = 0; tick < 5; tick++) {
            await Promise.resolve();
          }
        });
      }
    };
    await run(2_000);
    expect(screen.getByTestId('ms-unlock-banner')).toHaveAttribute('data-state', 'unlocked');
    expect(mockGet.mock.calls.length).toBeLessThanOrEqual(2);
    await run(RECHECK_MS);
    expect(mockGet.mock.calls.length).toBeLessThanOrEqual(3);
    expect(onChange).not.toHaveBeenCalled();
    expect(screen.getByTestId('ms-unlock-banner')).toHaveAttribute('data-state', 'unlocked');
  });

  it("says when it couldn't read the permissions, and retries on request", async () => {
    mockGet.mockRejectedValueOnce(new Error('down'));
    mockGet.mockResolvedValue({ permissions: { advancedSettings: false } });
    render(<UnlockBanner />);
    const banner = await screen.findByTestId('ms-unlock-banner');
    expect(banner).toHaveAttribute('data-state', 'unknown');
    expect(banner).toHaveTextContent('com_mindstone_unlock_unknown');
    fireEvent.click(screen.getByTestId('ms-unlock-retry'));
    await waitFor(() =>
      expect(screen.getByTestId('ms-unlock-banner')).toHaveAttribute('data-state', 'locked'),
    );
    expect(mockGet).toHaveBeenCalledTimes(2);
  });
});
