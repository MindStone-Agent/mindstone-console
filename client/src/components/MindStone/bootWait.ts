/**
 * Waiting for the gateway to come back after a restart, as a new process (MindStone-Agent #555). Every gateway
 * process makes its own `bootId` at start, and the admin status, the restart answer, the doctor and the Users'
 * agents answers all carry it. Right after a restart is accepted the old process can still answer for a moment, then
 * nothing answers, then the new process refuses signatures dated before its start for about two seconds. So the wait
 * is over only on a status whose `bootId` is a non-empty string other than the old one: a status from the old
 * process, an error and no answer all keep it polling.
 *
 * Pure: the caller passes how to read the status, how to sleep and the clock, so its rows need no timers.
 */
export type BootWaitResult<T> =
  | { outcome: 'new'; status: T; bootId: string }
  | { outcome: 'timeout' }
  | { outcome: 'cancelled' };

export type BootWaitOptions<T> = {
  /** The bootId of the process that was asked to restart. */
  oldBootId: string | undefined;
  /** Reads the gateway's status once; may throw. */
  read: () => Promise<T>;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
  pollMs?: number;
  deadlineMs?: number;
  /** True once nobody is waiting any more (the card went away). */
  cancelled?: () => boolean;
};

const defaultSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** The bootId a status from a new process carries, or undefined. */
export function newBootId(status: unknown, oldBootId: string | undefined): string | undefined {
  const bootId =
    status !== null && typeof status === 'object'
      ? (status as { bootId?: unknown }).bootId
      : undefined;
  return typeof bootId === 'string' && bootId !== '' && bootId !== oldBootId ? bootId : undefined;
}

export async function waitForNewBoot<T>({
  oldBootId,
  read,
  sleep = defaultSleep,
  now = Date.now,
  pollMs = 2000,
  deadlineMs = 60_000,
  cancelled = () => false,
}: BootWaitOptions<T>): Promise<BootWaitResult<T>> {
  const deadline = now() + deadlineMs;
  for (;;) {
    if (cancelled()) return { outcome: 'cancelled' };
    if (now() >= deadline) return { outcome: 'timeout' };
    await sleep(pollMs);
    if (cancelled()) return { outcome: 'cancelled' };
    try {
      const status = await read();
      const bootId = newBootId(status, oldBootId);
      if (bootId !== undefined) return { outcome: 'new', status, bootId };
    } catch {
      // Not answering, or refusing signatures from before its start: still restarting.
    }
  }
}
