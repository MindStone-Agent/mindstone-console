/**
 * How many approvals are waiting, for a badge on the sidebar's MindStone icon
 * and the account menu's MindStone item (punch list #15). Admins only, read
 * through the admin proxy: once a minute while the tab is visible, again when
 * the window gets focus, and straight from the Approvals page whenever it
 * reads its own list, so a decision there updates the badge at once.
 */
import { useEffect } from 'react';
import { Brain } from 'lucide-react';
import { request, SystemRoles } from 'librechat-data-provider';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useAuthContext } from '~/hooks/AuthContext';
import { useLocalize } from '~/hooks';
import { cn } from '~/utils';

export const PENDING_APPROVALS_KEY = ['mindstone', 'approvals', 'pending'] as const;
const APPROVALS_COUNTED = 'mindstone:approvals-counted';
const POLL_MS = 60_000;

/** The Approvals page says what it just read, so the badge needn't ask again. */
export function reportPendingApprovals(pending: number) {
  window.dispatchEvent(new CustomEvent<number>(APPROVALS_COUNTED, { detail: pending }));
}

export function usePendingApprovalsCount(): number {
  const { user } = useAuthContext();
  const isAdmin = user?.role === SystemRoles.ADMIN;
  const queryClient = useQueryClient();
  const { data } = useQuery(
    PENDING_APPROVALS_KEY,
    async () => {
      const result = await request.get<{ status?: { pending?: number } }>(
        '/api/mindstone/admin/approvals',
      );
      return result?.status?.pending ?? 0;
    },
    {
      enabled: isAdmin,
      staleTime: POLL_MS / 2,
      refetchInterval: POLL_MS,
      refetchOnWindowFocus: true,
      retry: false,
    },
  );

  useEffect(() => {
    if (!isAdmin) {
      return;
    }
    const counted = (event: Event) => {
      const pending = (event as CustomEvent<number>).detail;
      if (typeof pending === 'number') {
        queryClient.setQueryData(PENDING_APPROVALS_KEY, pending);
      }
    };
    window.addEventListener(APPROVALS_COUNTED, counted);
    return () => window.removeEventListener(APPROVALS_COUNTED, counted);
  }, [isAdmin, queryClient]);

  return isAdmin ? (data ?? 0) : 0;
}

/** The count, as a small pill; nothing when none are waiting. */
export function PendingApprovalsBadge({
  className,
  labelled = true,
}: {
  className?: string;
  /** Off where the pill sits inside a control that is already named. */
  labelled?: boolean;
}) {
  const localize = useLocalize();
  const pending = usePendingApprovalsCount();
  if (pending <= 0) {
    return null;
  }
  const label = localize('com_mindstone_appr_badge', { 0: String(pending) });
  return (
    <span
      className={cn(
        'inline-flex h-4 min-w-4 items-center justify-center rounded-full bg-surface-submit px-1 text-[10px] font-semibold leading-none text-text-on-status',
        className,
      )}
      data-testid="ms-pending-approvals"
      title={label}
      aria-label={labelled ? label : undefined}
      aria-hidden={labelled ? undefined : true}
    >
      {pending > 99 ? '99+' : pending}
    </span>
  );
}

/** The sidebar's MindStone icon, with the waiting count on its corner. */
export function MindStoneRailIcon({ className }: { className?: string }) {
  return (
    <span className="relative inline-flex">
      <Brain className={className} aria-hidden="true" />
      <PendingApprovalsBadge labelled={false} className="absolute -right-2 -top-1.5" />
    </span>
  );
}
