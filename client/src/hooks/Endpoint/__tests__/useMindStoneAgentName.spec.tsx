/**
 * The agent's own name on replies, the header and the conversation list (MindStone-Agent #417):
 * one selector over the names the model menu already reads, made fit to show
 * (hidden characters out, capped with the whole name kept for a tooltip), and
 * fresh without a reload within one cache window plus one poll (about 20 s at
 * most: the route's 10 s cache, mocked here, plus the page's 10 s poll).
 */
import React from 'react';
import { act, renderHook } from '@testing-library/react';
import { QueryClient, QueryClientProvider, focusManager } from '@tanstack/react-query';
import {
  AGENT_NAME_DISPLAY_MAX,
  agentDisplayName,
  graphemes,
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
    const name = `${'B'.repeat(AGENT_NAME_DISPLAY_MAX - 2)}\uD83D\uDE00\uD83D\uDE00\uD83D\uDE00`;
    const shown = agentDisplayName(name)!;
    expect(shown.text).toBe(`${'B'.repeat(AGENT_NAME_DISPLAY_MAX - 2)}\uD83D\uDE00…`);
    expect(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])/.test(shown.text)).toBe(false);
  });

  it('keeps a flag whole at the cut, never one regional-indicator letter of it', () => {
    const flag = '\uD83C\uDDFA\uD83C\uDDF8';
    const shown = agentDisplayName(`${'a'.repeat(AGENT_NAME_DISPLAY_MAX - 2)}${flag}bc`)!;
    expect(shown.text).toBe(`${'a'.repeat(AGENT_NAME_DISPLAY_MAX - 2)}${flag}…`);
    expect(graphemes(shown.text)).toHaveLength(AGENT_NAME_DISPLAY_MAX);
  });

  it('keeps a skin tone with its emoji at the cut', () => {
    const thumb = '\uD83D\uDC4D\uD83C\uDFFD';
    const shown = agentDisplayName(`${'a'.repeat(AGENT_NAME_DISPLAY_MAX - 2)}${thumb}bc`)!;
    expect(shown.text.endsWith(`${thumb}…`)).toBe(true);
  });

  it('keeps a letter with all its combining marks as one character', () => {
    const heavy = `e${'\u0301'.repeat(60)}`;
    const shown = agentDisplayName(`${heavy}${'x'.repeat(50)}`)!;
    expect(graphemes(shown.text)).toHaveLength(AGENT_NAME_DISPLAY_MAX);
    expect(shown.text.startsWith(heavy)).toBe(true);
  });

  it('takes out a lone surrogate, as the route can leave one when it cuts a name at 80 units', () => {
    const cut = `a${'\uD83D\uDE00'.repeat(45)}`.slice(0, 80);
    expect(/[\uD800-\uDBFF]$/.test(cut)).toBe(true);
    const shown = agentDisplayName(cut)!;
    expect(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])/.test(shown.full)).toBe(false);
    expect(/(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(shown.full)).toBe(false);
    expect(agentDisplayName('\uDC00Juniper\uD800')?.text).toBe('Juniper');
  });

  it('takes out the Arabic letter mark, a bidi mark', () => {
    expect(agentDisplayName('\u061CAgent')?.text).toBe('Agent');
  });

  it('takes out the blank letters the route refuses in descriptions, so a name never reads as blank', () => {
    // The Hangul filler and the braille blank alone: nothing is left, so the label falls back to MindStone.
    expect(agentDisplayName('\u3164')).toBeUndefined();
    expect(agentDisplayName('\u2800')).toBeUndefined();
    expect(agentDisplayName('\u115F\u1160\uFFA0')).toBeUndefined();
    expect(agentDisplayName('Ju\u3164ni\u2800per')?.text).toBe('Juniper');
  });

  it('takes out tag characters, so a name that looks like another reads like it too', () => {
    // "Agent" plus invisible tag letters would show as "Agent" next to another agent called "Agent".
    expect(agentDisplayName('Agent\u{E0041}\u{E0042}')?.full).toBe('Agent');
  });

  it('takes out the soft hyphen', () => {
    expect(agentDisplayName('Juni\u00ADper')?.text).toBe('Juniper');
  });

  it('keeps the route\'s " (id)" when it cuts a name, so two agents still read differently', () => {
    const base = 'Quarterly finance and operations report writer';
    const one = agentDisplayName(`${base} (ops)`)!;
    const two = agentDisplayName(`${base} (finance)`)!;
    expect(one.text).not.toBe(two.text);
    expect(one.text.endsWith('… (ops)')).toBe(true);
    expect(two.text.endsWith('… (finance)')).toBe(true);
    // At most the cap: a space before the cut is trimmed.
    expect(graphemes(one.text).length).toBeLessThanOrEqual(AGENT_NAME_DISPLAY_MAX);
    expect(graphemes(two.text).length).toBeLessThanOrEqual(AGENT_NAME_DISPLAY_MAX);
    expect(one.full).toBe(`${base} (ops)`);
  });

  it('cuts a suffix that would leave the name itself almost no room, with the rest', () => {
    const shown = agentDisplayName(`Alpha (${'x'.repeat(40)})`)!;
    expect(graphemes(shown.text)).toHaveLength(AGENT_NAME_DISPLAY_MAX);
    expect(shown.text.startsWith('Alpha (')).toBe(true);
  });

  it('counts code points where the runtime has no Intl.Segmenter', () => {
    const original = Intl.Segmenter;
    /** Intl with Segmenter writable, to stand in for a runtime without it. */
    const intl = Intl as { Segmenter?: typeof Intl.Segmenter };
    delete intl.Segmenter;
    try {
      jest.isolateModules(() => {
        type NamesModule = typeof import('../useMindStoneModelNames');
        // eslint-disable-next-line @typescript-eslint/no-require-imports
        const fresh = require('../useMindStoneModelNames') as NamesModule;
        expect(fresh.graphemes('\uD83C\uDDFA\uD83C\uDDF8')).toHaveLength(2);
        const shown = fresh.agentDisplayName('C'.repeat(60))!;
        expect(Array.from(shown.text)).toHaveLength(AGENT_NAME_DISPLAY_MAX);
      });
    } finally {
      intl.Segmenter = original;
    }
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

  it("gives nothing when the name is the agent's id: the gateway's fallback for an IDENTITY.md with no title", () => {
    expect(
      mindStoneAgentName('MindStone', 'mindstone/default', { 'mindstone/default': 'default' }),
    ).toBeUndefined();
    expect(
      mindStoneAgentName('MindStone', 'mindstone/analyst', { 'mindstone/analyst': 'analyst' }),
    ).toBeUndefined();
    // Any other name, even close to the id, is a name.
    expect(
      mindStoneAgentName('MindStone', 'mindstone/default', { 'mindstone/default': 'Default' })
        ?.text,
    ).toBe('Default');
  });

  it('gives nothing for another endpoint, an unknown agent, or before the names arrive', () => {
    expect(mindStoneAgentName('openAI', 'mindstone/default', NAMES)).toBeUndefined();
    expect(mindStoneAgentName('MindStone', 'mindstone/gone', NAMES)).toBeUndefined();
    expect(mindStoneAgentName('MindStone', 'mindstone/default', undefined)).toBeUndefined();
    expect(mindStoneAgentName('MindStone', undefined, NAMES)).toBeUndefined();
  });
});

