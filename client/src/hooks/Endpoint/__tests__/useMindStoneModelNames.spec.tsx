/**
 * MindStone agent names and descriptions for the model menu: both come from
 * one request to /api/mindstone-model-names, and the names hook returns what
 * it always did.
 */
import React from 'react';
import { act, renderHook, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider, focusManager, useQuery } from '@tanstack/react-query';
import useMindStoneModelNames, {
  refreshModelsWhenAgentsChange,
  useMindStoneModelDescriptions,
} from '../useMindStoneModelNames';

const mockGet = jest.fn();
jest.mock('librechat-data-provider', () => ({
  QueryKeys: { models: 'models' },
  request: { get: (...args: unknown[]) => mockGet(...args) },
}));

function newClient() {
  return new QueryClient({
    defaultOptions: { queries: { retry: false } },
    // A failed request is part of what is tested: it is not printed.
    logger: { log: () => undefined, warn: () => undefined, error: () => undefined },
  });
}

function wrapper(client: QueryClient = newClient()) {
  return ({ children }: { children: React.ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
}

const NAMES = { 'mindstone/default': 'Juniper', 'mindstone/analyst': 'Threat Analyst' };
const DESCRIPTIONS = { 'mindstone/default': 'Answers questions about the plant.' };

beforeEach(() => {
  mockGet.mockReset();
  mockGet.mockResolvedValue({ names: NAMES, descriptions: DESCRIPTIONS });
});

describe('useMindStoneModelNames and useMindStoneModelDescriptions', () => {
  it('gives the names and the descriptions from one request', async () => {
    const { result } = renderHook(
      () => ({
        names: useMindStoneModelNames(true),
        descriptions: useMindStoneModelDescriptions(true),
      }),
      { wrapper: wrapper() },
    );
    expect(result.current).toEqual({ names: undefined, descriptions: undefined });
    await waitFor(() => expect(result.current.names).toEqual(NAMES));
    expect(result.current.descriptions).toEqual(DESCRIPTIONS);
    expect(mockGet).toHaveBeenCalledTimes(1);
    expect(mockGet).toHaveBeenCalledWith('/api/mindstone-model-names');
  });

  it('gives no descriptions, and still the names, from a server that sends none', async () => {
    mockGet.mockResolvedValue({ names: NAMES });
    const { result } = renderHook(
      () => ({
        names: useMindStoneModelNames(true),
        descriptions: useMindStoneModelDescriptions(true),
      }),
      { wrapper: wrapper() },
    );
    await waitFor(() => expect(result.current.names).toEqual(NAMES));
    expect(result.current.descriptions).toBeUndefined();
  });

  it('asks for nothing when it is off, and gives nothing when the request fails', async () => {
    const off = renderHook(() => useMindStoneModelDescriptions(false), { wrapper: wrapper() });
    expect(off.result.current).toBeUndefined();
    expect(mockGet).not.toHaveBeenCalled();

    mockGet.mockRejectedValue(new Error('down'));
    const failed = renderHook(() => useMindStoneModelDescriptions(true), { wrapper: wrapper() });
    await waitFor(() => expect(mockGet).toHaveBeenCalledTimes(1));
    expect(failed.result.current).toBeUndefined();
  });

  describe('while a page stays open', () => {
    beforeEach(() => jest.useFakeTimers());
    afterEach(() => {
      focusManager.setFocused(undefined);
      jest.useRealTimers();
    });

    const tick = (ms: number) =>
      act(async () => {
        await jest.advanceTimersByTimeAsync(ms);
      });

    it('asks again within 20 seconds, with nothing but time passing, and shows what changed', async () => {
      const { result, unmount } = renderHook(
        () => ({
          names: useMindStoneModelNames(true),
          descriptions: useMindStoneModelDescriptions(true),
        }),
        { wrapper: wrapper() },
      );
      await tick(0);
      expect(mockGet).toHaveBeenCalledTimes(1);
      expect(result.current.names).toEqual(NAMES);

      const renamed = { ...NAMES, 'mindstone/default': 'Sage' };
      const described = { 'mindstone/default': 'Now answers questions about pumps.' };
      mockGet.mockResolvedValue({ names: renamed, descriptions: described });
      await tick(20_000);
      expect(mockGet.mock.calls.length).toBeGreaterThanOrEqual(2);
      expect(result.current).toEqual({ names: renamed, descriptions: described });

      // One request per interval for the two hooks, and none once the page is left.
      expect(mockGet.mock.calls.length).toBeLessThanOrEqual(3);
      unmount();
      const asked = mockGet.mock.calls.length;
      await tick(60_000);
      expect(mockGet).toHaveBeenCalledTimes(asked);
    });

    it('does not ask while the tab is hidden, and asks again when it is back', async () => {
      renderHook(() => useMindStoneModelNames(true), { wrapper: wrapper() });
      await tick(0);
      expect(mockGet).toHaveBeenCalledTimes(1);
      act(() => focusManager.setFocused(false));
      await tick(60_000);
      expect(mockGet).toHaveBeenCalledTimes(1);
      act(() => focusManager.setFocused(true));
      await tick(10_000);
      expect(mockGet.mock.calls.length).toBeGreaterThanOrEqual(2);
    });

    it('does not ask at all when it is off', async () => {
      renderHook(() => useMindStoneModelNames(false), { wrapper: wrapper() });
      await tick(60_000);
      expect(mockGet).not.toHaveBeenCalled();
    });
  });

  describe('when the agents on the gateway change while a page stays open', () => {
    beforeEach(() => jest.useFakeTimers());
    afterEach(() => {
      focusManager.setFocused(undefined);
      jest.useRealTimers();
    });

    const tick = (ms: number) =>
      act(async () => {
        await jest.advanceTimersByTimeAsync(ms);
      });

    /** A page whose models were read with these for MindStone, and the times the models were marked stale. */
    function page(listed: string[] = ['mindstone/default', 'mindstone/analyst']) {
      const client = newClient();
      client.setQueryData(['models'], { MindStone: listed });
      const invalidate = jest.spyOn(client, 'invalidateQueries');
      const refreshes = () =>
        invalidate.mock.calls.filter(([key]) => JSON.stringify(key) === '["models"]').length;
      return { client, refreshes };
    }

    /** The page with the names in use, after their first read. */
    async function open(listed?: string[]) {
      const opened = page(listed);
      renderHook(() => useMindStoneModelNames(true), { wrapper: wrapper(opened.client) });
      await tick(0);
      expect(mockGet).toHaveBeenCalledTimes(1);
      return opened;
    }

    /** The names answer this from now on, and one more read of them happens. */
    async function poll(answer: { names?: Record<string, string> } | Error) {
      if (answer instanceof Error) mockGet.mockRejectedValue(answer);
      else mockGet.mockResolvedValue(answer);
      const asked = mockGet.mock.calls.length;
      await tick(10_000);
      expect(mockGet).toHaveBeenCalledTimes(asked + 1);
    }

    const WITH_THIRD = { ...NAMES, 'mindstone/third': 'Third' };

    it('leaves the models alone on the first answer, whatever the models list', async () => {
      // A regular user's models: one agent of the two, and an id that is no agent.
      const { client, refreshes } = page(['mindstone/default', 'mindstone/mock', 'qwen3']);
      // Three components use the names: the check still runs once for each read.
      renderHook(
        () => [
          useMindStoneModelNames(true),
          useMindStoneModelNames(true),
          useMindStoneModelDescriptions(true),
        ],
        { wrapper: wrapper(client) },
      );
      await tick(0);
      expect(mockGet).toHaveBeenCalledTimes(1);
      expect(refreshes()).toBe(0);
      expect(client.getQueryState(['models'])?.isInvalidated).toBe(false);
    });

    it('leaves the models alone while the names give the same agents, however long the lists differ', async () => {
      const { refreshes } = await open(['mindstone/default', 'mindstone/mock']);
      await tick(60_000);
      expect(mockGet.mock.calls.length).toBeGreaterThanOrEqual(6);
      expect(refreshes()).toBe(0);
    });

    it('reads the models again, once, when an agent is added', async () => {
      const { client, refreshes } = await open();
      await poll({ names: WITH_THIRD });
      expect(refreshes()).toBe(1);
      expect(client.getQueryState(['models'])?.isInvalidated).toBe(true);
      // The models still list the old agents: the same names ask for nothing more.
      await tick(60_000);
      expect(mockGet.mock.calls.length).toBeGreaterThanOrEqual(7);
      expect(refreshes()).toBe(1);
    });

    it('reads the models again, once, when an agent is removed', async () => {
      const { refreshes } = await open();
      await poll({ names: { 'mindstone/default': 'Juniper' } });
      expect(refreshes()).toBe(1);
      await poll({ names: { 'mindstone/default': 'Juniper' } });
      expect(refreshes()).toBe(1);
    });

    it('leaves the models alone when only a name or a description changed', async () => {
      const { refreshes } = await open();
      await poll({ names: { 'mindstone/analyst': 'Analyst', 'mindstone/default': 'Sage' } });
      mockGet.mockResolvedValue({
        names: NAMES,
        descriptions: { 'mindstone/analyst': 'Reads the alerts.' },
      });
      await tick(10_000);
      expect(mockGet).toHaveBeenCalledTimes(3);
      expect(refreshes()).toBe(0);
    });

    it('reads the models again, once, when the same agents come back after empty answers', async () => {
      const { refreshes } = await open();
      await poll({ names: {} });
      expect(refreshes()).toBe(0);
      await poll({});
      expect(refreshes()).toBe(0);
      // The gateway is back: the models may hold the default list from while it was not.
      await poll({ names: NAMES });
      expect(refreshes()).toBe(1);
      await poll({ names: NAMES });
      await tick(60_000);
      expect(refreshes()).toBe(1);
    });

    it('reads the models again, once, when other agents follow an empty answer', async () => {
      const { refreshes } = await open();
      await poll({ names: {} });
      expect(refreshes()).toBe(0);
      await poll({ names: WITH_THIRD });
      expect(refreshes()).toBe(1);
      await poll({ names: WITH_THIRD });
      expect(refreshes()).toBe(1);
    });

    it('leaves the models alone when the first answers are empty, and remembers the first with agents', async () => {
      mockGet.mockResolvedValue({ names: {} });
      const { refreshes } = await open();
      await poll({ names: NAMES });
      expect(refreshes()).toBe(0);
      await poll({ names: WITH_THIRD });
      expect(refreshes()).toBe(1);
    });

    it('leaves the models alone when the names could not be read', async () => {
      const { refreshes } = await open();
      await poll(new Error('down'));
      await poll(new Error('down'));
      expect(refreshes()).toBe(0);
      await poll({ names: NAMES });
      expect(refreshes()).toBe(0);
    });

    it('ignores names whose ids do not start with mindstone/', async () => {
      const { refreshes } = await open();
      await poll({ names: { ...NAMES, 'gpt-4o': 'GPT', 'other/mindstone/x': 'X' } });
      expect(refreshes()).toBe(0);
      // Names with no agent among them are an empty answer.
      await poll({ names: { 'gpt-4o': 'GPT' } });
      expect(refreshes()).toBe(0);
      await poll({ names: NAMES });
      expect(refreshes()).toBe(1);
    });

    it('keeps a separate memory for each query client', () => {
      const one = page();
      const two = page();
      refreshModelsWhenAgentsChange(one.client, NAMES);
      // The first answer for the second client, though the first has seen other agents.
      refreshModelsWhenAgentsChange(two.client, WITH_THIRD);
      expect(one.refreshes()).toBe(0);
      expect(two.refreshes()).toBe(0);
      refreshModelsWhenAgentsChange(one.client, WITH_THIRD);
      expect(one.refreshes()).toBe(1);
      expect(two.refreshes()).toBe(0);
      refreshModelsWhenAgentsChange(two.client, WITH_THIRD);
      expect(two.refreshes()).toBe(0);
      refreshModelsWhenAgentsChange(two.client, NAMES);
      expect(two.refreshes()).toBe(1);
      expect(one.refreshes()).toBe(1);
    });
  });

  describe('when the agents change and the model menu is using the models', () => {
    beforeEach(() => jest.useFakeTimers());
    afterEach(() => {
      focusManager.setFocused(undefined);
      jest.useRealTimers();
    });

    const tick = (ms: number) =>
      act(async () => {
        await jest.advanceTimersByTimeAsync(ms);
      });

    const LISTED = { MindStone: ['mindstone/default', 'mindstone/analyst'] };
    const LISTED_THIRD = { MindStone: [...LISTED.MindStone, 'mindstone/third'] };
    /** What the server lists while it can't read the gateway. */
    const LISTED_DEFAULT = { MindStone: ['mindstone/default'] };
    const WITH_THIRD = { ...NAMES, 'mindstone/third': 'Third' };

    /**
     * A page that read its models once and keeps using them, as the model menu does, beside
     * the names, after the first read of the names. `readModels` is every later read.
     */
    async function open() {
      const readModels = jest.fn();
      const { result } = renderHook(
        () => {
          // The list is read while rendering, as a component that shows it reads it.
          const { data } = useQuery(['models'], readModels, {
            initialData: LISTED,
            staleTime: Infinity,
            refetchOnMount: false,
            refetchOnWindowFocus: false,
            refetchOnReconnect: false,
          });
          useMindStoneModelNames(true);
          return data;
        },
        { wrapper: wrapper() },
      );
      await tick(0);
      expect(mockGet).toHaveBeenCalledTimes(1);
      expect(readModels).not.toHaveBeenCalled();
      return { readModels, listed: () => result.current };
    }

    /** The names answer this from now on, and one more read of them happens. */
    async function poll(names: Record<string, string>) {
      mockGet.mockResolvedValue({ names });
      const asked = mockGet.mock.calls.length;
      await tick(10_000);
      expect(mockGet).toHaveBeenCalledTimes(asked + 1);
      // What a read of the models gave reaches the component a moment later.
      await tick(1);
    }

    it('reads the models once when an agent is added, and the menu gets the new list', async () => {
      const { readModels, listed } = await open();
      readModels.mockResolvedValue(LISTED_THIRD);
      await poll(WITH_THIRD);
      expect(readModels).toHaveBeenCalledTimes(1);
      expect(listed()).toEqual(LISTED_THIRD);
      await tick(60_000);
      expect(mockGet.mock.calls.length).toBeGreaterThanOrEqual(7);
      expect(readModels).toHaveBeenCalledTimes(1);
    });

    it('reads no models while the names give the same agents', async () => {
      const { readModels, listed } = await open();
      await tick(60_000);
      expect(mockGet.mock.calls.length).toBeGreaterThanOrEqual(6);
      expect(readModels).not.toHaveBeenCalled();
      expect(listed()).toEqual(LISTED);
    });

    it('asks again at the next names answer when the models could not be read, then stops', async () => {
      const { readModels, listed } = await open();
      readModels.mockRejectedValue(new Error('500'));
      await poll(WITH_THIRD);
      expect(readModels).toHaveBeenCalledTimes(1);
      // Once for each names answer while it fails, and the menu keeps the list it had.
      await poll(WITH_THIRD);
      expect(readModels).toHaveBeenCalledTimes(2);
      expect(listed()).toEqual(LISTED);
      readModels.mockResolvedValue(LISTED_THIRD);
      await poll(WITH_THIRD);
      expect(readModels).toHaveBeenCalledTimes(3);
      expect(listed()).toEqual(LISTED_THIRD);
      await tick(60_000);
      expect(readModels).toHaveBeenCalledTimes(3);
    });

    it('reads the models once more when the gateway comes back with the same agents', async () => {
      const { readModels, listed } = await open();
      // The gateway goes away as an agent is added: the models come as the default list.
      readModels.mockResolvedValue(LISTED_DEFAULT);
      await poll(WITH_THIRD);
      expect(readModels).toHaveBeenCalledTimes(1);
      expect(listed()).toEqual(LISTED_DEFAULT);
      await poll({});
      await poll({});
      await poll({});
      expect(readModels).toHaveBeenCalledTimes(1);
      readModels.mockResolvedValue(LISTED_THIRD);
      await poll(WITH_THIRD);
      expect(readModels).toHaveBeenCalledTimes(2);
      expect(listed()).toEqual(LISTED_THIRD);
      await tick(60_000);
      expect(readModels).toHaveBeenCalledTimes(2);
    });

    it('asks again when the names come back and that read of the models fails', async () => {
      const { readModels, listed } = await open();
      await poll({});
      readModels.mockRejectedValue(new Error('500'));
      await poll(NAMES);
      expect(readModels).toHaveBeenCalledTimes(1);
      readModels.mockResolvedValue(LISTED);
      await poll(NAMES);
      expect(readModels).toHaveBeenCalledTimes(2);
      expect(listed()).toEqual(LISTED);
      await tick(60_000);
      expect(readModels).toHaveBeenCalledTimes(2);
    });

    it('starts no second read of the models while one is in flight', async () => {
      const { readModels, listed } = await open();
      let answer: (models: typeof LISTED) => void = () => undefined;
      readModels.mockImplementation(
        () => new Promise<typeof LISTED>((resolve) => (answer = resolve)),
      );
      await poll(WITH_THIRD);
      expect(readModels).toHaveBeenCalledTimes(1);
      await poll(WITH_THIRD);
      await poll(WITH_THIRD);
      expect(readModels).toHaveBeenCalledTimes(1);
      expect(listed()).toEqual(LISTED);
      await act(async () => answer(LISTED_THIRD));
      await tick(1);
      expect(listed()).toEqual(LISTED_THIRD);
      await tick(60_000);
      expect(readModels).toHaveBeenCalledTimes(1);
    });

    it('reads the models once more when the names went empty during a read of them', async () => {
      const { readModels, listed } = await open();
      let answer: (models: typeof LISTED) => void = () => undefined;
      readModels.mockImplementation(
        () => new Promise<typeof LISTED>((resolve) => (answer = resolve)),
      );
      await poll(WITH_THIRD);
      await poll({});
      expect(readModels).toHaveBeenCalledTimes(1);
      await act(async () => answer(LISTED_DEFAULT));
      await tick(1);
      expect(listed()).toEqual(LISTED_DEFAULT);
      readModels.mockResolvedValue(LISTED_THIRD);
      await poll(WITH_THIRD);
      expect(readModels).toHaveBeenCalledTimes(2);
      expect(listed()).toEqual(LISTED_THIRD);
      await tick(60_000);
      expect(readModels).toHaveBeenCalledTimes(2);
    });
  });
});

describe('a read of the names refused by the per-user limit (429)', () => {
  it('keeps the names it had', async () => {
    const client = newClient();
    const { result } = renderHook(() => useMindStoneModelNames(true), { wrapper: wrapper(client) });
    await waitFor(() => expect(result.current).toEqual(NAMES));
    mockGet.mockRejectedValue({ response: { status: 429, data: { code: 'rate_limited' } } });
    await act(async () => {
      await client.refetchQueries({ queryKey: ['mindstoneModelNames'] });
    });
    expect(mockGet).toHaveBeenCalledTimes(2);
    expect(result.current).toEqual(NAMES);
  });
});
