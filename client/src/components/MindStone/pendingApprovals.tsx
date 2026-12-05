/**
 * How many approvals are waiting, for a badge on the sidebar's MindStone icon
 * and the account menu's MindStone item (punch list #15). Admins only, read
 * through the admin proxy: once a minute while the tab is visible, again when
 * the window gets focus, and straight from the Approvals page whenever it
 * reads its own list, so a decision there updates the badge at once.
 *
 * The first read waits until the page has loaded (FIRST_READ_DELAY_MS after
 * the badge first mounts, then the browser's next idle moment), so it never
 * competes with the chat's own requests for the server or the main thread.
 */
import { useEffect, useSyncExternalStore } from 'react';
import { Brain } from 'lucide-react';
import { request, SystemRoles } from 'librechat-data-provider';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useAuthContext } from '~/hooks/AuthContext';
import { useLocalize } from '~/hooks';
import { cn } from '~/utils';

export const PENDING_APPROVALS_KEY = ['mindstone', 'approvals', 'pending'] as const;
const APPROVALS_COUNTED = 'mindstone:approvals-counted';
const POLL_MS = 60_000;
/** How long after the badge first mounts its first read waits. */
export const FIRST_READ_DELAY_MS = 5_000;
/** The longest the first read then waits for an idle moment. */
const IDLE_TIMEOUT_MS = 2_000;

/** One schedule for every badge on the page, so a badge that mounts later never reads early. */
let firstReadOpen = false;
let firstReadScheduled = false;
const firstReadListeners = new Set<() => void>();

function openFirstRead() {
  firstReadOpen = true;
  firstReadListeners.forEach((listener) => listener());
}

function scheduleFirstRead() {
  if (firstReadScheduled) {
    return;
  }
  firstReadScheduled = true;
  setTimeout(() => {
    if (typeof window.requestIdleCallback === 'function') {
      window.requestIdleCallback(openFirstRead, { timeout: IDLE_TIMEOUT_MS });
    } else {
      openFirstRead();
    }
  }, FIRST_READ_DELAY_MS);
}

function subscribeFirstRead(listener: () => void) {
  firstReadListeners.add(listener);
  scheduleFirstRead();
  return () => {
    firstReadListeners.delete(listener);
  };
}

const firstReadSnapshot = () => firstReadOpen;

/** Starts the first-read schedule over; for tests, which each load a fresh page. */
export function resetFirstReadSchedule() {
  firstReadOpen = false;
  firstReadScheduled = false;
}

/** The Approvals page says what it just read, so the badge needn't ask again. */
export function reportPendingApprovals(pending: number) {
  window.dispatchEvent(new CustomEvent<number>(APPROVALS_COUNTED, { detail: pending }));
}

export function usePendingApprovalsCount(): number {
  const { user } = useAuthContext();
  const isAdmin = user?.role === SystemRoles.ADMIN;
  const queryClient = useQueryClient();
  const firstReadReady = useSyncExternalStore(subscribeFirstRead, firstReadSnapshot);
  const { data } = useQuery(
    PENDING_APPROVALS_KEY,
    async () => {
      const result = await request.get<{ status?: { pending?: number } }>(
        '/api/mindstone/admin/approvals',
      );
      return result?.status?.pending ?? 0;
    },
    {
      enabled: isAdmin && firstReadReady,
      staleTime: POLL_MS / 2,
      refetchInterval: POLL_MS,
      refetchOnWindowFocus: true,
      /** A gateway that is down (5xx) or unreachable is asked again at the next minute, not at once. */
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
