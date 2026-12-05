/**
 * White-box integration test for `useTitleGeneration`'s effect logic.
 *
 * Complements the helper unit tests in `queries.test.ts` by driving the REAL
 * hook (real React state/effects) with a controllable react-query surface, so
 * the stateful decisions — immediate-vs-final eligibility, success application,
 * defer-while-active, and the post-completion `resetQueries` remount — are
 * deterministically locked down without timer/async flakiness.
 *
 * `~/utils` re-exports from `@librechat/client` (framer-motion peer, absent in
 * jsdom); mocked to the two symbols the hook uses. react-query is mocked so we
 * control `activeJobIds`, the per-conversation query results, and spy the
 * QueryClient — the hook's own React effects still run for real.
 */
let mockActiveJobIds: string[] = [];
let mockTiming: 'immediate' | 'final' = 'immediate';
let mockQueriesResults: Array<{
  isSuccess?: boolean;
  isError?: boolean;
  data?: { title: string };
  error?: unknown;
}> = [];
let mockCapturedQueries: Array<{ queryKey: unknown[] }> = [];

const mockSetQueryData = jest.fn();
const mockRemoveQueries = jest.fn();
const mockResetQueries = jest.fn();
const mockUpdateConvoInAllQueries = jest.fn();

jest.mock('@tanstack/react-query', () => ({
  useQuery: jest.fn(() => ({ data: { activeJobIds: mockActiveJobIds } })),
  useQueries: jest.fn(({ queries }: { queries: Array<{ queryKey: unknown[] }> }) => {
    mockCapturedQueries = queries;
    return mockQueriesResults;
  }),
  useQueryClient: jest.fn(() => ({
    setQueryData: mockSetQueryData,
    removeQueries: mockRemoveQueries,
    resetQueries: mockResetQueries,
  })),
}));

jest.mock('../../Endpoints', () => ({
  useGetStartupConfig: () => ({ data: { titleGenerationTiming: mockTiming } }),
}));

jest.mock('~/utils', () => ({
  isNotFoundError: (error: unknown): boolean => {
    if (error != null && typeof error === 'object') {
      return (error as { response?: { status?: number } }).response?.status === 404;
    }
    return false;
  },
  updateConvoInAllQueries: (...args: unknown[]) => mockUpdateConvoInAllQueries(...args),
}));

jest.mock('librechat-data-provider', () => ({
  apiBaseUrl: () => '',
  QueryKeys: { conversation: 'conversation', activeJobs: 'activeJobs' },
  request: { get: jest.fn() },
  dataService: { genTitle: jest.fn(), getActiveJobs: jest.fn() },
}));

import { renderHook, act } from '@testing-library/react';
import {
  useTitleGeneration,
  genTitleQueryKey,
  queueTitleGeneration,
  requeueTitleGeneration,
  markTitleGenerationProcessed,
} from '../queries';
import type { QueryClient } from '@tanstack/react-query';

const notFound = { response: { status: 404 } };

/** queryKeys passed to the latest `useQueries` call (i.e. the ready-to-fetch set). */
const eligibleKeys = () => mockCapturedQueries.map((q) => JSON.stringify(q.queryKey));
const isEligible = (id: string) => eligibleKeys().includes(JSON.stringify(genTitleQueryKey(id)));

beforeEach(() => {
  mockActiveJobIds = [];
  mockTiming = 'immediate';
  mockQueriesResults = [];
  mockCapturedQueries = [];
  jest.clearAllMocks();
});

describe('useTitleGeneration — eligibility', () => {
  it('immediate mode: fetches a queued conversation while its stream is still active', () => {
    mockTiming = 'immediate';
    mockActiveJobIds = ['conv-imm'];

    renderHook(() => useTitleGeneration(true));
    act(() => queueTitleGeneration('conv-imm'));

    expect(isEligible('conv-imm')).toBe(true);
  });

  it('final mode: gates a queued conversation until its stream completes', () => {
    mockTiming = 'final';
    mockActiveJobIds = ['conv-fin'];

    const { rerender } = renderHook(() => useTitleGeneration(true));
    act(() => queueTitleGeneration('conv-fin'));
    expect(isEligible('conv-fin')).toBe(false);

    // Stream completes — the conversation leaves the active set.
    mockActiveJobIds = [];
    rerender();
    expect(isEligible('conv-fin')).toBe(true);
  });

  it('stops polling when a title is completed by an SSE event', () => {
    mockTiming = 'immediate';
    mockActiveJobIds = ['conv-sse-title'];

    const { rerender } = renderHook(() => useTitleGeneration(true));
    act(() => queueTitleGeneration('conv-sse-title'));
    expect(isEligible('conv-sse-title')).toBe(true);

    act(() => markTitleGenerationProcessed('conv-sse-title'));
    rerender();

    expect(isEligible('conv-sse-title')).toBe(false);
  });
});

