/**
 * MindStone agent names and descriptions for the model menu: both come from
 * one request to /api/mindstone-model-names, and the names hook returns what
 * it always did.
 */
import React from 'react';
import { act, renderHook, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider, focusManager } from '@tanstack/react-query';
import useMindStoneModelNames, { useMindStoneModelDescriptions } from '../useMindStoneModelNames';

const mockGet = jest.fn();
jest.mock('librechat-data-provider', () => ({
  request: { get: (...args: unknown[]) => mockGet(...args) },
}));

function wrapper() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
    // A failed request is part of what is tested: it is not printed.
    logger: { log: () => undefined, warn: () => undefined, error: () => undefined },
  });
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
});
