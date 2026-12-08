/**
 * The agent's own name on replies, the header and the conversation list (MindStone-Agent #417):
 * one selector over the names the model menu already reads, made fit to show
 * (hidden characters out, capped with the whole name kept for a tooltip), and
 * fresh within the names' ten seconds without a reload.
 */
import React from 'react';
import { act, renderHook } from '@testing-library/react';
import { QueryClient, QueryClientProvider, focusManager } from '@tanstack/react-query';
import {
  AGENT_NAME_DISPLAY_MAX,
  agentDisplayName,
  mindStoneAgentName,
  useMindStoneAgentName,
  useMindStoneNamesRefresh,
} from '../useMindStoneModelNames';

const mockGet = jest.fn();
jest.mock('librechat-data-provider', () => ({
  QueryKeys: { models: 'models' },
  request: { get: (...args: unknown[]) => mockGet(...args) },
}));

function newClient() {
  return new QueryClient({
    defaultOptions: { queries: { retry: false } },
    logger: { log: () => undefined, warn: () => undefined, error: () => undefined },
  });
}

function wrapper(client: QueryClient = newClient()) {
  return ({ children }: { children: React.ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
}

const NAMES = { 'mindstone/default': 'Juniper', 'mindstone/analyst': 'Threat Analyst' };

beforeEach(() => {
  mockGet.mockReset();
  mockGet.mockResolvedValue({ names: NAMES });
});

describe('agentDisplayName: a name made fit to show', () => {
  it('keeps an ordinary name as it is', () => {
    expect(agentDisplayName('Juniper')).toEqual({
      text: 'Juniper',
      full: 'Juniper',
      capped: false,
    });
  });

  it('keeps markup as plain characters: it is text for React, never HTML', () => {
    const hostile = '<img src=x onerror=alert(1)>';
    expect(agentDisplayName(hostile)).toEqual({ text: hostile, full: hostile, capped: false });
  });

  it('takes out bidi overrides and isolates, so a name cannot reorder what is around it', () => {
    expect(agentDisplayName('\u202Egnp.exe')?.text).toBe('gnp.exe');
    expect(agentDisplayName('Ju\u202Bni\u202Cper\u2066\u2069')?.text).toBe('Juniper');
  });

  it('takes out zero-width characters, joiners and the BOM', () => {
    expect(agentDisplayName('Ju\u200Bni\u200Dp\u200Ce\uFEFFr\u2060')?.text).toBe('Juniper');
  });

  it('makes control characters and line breaks into nothing, and runs of space into one', () => {
    expect(agentDisplayName('  Juni\nper \t\u2028 Two\u0007  ')?.text).toBe('Juniper Two');
  });

  it('caps an overlong name with an ellipsis and keeps the whole name for the tooltip', () => {
    const long = 'A'.repeat(200);
    const shown = agentDisplayName(long);
    expect(shown?.capped).toBe(true);
    expect(Array.from(shown!.text)).toHaveLength(AGENT_NAME_DISPLAY_MAX);
    expect(shown!.text.endsWith('…')).toBe(true);
    expect(shown!.full).toBe(long);
  });

  it('counts characters as shown, so an emoji at the cut is never split in half', () => {
    const name = `${'B'.repeat(AGENT_NAME_DISPLAY_MAX - 2)}😀😀😀`;
    const shown = agentDisplayName(name)!;
    expect(shown.text).toBe(`${'B'.repeat(AGENT_NAME_DISPLAY_MAX - 2)}😀…`);
    expect(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])/.test(shown.text)).toBe(false);
  });

  it('leaves a name of exactly the cap uncut', () => {
    const name = 'C'.repeat(AGENT_NAME_DISPLAY_MAX);
    expect(agentDisplayName(name)).toEqual({ text: name, full: name, capped: false });
  });

  it('gives nothing for a name with nothing left to show, or no name', () => {
    expect(agentDisplayName('\u200B\u202E \n')).toBeUndefined();
    expect(agentDisplayName(undefined)).toBeUndefined();
    expect(agentDisplayName(null)).toBeUndefined();
  });
});

