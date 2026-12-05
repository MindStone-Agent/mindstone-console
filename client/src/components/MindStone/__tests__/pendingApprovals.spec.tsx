import { act, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  FIRST_READ_DELAY_MS,
  PendingApprovalsBadge,
  reportPendingApprovals,
  resetFirstReadSchedule,
} from '../pendingApprovals';

let mockRole: string | undefined;
jest.mock('~/hooks/AuthContext', () => ({
  useAuthContext: () => ({ user: mockRole ? { id: 'u1', role: mockRole } : undefined }),
}));
jest.mock('~/hooks', () => ({
  useLocalize: () => (key: string, values?: Record<string, string>) =>
    values ? `${key}:${Object.values(values).join('|')}` : key,
}));

const mockGet = jest.fn();
jest.mock('librechat-data-provider', () => ({
  ...jest.requireActual('librechat-data-provider'),
  request: { get: (...args: unknown[]) => mockGet(...args) },
}));

/** The app's own client keeps react-query's default of three retries; the badge must opt out. */
function renderBadge(client = new QueryClient()) {
  const view = render(
    <QueryClientProvider client={client}>
      <PendingApprovalsBadge />
    </QueryClientProvider>,
  );
  return { ...view, client };
}

/** Lets the page "finish loading": the first-read delay passes (jsdom has no idle callback). */
function pageLoaded() {
  act(() => {
    jest.advanceTimersByTime(FIRST_READ_DELAY_MS);
  });
}

beforeEach(() => {
  resetFirstReadSchedule();
  jest.useFakeTimers();
});

afterEach(() => {
  jest.clearAllMocks();
  jest.useRealTimers();
});

describe('the waiting-approvals badge (punch list #15)', () => {
  it('shows how many approvals are waiting, for an admin', async () => {
    mockRole = 'ADMIN';
    mockGet.mockResolvedValue({ actions: [], status: { pending: 4, approved: 0, rejected: 0 } });
    renderBadge();
    pageLoaded();
    const badge = await screen.findByTestId('ms-pending-approvals');
    expect(badge).toHaveTextContent('4');
    expect(badge).toHaveAttribute('aria-label', 'com_mindstone_appr_badge:4');
    expect(mockGet).toHaveBeenCalledWith('/api/mindstone/admin/approvals');
  });

  it('shows nothing when none are waiting', async () => {
    mockRole = 'ADMIN';
    mockGet.mockResolvedValue({ actions: [], status: { pending: 0 } });
    renderBadge();
    pageLoaded();
    await waitFor(() => expect(mockGet).toHaveBeenCalled());
    expect(screen.queryByTestId('ms-pending-approvals')).toBeNull();
  });

  it('never asks for a regular user', async () => {
    mockRole = 'USER';
    renderBadge();
    pageLoaded();
    await act(async () => {
      await Promise.resolve();
    });
    expect(mockGet).not.toHaveBeenCalled();
    expect(screen.queryByTestId('ms-pending-approvals')).toBeNull();
  });

  it('takes the count the Approvals page just read, without asking again', async () => {
    mockRole = 'ADMIN';
    mockGet.mockResolvedValue({ actions: [], status: { pending: 2 } });
    renderBadge();
    pageLoaded();
    expect(await screen.findByTestId('ms-pending-approvals')).toHaveTextContent('2');
    act(() => reportPendingApprovals(1));
    await waitFor(() => expect(screen.getByTestId('ms-pending-approvals')).toHaveTextContent('1'));
    act(() => reportPendingApprovals(0));
    await waitFor(() => expect(screen.queryByTestId('ms-pending-approvals')).toBeNull());
    expect(mockGet).toHaveBeenCalledTimes(1);
  });
});

describe('the badge stays out of the page load (Lighthouse LCP)', () => {
  it('sends nothing while the page loads, then reads once the delay has passed and the browser is idle', async () => {
    mockRole = 'ADMIN';
    mockGet.mockResolvedValue({ actions: [], status: { pending: 1 } });
    let idle: (() => void) | undefined;
    const requestIdleCallback = jest.fn((callback: () => void) => {
      idle = callback;
      return 1;
    });
    Object.assign(window, { requestIdleCallback });
    try {
      renderBadge();
      act(() => {
        jest.advanceTimersByTime(FIRST_READ_DELAY_MS - 1);
      });
      expect(mockGet).not.toHaveBeenCalled();
      act(() => {
        jest.advanceTimersByTime(1);
      });
      // The delay is over; the read still waits for the browser to be idle.
      expect(requestIdleCallback).toHaveBeenCalledTimes(1);
      expect(mockGet).not.toHaveBeenCalled();
      act(() => idle?.());
      expect(await screen.findByTestId('ms-pending-approvals')).toHaveTextContent('1');
      expect(mockGet).toHaveBeenCalledTimes(1);
    } finally {
      Reflect.deleteProperty(window, 'requestIdleCallback');
    }
  });

  it('keeps a badge that mounts later (the account menu) on the same schedule', async () => {
    mockRole = 'ADMIN';
    mockGet.mockResolvedValue({ actions: [], status: { pending: 1 } });
    const { client } = renderBadge();
    act(() => {
      jest.advanceTimersByTime(FIRST_READ_DELAY_MS / 2);
    });
    renderBadge(client);
    act(() => {
      jest.advanceTimersByTime(FIRST_READ_DELAY_MS / 2 - 1);
    });
    expect(mockGet).not.toHaveBeenCalled();
    act(() => {
      jest.advanceTimersByTime(1);
    });
    await waitFor(() => expect(mockGet).toHaveBeenCalledTimes(1));
  });

  it("doesn't retry a gateway that is down, and asks again at the next minute", async () => {
    mockRole = 'ADMIN';
    mockGet.mockRejectedValue({ response: { status: 503 } });
    renderBadge();
    pageLoaded();
    await waitFor(() => expect(mockGet).toHaveBeenCalledTimes(1));
    await act(async () => {
      jest.advanceTimersByTime(30_000);
    });
    expect(mockGet).toHaveBeenCalledTimes(1);
    await act(async () => {
      jest.advanceTimersByTime(30_000);
    });
    await waitFor(() => expect(mockGet).toHaveBeenCalledTimes(2));
    expect(screen.queryByTestId('ms-pending-approvals')).toBeNull();
  });
});