describe('useTitleGeneration — result handling', () => {
  it('applies the fetched title to the conversation caches on success', () => {
    mockTiming = 'immediate';
    mockActiveJobIds = ['conv-ok'];

    const { rerender } = renderHook(() => useTitleGeneration(true));
    act(() => queueTitleGeneration('conv-ok'));

    mockQueriesResults = [{ isSuccess: true, isError: false, data: { title: 'Quantum Chat' } }];
    rerender();

    expect(mockSetQueryData).toHaveBeenCalledWith(
      ['conversation', 'conv-ok'],
      expect.any(Function),
    );
    expect(mockUpdateConvoInAllQueries).toHaveBeenCalled();

    const call = mockSetQueryData.mock.calls.find(
      ([key]) => JSON.stringify(key) === JSON.stringify(['conversation', 'conv-ok']),
    );
    const updater = call?.[1] as (c?: { title?: string }) => { title?: string };
    expect(updater({ title: 'New Chat' })).toEqual(
      expect.objectContaining({ title: 'Quantum Chat' }),
    );
  });

  it('a 404 while the stream is active defers (removeQueries), not giving up', () => {
    mockTiming = 'immediate';
    mockActiveJobIds = ['conv-active404'];

    const { rerender } = renderHook(() => useTitleGeneration(true));
    act(() => queueTitleGeneration('conv-active404'));

    mockQueriesResults = [{ isError: true, isSuccess: false, error: notFound }];
    rerender();

    expect(mockRemoveQueries).toHaveBeenCalledWith(genTitleQueryKey('conv-active404'));
    expect(mockResetQueries).not.toHaveBeenCalled();
  });

  it('a 404 after the stream completes forces a fresh fetch via resetQueries', () => {
    mockTiming = 'immediate';
    mockActiveJobIds = []; // stream already complete

    const { rerender } = renderHook(() => useTitleGeneration(true));
    act(() => queueTitleGeneration('conv-done404'));

    mockQueriesResults = [{ isError: true, isSuccess: false, error: notFound }];
    rerender();

    expect(mockResetQueries).toHaveBeenCalledWith(genTitleQueryKey('conv-done404'));
  });
});

/** Issue #94: a later turn that claims an owed title saves it after its stream
 *  closed; its FINAL carries `titlePending` and the client polls again. */
