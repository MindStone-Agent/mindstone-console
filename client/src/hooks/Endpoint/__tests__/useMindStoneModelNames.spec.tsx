/**
 * MindStone agent names and descriptions for the model menu: both come from
 * one request to /api/mindstone-model-names, and the names hook returns what
 * it always did.
 */
import React from 'react';
import { act, renderHook, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider, focusManager } from '@tanstack/react-query';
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

    it('leaves the models alone when an empty answer comes between two with the same agents', async () => {
      const { refreshes } = await open();
      await poll({ names: {} });
      expect(refreshes()).toBe(0);
      await poll({});
      expect(refreshes()).toBe(0);
      await poll({ names: NAMES });
      expect(refreshes()).toBe(0);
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
      expect(refreshes()).toBe(0);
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
});
