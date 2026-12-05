import { act, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { PendingApprovalsBadge, reportPendingApprovals } from '../pendingApprovals';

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

function renderBadge() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <PendingApprovalsBadge />
    </QueryClientProvider>,
  );
}

describe('the waiting-approvals badge (punch list #15)', () => {
  afterEach(() => jest.clearAllMocks());

  it('shows how many approvals are waiting, for an admin', async () => {
    mockRole = 'ADMIN';
    mockGet.mockResolvedValue({ actions: [], status: { pending: 4, approved: 0, rejected: 0 } });
    renderBadge();
    const badge = await screen.findByTestId('ms-pending-approvals');
    expect(badge).toHaveTextContent('4');
    expect(badge).toHaveAttribute('aria-label', 'com_mindstone_appr_badge:4');
    expect(mockGet).toHaveBeenCalledWith('/api/mindstone/admin/approvals');
  });

  it('shows nothing when none are waiting', async () => {
    mockRole = 'ADMIN';
    mockGet.mockResolvedValue({ actions: [], status: { pending: 0 } });
    renderBadge();
    await waitFor(() => expect(mockGet).toHaveBeenCalled());
    expect(screen.queryByTestId('ms-pending-approvals')).toBeNull();
  });

  it('never asks for a regular user', async () => {
    mockRole = 'USER';
    renderBadge();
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
    expect(await screen.findByTestId('ms-pending-approvals')).toHaveTextContent('2');
    act(() => reportPendingApprovals(1));
    await waitFor(() => expect(screen.getByTestId('ms-pending-approvals')).toHaveTextContent('1'));
    act(() => reportPendingApprovals(0));
    await waitFor(() => expect(screen.queryByTestId('ms-pending-approvals')).toBeNull());
    expect(mockGet).toHaveBeenCalledTimes(1);
  });
});