describe('useTitleGeneration — a title owed to a later turn', () => {
  const queryClient = {
    removeQueries: mockRemoveQueries,
  } as unknown as QueryClient;

  /** The queue is module-level, so earlier tests' conversations may still be
   *  ready; give `id` its result at its own index and leave the rest pending. */
  const resultFor = (id: string, result: (typeof mockQueriesResults)[number]) =>
    mockCapturedQueries.map((q) =>
      JSON.stringify(q.queryKey) === JSON.stringify(genTitleQueryKey(id)) ? result : {},
    );

  /** The common demo flow: the first-turn poll is still live when the quick
   *  second turn's claim caches the owed title, so it needs no help. */
  it('the first-turn poll, deferred during a quick second turn, picks the owed title up after it', () => {
    mockActiveJobIds = ['conv-quick'];
    const { rerender } = renderHook(() => useTitleGeneration(true));
    act(() => queueTitleGeneration('conv-quick')); // queued at the first send
    expect(isEligible('conv-quick')).toBe(true);

    // The first turn's title was cancelled; the poll 404s out while the second
    // turn (same conversation id) is still running: deferred, not dropped.
    mockQueriesResults = resultFor('conv-quick', {
      isError: true,
      isSuccess: false,
      error: notFound,
    });
    rerender();
    expect(mockRemoveQueries).toHaveBeenCalledWith(genTitleQueryKey('conv-quick'));
    mockQueriesResults = [];
    rerender();
    expect(isEligible('conv-quick')).toBe(false);

    // The FINAL carries titlePending; a live (deferred) poll is left alone.
    mockRemoveQueries.mockClear();
    act(() => requeueTitleGeneration(queryClient, 'conv-quick'));
    expect(mockRemoveQueries).not.toHaveBeenCalled();
    rerender();
    expect(isEligible('conv-quick')).toBe(false);

    // The second turn completes: the deferred poll runs again and finds the
    // title the claim cached.
    mockActiveJobIds = [];
    rerender();
    expect(isEligible('conv-quick')).toBe(true);
    mockQueriesResults = resultFor('conv-quick', {
      isSuccess: true,
      isError: false,
      data: { title: 'Owed Title' },
    });
    rerender();
    expect(mockUpdateConvoInAllQueries).toHaveBeenCalledWith(
      expect.anything(),
      'conv-quick',
      expect.any(Function),
    );
    expect(isEligible('conv-quick')).toBe(false);
  });

  it('a first-turn poll that finished is not re-armed by queueTitleGeneration', () => {
    const { rerender } = renderHook(() => useTitleGeneration(true));
    act(() => queueTitleGeneration('conv-done'));
    act(() => markTitleGenerationProcessed('conv-done'));
    rerender();
    expect(isEligible('conv-done')).toBe(false);

    act(() => queueTitleGeneration('conv-done'));
    rerender();
    expect(isEligible('conv-done')).toBe(false);
  });

  it('re-arms the poll for a conversation whose first-turn poll finished, and applies the title', () => {
    const { rerender } = renderHook(() => useTitleGeneration(true));
    act(() => queueTitleGeneration('conv-owed'));
    act(() => markTitleGenerationProcessed('conv-owed'));
    rerender();
    expect(isEligible('conv-owed')).toBe(false);

    act(() => requeueTitleGeneration(queryClient, 'conv-owed'));
    // The finished poll's cached result is dropped so a fresh fetch runs.
    expect(mockRemoveQueries).toHaveBeenCalledWith(genTitleQueryKey('conv-owed'));
    expect(isEligible('conv-owed')).toBe(true);

    mockQueriesResults = resultFor('conv-owed', {
      isSuccess: true,
      isError: false,
      data: { title: 'Owed Title' },
    });
    rerender();

    const call = mockSetQueryData.mock.calls.find(
      ([key]) => JSON.stringify(key) === JSON.stringify(['conversation', 'conv-owed']),
    );
    const updater = call?.[1] as (c?: { title?: string }) => { title?: string };
    expect(updater({ title: 'New Chat' })).toEqual(
      expect.objectContaining({ title: 'Owed Title' }),
    );
    expect(mockUpdateConvoInAllQueries).toHaveBeenCalledWith(
      expect.anything(),
      'conv-owed',
      expect.any(Function),
    );
  });

  it('polls a conversation this page never polled, without touching the query cache', () => {
    renderHook(() => useTitleGeneration(true));
    act(() => requeueTitleGeneration(queryClient, 'conv-loaded'));

    expect(isEligible('conv-loaded')).toBe(true);
    expect(mockRemoveQueries).not.toHaveBeenCalled();
    act(() => markTitleGenerationProcessed('conv-loaded'));
  });

  it('stops after its retry budget when no title comes (renamed meanwhile, model failed)', () => {
    const { rerender } = renderHook(() => useTitleGeneration(true));
    act(() => requeueTitleGeneration(queryClient, 'conv-none'));

    // First exhausted cycle after the stream closed: one fresh cycle.
    mockQueriesResults = resultFor('conv-none', {
      isError: true,
      isSuccess: false,
      error: notFound,
    });
    rerender();
    expect(mockResetQueries).toHaveBeenCalledWith(genTitleQueryKey('conv-none'));
    expect(isEligible('conv-none')).toBe(true);

    // The fresh cycle also 404s: polling stops and no title is written.
    mockQueriesResults = resultFor('conv-none', {
      isError: true,
      isSuccess: false,
      error: { ...notFound },
    });
    rerender();
    expect(isEligible('conv-none')).toBe(false);
    expect(mockSetQueryData).not.toHaveBeenCalled();
    expect(mockUpdateConvoInAllQueries).not.toHaveBeenCalled();
  });
});