describe('who answered (#250): a model the User cannot address reads as the agent that answered it', () => {
  /** A User's names answer: their own agents' names, and the rule for any other model. */
  const RULE = {
    otherwise: 'mindstone/default',
    listed: ['mindstone/default', 'mindstone/analyst'],
  };

  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  it("an agent outside the User's list reads default's name", async () => {
    mockGet.mockResolvedValue({ names: NAMES, answeredBy: RULE });
    const { result } = renderHook(() => useMindStoneAgentName('MindStone', 'mindstone/ops'), {
      wrapper: wrapper(),
    });
    await act(async () => {
      await jest.advanceTimersByTimeAsync(0);
    });
    expect(result.current?.text).toBe('Juniper');
  });

  it('an agent in the names keeps its own name', () => {
    const onlyDefault = { otherwise: 'mindstone/default', listed: ['mindstone/default'] };
    expect(mindStoneAgentName('MindStone', 'mindstone/analyst', NAMES, onlyDefault)?.text).toBe(
      'Threat Analyst',
    );
    expect(mindStoneAgentName('MindStone', 'mindstone/analyst', NAMES, RULE)?.text).toBe(
      'Threat Analyst',
    );
  });

  it('a ua- id is never relabelled', () => {
    expect(
      mindStoneAgentName('MindStone', 'mindstone/ua-a1b2c3d4e5f6', NAMES, RULE),
    ).toBeUndefined();
  });

  it('a ua- id in another spelling is never relabelled: the gateway never answers one as default', () => {
    for (const model of [
      'mindstone/UA-a1b2c3d4e5f6',
      'mindstone/Ua-a1b2c3d4e5f6',
      'mindstone/\uFF55\uFF41-a1b2c3d4e5f6',
      'mindstone/\u200Bua-a1b2c3d4e5f6',
      'mindstone/ ua-a1b2c3d4e5f6',
      'mindstone//ua-a1b2c3d4e5f6',
    ]) {
      expect([model, mindStoneAgentName('MindStone', model, NAMES, RULE)]).toEqual([
        model,
        undefined,
      ]);
    }
    // An id that only holds the letters is not one.
    expect(mindStoneAgentName('MindStone', 'mindstone/qua-x', NAMES, RULE)?.text).toBe('Juniper');
  });

  it("an agent in listed with no name yet keeps the sender (never the default agent's name)", () => {
    const listedNoName = {
      otherwise: 'mindstone/default',
      listed: ['mindstone/default', 'mindstone/analyst', 'mindstone/writer'],
    };
    expect(
      mindStoneAgentName('MindStone', 'mindstone/writer', NAMES, listedNoName),
    ).toBeUndefined();
  });

  it('no answeredBy (Admin, failed read): a model in neither list keeps the sender', () => {
    expect(mindStoneAgentName('MindStone', 'mindstone/ops', NAMES, undefined)).toBeUndefined();
    expect(mindStoneAgentName('MindStone', 'mindstone/ops', NAMES)).toBeUndefined();
  });

  it("default's name unknown: the sender, never the model id", () => {
    const noDefault = { 'mindstone/analyst': 'Threat Analyst' };
    expect(mindStoneAgentName('MindStone', 'mindstone/ops', noDefault, RULE)).toBeUndefined();
    // Another endpoint's model is never relabelled either.
    expect(mindStoneAgentName('openAI', 'mindstone/ops', NAMES, RULE)).toBeUndefined();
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

  it('shows a rename on the next poll, with the page left open and nothing reloaded', async () => {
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