describe('mindStoneAgentName: which name a model shows as', () => {
  it("gives a MindStone agent's name by its model id", () => {
    expect(mindStoneAgentName('MindStone', 'mindstone/analyst', NAMES)?.text).toBe(
      'Threat Analyst',
    );
  });

  it('gives "MindStone" for an agent on setup\'s placeholder, as the names route sends it', () => {
    expect(
      mindStoneAgentName('MindStone', 'mindstone/default', { 'mindstone/default': 'MindStone' })
        ?.text,
    ).toBe('MindStone');
  });

  it('gives nothing for another endpoint, an unknown agent, or before the names arrive', () => {
    expect(mindStoneAgentName('openAI', 'mindstone/default', NAMES)).toBeUndefined();
    expect(mindStoneAgentName('MindStone', 'mindstone/gone', NAMES)).toBeUndefined();
    expect(mindStoneAgentName('MindStone', 'mindstone/default', undefined)).toBeUndefined();
    expect(mindStoneAgentName('MindStone', undefined, NAMES)).toBeUndefined();
  });
});

describe('useMindStoneAgentName and useMindStoneNamesRefresh', () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => {
    focusManager.setFocused(undefined);
    jest.useRealTimers();
  });

  const tick = (ms: number) =>
    act(async () => {
      await jest.advanceTimersByTimeAsync(ms);
    });

  it("gives the agent's shown name from the names route", async () => {
    const { result } = renderHook(() => useMindStoneAgentName('MindStone', 'mindstone/default'), {
      wrapper: wrapper(),
    });
    await tick(0);
    expect(mockGet).toHaveBeenCalledWith('/api/mindstone-model-names');
    expect(result.current?.text).toBe('Juniper');
  });

  it('asks for nothing for another endpoint', async () => {
    const { result } = renderHook(() => useMindStoneAgentName('openAI', 'gpt-x'), {
      wrapper: wrapper(),
    });
    await tick(30_000);
    expect(mockGet).not.toHaveBeenCalled();
    expect(result.current).toBeUndefined();
  });

  it('does not poll on its own: a list of rows makes no request per row', async () => {
    const client = newClient();
    renderHook(
      () => [
        useMindStoneAgentName('MindStone', 'mindstone/default'),
        useMindStoneAgentName('MindStone', 'mindstone/default'),
        useMindStoneAgentName('MindStone', 'mindstone/analyst'),
      ],
      { wrapper: wrapper(client) },
    );
    await tick(0);
    expect(mockGet).toHaveBeenCalledTimes(1);
    await tick(60_000);
    expect(mockGet).toHaveBeenCalledTimes(1);
  });

  it('shows a rename within the names window, with the page left open and nothing reloaded', async () => {
    const client = newClient();
    const { result } = renderHook(
      () => {
        useMindStoneNamesRefresh(true);
        return useMindStoneAgentName('MindStone', 'mindstone/default');
      },
      { wrapper: wrapper(client) },
    );
    await tick(0);
    expect(result.current?.text).toBe('Juniper');

    mockGet.mockResolvedValue({ names: { ...NAMES, 'mindstone/default': 'Sage' } });
    // The next poll is due at ten seconds; a moment after it the new name is on screen.
    await tick(10_000);
    await tick(1_000);
    expect(result.current?.text).toBe('Sage');
    // The one poll for the page: a request per ten seconds, not one per reader.
    expect(mockGet).toHaveBeenCalledTimes(2);
  });

  it('polls once for the page however many rows read the names', async () => {
    renderHook(
      () => {
        useMindStoneNamesRefresh(true);
        return [1, 2, 3, 4, 5].map(() => useMindStoneAgentName('MindStone', 'mindstone/default'));
      },
      { wrapper: wrapper() },
    );
    await tick(0);
    await tick(30_000);
    expect(mockGet).toHaveBeenCalledTimes(4);
  });

  it('polls without re-rendering the component that holds it (the page root)', async () => {
    let renders = 0;
    renderHook(
      () => {
        renders += 1;
        useMindStoneNamesRefresh(true);
      },
      { wrapper: wrapper() },
    );
    await tick(0);
    const settled = renders;
    mockGet.mockResolvedValue({ names: { ...NAMES, 'mindstone/default': 'Sage' } });
    await tick(30_000);
    expect(mockGet.mock.calls.length).toBeGreaterThanOrEqual(3);
    expect(renders).toBe(settled);
  });

  it('does not poll when it is off', async () => {
    renderHook(() => useMindStoneNamesRefresh(false), { wrapper: wrapper() });
    await tick(60_000);
    expect(mockGet).not.toHaveBeenCalled();
  });
});
