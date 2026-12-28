/**
 * The pace of the usage report's day pages (MindStone-Agent #218): a Week or Month read asks for 500 days
 * a page, and the pages of every read on the page share one log, so no more than 5 start in any second.
 * Fake timers, so the second is exact.
 */
import { fetchAllDays } from '../usageReport';

const calls: { at: number; who: string }[] = [];
const START = 1_000_000;
let mockDelay = 0;
jest.mock('librechat-data-provider', () => ({
  ...jest.requireActual('librechat-data-provider'),
  request: {
    get: jest.fn(async (url: string) => {
      const u = new URL(url, 'http://x');
      calls.push({ at: Date.now(), who: u.searchParams.get('purpose') ?? '?' });
      if (mockDelay) await new Promise((resolve) => setTimeout(resolve, mockDelay));
      const page = Number((u.searchParams.get('cursor') ?? 'p0').slice(1));
      return {
        ok: true,
        scope: 'all',
        currency: 'USD',
        totals: {},
        groupBy: 'day',
        groups: [{ key: `d${page}` }],
        next: page + 1 < 11 ? `p${page + 1}` : null,
      };
    }),
  },
}));

const mostInASecond = (times: number[]) => {
  let best = 0;
  for (const a of times) best = Math.max(best, times.filter((b) => b >= a && b - a < 1000).length);
  return best;
};

beforeEach(() => {
  calls.length = 0;
  mockDelay = 0;
  jest.useFakeTimers({ now: START, doNotFake: ['nextTick', 'queueMicrotask'] });
});
afterEach(() => {
  jest.useRealTimers();
});

it('the sixth page starts exactly 1000 ms after the first, never earlier', async () => {
  const done = fetchAllDays({ purpose: 'a' } as never, () => false, []);
  await jest.advanceTimersByTimeAsync(5000);
  const read = await done;
  const at = calls.map((c) => c.at - START);
  expect(read?.groups).toHaveLength(11);
  expect(at.slice(0, 5)).toEqual([0, 0, 0, 0, 0]);
  expect(at[5]).toBe(1000);
  expect(mostInASecond(calls.map((c) => c.at))).toBe(5);
});

it('two reads on one log keep to 5 in any second, and both finish', async () => {
  const log: number[] = [];
  const a = fetchAllDays({ purpose: 'a' } as never, () => false, log);
  const b = fetchAllDays({ purpose: 'b' } as never, () => false, log);
  await jest.advanceTimersByTimeAsync(10_000);
  const [ra, rb] = await Promise.all([a, b]);
  expect(ra?.groups).toHaveLength(11);
  expect(rb?.groups).toHaveLength(11);
  expect(mostInASecond(calls.map((c) => c.at))).toBeLessThanOrEqual(5);
});

it('a read superseded while it waits for its first page asks for nothing and takes no slot', async () => {
  const log: number[] = [];
  const a = fetchAllDays({ purpose: 'a' } as never, () => false, log);
  await jest.advanceTimersByTimeAsync(10);
  let gone = false;
  const b = fetchAllDays({ purpose: 'b' } as never, () => gone, log);
  await jest.advanceTimersByTimeAsync(10);
  gone = true;
  await jest.advanceTimersByTimeAsync(10_000);
  const [, rb] = await Promise.all([a, b]);
  expect(rb).toBeNull();
  expect(calls.filter((c) => c.who === 'b')).toHaveLength(0);
  // a's own 11 pages are all there is: none was spent on b.
  expect(calls).toHaveLength(11);
  // The tenth page is the fifth of the second second: b's wait left every slot to a.
  expect(calls[9].at - START).toBe(1000);
  expect(calls[10].at - START).toBe(2000);
  // Every start in the log is a request that was made: none was kept for b.
  const last = calls[calls.length - 1].at;
  expect(log.filter((at) => at > last - 1000)).toHaveLength(
    calls.filter((c) => c.at > last - 1000).length,
  );
});

it('a page that tries at 995 ms, not woken by a wait, still waits for 1000 ms', async () => {
  mockDelay = 199;
  const done = fetchAllDays({ purpose: 'a' } as never, () => false, []);
  await jest.advanceTimersByTimeAsync(5000);
  await done;
  const at = calls.map((c) => c.at - START);
  expect(at.slice(0, 5)).toEqual([0, 199, 398, 597, 796]);
  expect(at[5]).toBe(1000);
});
