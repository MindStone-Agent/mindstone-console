/**
 * The wait for the gateway to come back as a new process (bootWait.ts, console #387): done only on a status whose
 * bootId is new; a status from the old process and every error keep it polling; the deadline and a cancel end it.
 * A fake clock and sleep, so no row waits on a timer.
 */
import { waitForNewBoot } from '../bootWait';

const OLD = 'old-boot';
const NEW = 'new-boot';

/** A clock that moves only when the wait sleeps; `reads` answers in turn (the last one repeats). */
function harness(reads: Array<() => unknown>) {
  let clock = 0;
  let calls = 0;
  return {
    calls: () => calls,
    options: {
      oldBootId: OLD,
      now: () => clock,
      sleep: async (ms: number) => {
        clock += ms;
      },
      pollMs: 2000,
      deadlineMs: 10_000,
      // A guard: a wait that would never end stops here, as cancelled, which every row refuses.
      cancelled: () => calls >= 200,
      read: async () => {
        const answer = reads[Math.min(calls, reads.length - 1)];
        calls += 1;
        return answer();
      },
    },
  };
}

const refusal = (status: number, code?: string) => () => {
  throw { response: { status, data: { ok: false, code, error: 'refused' } } };
};

it('UA-W1 a status from the old process never ends the wait', async () => {
  const run = harness([() => ({ ok: true, bootId: OLD })]);
  const result = await waitForNewBoot(run.options);
  expect(result).toEqual({ outcome: 'timeout' });
  expect(run.calls()).toBe(5);
  // Nor does a status without a bootId, or an empty one.
  for (const status of [{ ok: true }, { ok: true, bootId: '' }, { ok: true, bootId: 7 }, null]) {
    const other = harness([() => status]);
    expect(await waitForNewBoot(other.options)).toEqual({ outcome: 'timeout' });
  }
});

it('UA-W2 a new bootId ends it with that status', async () => {
  const status = { ok: true, bootId: NEW, multiUser: { enabled: true } };
  const run = harness([
    () => ({ ok: true, bootId: OLD }),
    () => ({ ok: true, bootId: OLD }),
    () => status,
  ]);
  const result = await waitForNewBoot(run.options);
  expect(result).toEqual({ outcome: 'new', status, bootId: NEW });
  expect(run.calls()).toBe(3);
});

it('UA-W3 errors keep it polling: no answer, a signature from before the start, a timeout', async () => {
  const status = { ok: true, bootId: NEW };
  const run = harness([
    refusal(502),
    refusal(502, 'identity_signature_before_restart'),
    refusal(504, 'gateway_timeout'),
    () => {
      throw new Error('Network Error');
    },
    () => status,
  ]);
  const result = await waitForNewBoot({ ...run.options, deadlineMs: 30_000 });
  expect(result).toEqual({ outcome: 'new', status, bootId: NEW });
  expect(run.calls()).toBe(5);
});

it('UA-W4 the deadline ends it as timeout; a cancel ends it as cancelled', async () => {
  // A guard so a wait with no deadline still ends (as cancelled, which the row refuses).
  let guard = false;
  const run = harness([
    () => {
      throw new Error('Network Error');
    },
  ]);
  const result = await waitForNewBoot({
    ...run.options,
    cancelled: () => guard,
    read: async () => {
      if (run.calls() >= 50) guard = true;
      return run.options.read();
    },
  });
  expect(result).toEqual({ outcome: 'timeout' });
  expect(run.calls()).toBe(5);

  let stop = false;
  const cancelled = harness([
    () => {
      stop = true;
      return { ok: true, bootId: OLD };
    },
  ]);
  const ended = await waitForNewBoot({ ...cancelled.options, cancelled: () => stop });
  expect(ended).toEqual({ outcome: 'cancelled' });
  expect(cancelled.calls()).toBe(1);
});
