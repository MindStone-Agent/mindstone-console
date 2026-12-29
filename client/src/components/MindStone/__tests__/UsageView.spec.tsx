/**
 * The usage page (MindStone-Agent #323) against a stand-in for the Console's usage route, which
 * answers in the gateway's shapes. What it must hold: a non-admin's page is "My usage" with no user
 * grouping and never sends a user filter; an admin's is "Usage" with one; an unpriced cost reads as
 * unpriced (never $0) with a note; weeks are rolled up from days; a chat opens to its turns.
 */
import { join } from 'path';
import { readFileSync } from 'fs';
import { MemoryRouter } from 'react-router-dom';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import english from '~/locales/en/translation.json';
import UsageView from '../UsageView';

jest.mock('~/hooks', () => ({
  useLocalize: () => (key: string, values?: Record<string, string>) =>
    values ? `${key}:${Object.values(values).join('|')}` : key,
}));

const BASE = '/api/mindstone-usage';
const RATE_WORDS = 'Too many requests to MindStone. Try again in a moment.';
let scope: 'all' | 'own';
/** When set, the Chats summary waits for it: a slow answer, to catch rows left over from the last view. */
let holdChats: Promise<void> | null = null;
/** Set once a held Chats answer has been sent back. */
let chatsAnswered = false;
/** When set, the agent grouping fails. */
let failAgents = false;
const requested: string[] = [];
/** A stand-in for the Console's per-user limit: 10 requests in any second, 429 past it. */
let limitOn = false;
const hits: number[] = [];
/** Each request's start time, for the pace. */
const startedAt: Record<string, number[]> = {};
/** Groupings whose next summary read is refused (429), once each. */
const refuseOnce = new Set<string>();
/** The next scope read is refused (429). */
let refuseScope = false;
/** Day pages the gateway holds: more than one when the range is long. */
let dayPages = 1;
/** When set, the model grouping has a second page, and that page is refused once. */
let pagedModel = false;
let refuseMore = false;
/** When set, every summary has no groups: a real empty answer. */
let emptyReport = false;
const refusal = () => ({
  response: { status: 429, data: { ok: false, error: RATE_WORDS, code: 'rate_limited' } },
});
/** Counts one limited request, and refuses it past 10 in a second, as the Console's limiter does. */
function hit() {
  if (!limitOn) return;
  const now = Date.now();
  while (hits.length && now - hits[0] >= 1000) hits.shift();
  hits.push(now);
  if (hits.length > 10) throw refusal();
}
/** When set, the scope read waits for it. */
let holdScope: Promise<void> | null = null;
/** The models the price table lists. */
let seenModels: Record<string, unknown>[] = [];

function totals(over: Record<string, unknown> = {}) {
  return {
    calls: 0,
    inputTokens: 0,
    outputTokens: 0,
    cachedTokens: 0,
    cacheWriteTokens: 0,
    reasoningTokens: 0,
    totalTokens: 0,
    estimatedCalls: 0,
    cost: null,
    referenceCost: null,
    unpricedCalls: 0,
    pricing: 'none',
    ...over,
  };
}

const PRICED = totals({ calls: 3, totalTokens: 300, cost: 1.5, pricing: 'priced' });
const UNPRICED = totals({ calls: 2, totalTokens: 200, unpricedCalls: 2, pricing: 'unpriced' });

const mockGet = jest.fn(async (url: string) => {
  requested.push(url);
  (startedAt[new URL(url, 'http://x').pathname] ??= []).push(Date.now());
  if (!url.startsWith('/api/mindstone/admin')) hit();
  if (url === `${BASE}/scope`) {
    if (refuseScope) {
      refuseScope = false;
      throw refusal();
    }
    if (holdScope) await holdScope;
    return { scope };
  }
  // The price table's reads (admins only): no models priced.
  if (url === `${BASE}/models`) return { ok: true, models: seenModels };
  if (url === '/api/mindstone/admin/usage/prices') return { ok: true, prices: [], etag: '"e1"' };
  const parsed = new URL(url, 'http://x');
  if (parsed.pathname === `${BASE}/summary`) {
    const groupBy = parsed.searchParams.get('groupBy');
    if (groupBy && refuseOnce.delete(groupBy)) throw refusal();
    if (pagedModel && groupBy === 'model') {
      const cursor = parsed.searchParams.get('cursor');
      if (!cursor) {
        return {
          ok: true,
          scope,
          currency: 'USD',
          totals: totals(),
          groupBy,
          groups: [{ key: 'm1', ...PRICED }],
          next: 'c1',
        };
      }
      if (refuseMore) {
        refuseMore = false;
        throw refusal();
      }
      return {
        ok: true,
        scope,
        currency: 'USD',
        totals: totals(),
        groupBy,
        groups: [{ key: 'm2', ...PRICED }],
        next: null,
      };
    }
    if (emptyReport) {
      return {
        ok: true,
        scope,
        currency: 'USD',
        totals: totals(),
        groupBy,
        groups: [],
        next: null,
      };
    }
    const all = totals({
      calls: 5,
      totalTokens: 500,
      cost: 1.5,
      unpricedCalls: 2,
      pricing: 'partial',
    });
    if (groupBy === 'day' && parsed.searchParams.get('limit') === '500' && dayPages > 1) {
      const page = Number((parsed.searchParams.get('cursor') ?? 'p0').slice(1));
      return {
        ok: true,
        scope,
        currency: 'USD',
        totals: all,
        groupBy,
        groups: [{ key: `2026-12-${String(10 + (page % 20)).padStart(2, '0')}`, ...PRICED }],
        next: page + 1 < dayPages ? `p${page + 1}` : null,
      };
    }
    if (groupBy === 'day') {
      return {
        ok: true,
        scope,
        currency: 'USD',
        totals: all,
        groupBy,
        groups: [
          { key: '2026-12-06', ...PRICED },
          { key: '2026-12-01', ...UNPRICED },
        ],
        next: null,
      };
    }
    if (groupBy === 'conversation') {
      if (holdChats) {
        await holdChats;
        chatsAnswered = true;
      }
      return {
        ok: true,
        scope,
        currency: 'USD',
        totals: all,
        groupBy,
        groups: [{ key: 'conv-1', ...UNPRICED }],
        next: null,
      };
    }
    if (groupBy === 'agent') {
      if (failAgents)
        throw { response: { status: 502, data: { ok: false, error: 'the gateway is down' } } };
      // A provider Test has no agent: the gateway keeps it as a group whose key is null.
      return {
        ok: true,
        scope,
        currency: 'USD',
        totals: all,
        groupBy,
        groups: [{ key: null, ...UNPRICED }],
        next: null,
      };
    }
    return { ok: true, scope, currency: 'USD', totals: all, groupBy, groups: [], next: null };
  }
  if (parsed.pathname === `${BASE}/conversations/conv-1`) {
    return {
      ok: true,
      scope,
      currency: 'USD',
      conversationId: 'conv-1',
      totals: UNPRICED,
      turns: [
        {
          runId: 'run-1',
          at: '2026-12-01T10:00:00Z',
          agentId: 'default',
          totals: UNPRICED,
          calls: [
            {
              id: 'c1',
              at: '2026-12-01T10:00:00Z',
              provider: 'ollama',
              model: 'ollama/qwen3',
              purpose: 'tool_round',
              inputTokens: 80,
              outputTokens: 20,
              cachedTokens: 0,
              cacheWriteTokens: 0,
              reasoningTokens: 0,
              totalTokens: 100,
              estimated: false,
              toolNames: ['web_search'],
              cost: null,
              referenceCost: null,
              pricing: 'unpriced',
            },
          ],
          children: [],
        },
      ],
      other: [],
    };
  }
  throw new Error(`unexpected GET ${url}`);
});

jest.mock('librechat-data-provider', () => ({
  ...jest.requireActual('librechat-data-provider'),
  request: {
    get: (url: string) => mockGet(url),
    getResponse: jest.fn(),
    put: jest.fn(async () => ({ ok: true })),
  },
}));

function renderPage() {
  return render(
    <MemoryRouter>
      <UsageView />
    </MemoryRouter>,
  );
}

beforeEach(() => {
  holdChats = null;
  chatsAnswered = false;
  failAgents = false;
  limitOn = false;
  hits.length = 0;
  for (const key of Object.keys(startedAt)) delete startedAt[key];
  refuseOnce.clear();
  refuseScope = false;
  dayPages = 1;
  holdScope = null;
  emptyReport = false;
  pagedModel = false;
  refuseMore = false;
  seenModels = [];
  requested.length = 0;
  mockGet.mockClear();
});

it('every key the page uses is in the English translations', () => {
  const source = ['../UsageView.tsx', '../ConversationUsage.tsx']
    .map((file) => readFileSync(join(__dirname, file), 'utf8'))
    .join('\n');
  const keys = new Set(source.match(/com_mindstone_[a-z0-9_]+/g));
  // The purpose labels are built from the purpose names.
  keys.delete('com_mindstone_usage_purpose_');
  for (const key of keys) expect(english).toHaveProperty(key);
});

describe('a user who is not an admin', () => {
  beforeEach(() => {
    scope = 'own';
  });

  it('sees My usage, no user grouping, never sends a user filter, and has no price table', async () => {
    renderPage();
    expect(
      await screen.findByRole('heading', { level: 1, name: 'com_mindstone_usage_my_title' }),
    ).toBeInTheDocument();
    await screen.findByTestId('ms-usage-groups');
    expect(screen.queryByTestId('ms-usage-view-user')).not.toBeInTheDocument();
    expect(requested.some((url) => /[?&]user=/.test(url))).toBe(false);
    expect(screen.queryByTestId('ms-prices')).not.toBeInTheDocument();
    expect(requested).not.toContain('/api/mindstone/admin/usage/prices');
  });
});

describe('an admin', () => {
  beforeEach(() => {
    scope = 'all';
  });

  it('sees Usage, with the user grouping', async () => {
    renderPage();
    expect(
      await screen.findByRole('heading', { level: 1, name: 'com_mindstone_usage_title' }),
    ).toBeInTheDocument();
    expect(await screen.findByTestId('ms-usage-view-user')).toBeInTheDocument();
    expect(await screen.findByTestId('ms-prices')).toBeInTheDocument();
  });

  it('shows the priced part and the unpriced calls, never $0, with the note', async () => {
    renderPage();
    expect(await screen.findByTestId('ms-usage-cost')).toHaveTextContent(
      '$1.50 com_mindstone_usage_partial:2',
    );
    expect(screen.getByTestId('ms-usage-unpriced-note')).toBeInTheDocument();
    const rows = within(await screen.findByTestId('ms-usage-groups')).getAllByRole('row');
    // The unpriced day reads as unpriced.
    expect(rows[2]).toHaveTextContent('com_mindstone_usage_unpriced');
    expect(rows[2]).not.toHaveTextContent('$0');
  });

  it('rolls days up into weeks', async () => {
    renderPage();
    await screen.findByTestId('ms-usage-groups');
    fireEvent.click(screen.getByTestId('ms-usage-view-week'));
    await waitFor(() =>
      expect(screen.getByTestId('ms-usage-groups')).toHaveTextContent(
        'com_mindstone_usage_week_of:2026-11-30',
      ),
    );
    const rows = within(screen.getByTestId('ms-usage-groups')).getAllByRole('row');
    // Both days fall in the week of Monday 30 November: one row, five calls.
    expect(rows).toHaveLength(2);
    expect(rows[1]).toHaveTextContent('5');
  });

  it('a new grouping clears the old rows at once, so a stale row can never be opened as the new one', async () => {
    renderPage();
    expect(await screen.findByTestId('ms-usage-groups')).toHaveTextContent('2026-12-06');
    let release: () => void = () => undefined;
    holdChats = new Promise<void>((resolve) => {
      release = resolve;
    });
    fireEvent.click(screen.getByTestId('ms-usage-view-conversation'));
    // While Chats loads, the day rows are gone: nothing on screen can be opened as a chat.
    await waitFor(() => expect(screen.queryByTestId('ms-usage-groups')).not.toBeInTheDocument());
    expect(screen.queryByRole('button', { name: '2026-12-06' })).not.toBeInTheDocument();
    release();
    expect(await screen.findByRole('button', { name: 'conv-1' })).toBeInTheDocument();
  });

  it('a slow answer for a grouping already left never replaces the newer one', async () => {
    renderPage();
    await screen.findByTestId('ms-usage-groups');
    let release: () => void = () => undefined;
    holdChats = new Promise<void>((resolve) => {
      release = resolve;
    });
    fireEvent.click(screen.getByTestId('ms-usage-view-conversation'));
    // Chats is read once the page has waited out the burst of clicks (a click right after would
    // replace it before it was asked for): its answer is held, and the day view is then chosen.
    await waitFor(() =>
      expect(requested.some((url) => url.includes('groupBy=conversation'))).toBe(true),
    );
    fireEvent.click(screen.getByTestId('ms-usage-view-day'));
    expect(await screen.findByRole('button', { name: '2026-12-06' })).toBeInTheDocument();
    release();
    // Wait until the held Chats answer has been sent, then let it land: the day rows must still be shown.
    await waitFor(() => expect(chatsAnswered).toBe(true));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(screen.getByRole('button', { name: '2026-12-06' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'conv-1' })).not.toBeInTheDocument();
  });

  it('a group with no agent (a provider Test) is named, and is not a link that would show everything', async () => {
    renderPage();
    await screen.findByTestId('ms-usage-groups');
    fireEvent.click(screen.getByTestId('ms-usage-view-agent'));
    expect(await screen.findByTestId('ms-usage-none')).toHaveTextContent(
      'com_mindstone_usage_none_agent',
    );
    expect(within(screen.getByTestId('ms-usage-groups')).queryAllByRole('button')).toHaveLength(0);
  });

  it('a month opens only the days the row counted, inside the range on screen', async () => {
    renderPage();
    await screen.findByTestId('ms-usage-groups');
    fireEvent.change(screen.getByTestId('ms-usage-range'), { target: { value: 'custom' } });
    fireEvent.change(screen.getByLabelText('com_mindstone_usage_from'), {
      target: { value: '2026-12-03' },
    });
    fireEvent.change(screen.getByLabelText('com_mindstone_usage_to'), {
      target: { value: '2026-12-05' },
    });
    fireEvent.click(screen.getByTestId('ms-usage-view-month'));
    fireEvent.click(await screen.findByRole('button', { name: '2026-12' }));
    await waitFor(() =>
      expect(
        requested.some(
          (url) =>
            url.includes('groupBy=conversation') &&
            url.includes('from=2026-12-03') &&
            url.includes('to=2026-12-05'),
        ),
      ).toBe(true),
    );
    expect(requested.some((url) => url.includes('to=2026-12-31'))).toBe(false);
  });

  it('a failed load shows the error, never the previous figures beside it', async () => {
    renderPage();
    await screen.findByTestId('ms-usage-totals');
    failAgents = true;
    fireEvent.click(screen.getByTestId('ms-usage-view-agent'));
    expect(await screen.findByTestId('ms-usage-error')).toHaveTextContent('the gateway is down');
    expect(screen.queryByTestId('ms-usage-totals')).not.toBeInTheDocument();
  });

  it('opens a chat to its turns and their tool rounds', async () => {
    renderPage();
    await screen.findByTestId('ms-usage-groups');
    fireEvent.click(screen.getByTestId('ms-usage-view-conversation'));
    fireEvent.click(await screen.findByRole('button', { name: 'conv-1' }));
    expect(
      await screen.findByRole('heading', { level: 1, name: 'com_mindstone_usage_chat_title' }),
    ).toBeInTheDocument();
    const turn = await screen.findByRole('button', { expanded: false });
    fireEvent.click(turn);
    const calls = await screen.findByTestId('ms-usage-calls');
    expect(calls).toHaveTextContent('web_search');
    expect(calls).toHaveTextContent('com_mindstone_usage_unpriced');
    fireEvent.click(screen.getByRole('button', { name: 'com_mindstone_usage_back' }));
    expect(await screen.findByTestId('ms-usage-groups')).toBeInTheDocument();
  });
});

describe('the per-user request limit', () => {
  beforeEach(() => {
    scope = 'all';
  });
  const summaries = () => requested.filter((url) => url.includes('/summary')).length;

  it('a burst of view changes is one read: sixteen clicks stay far under the limit, no refusal shows', async () => {
    limitOn = true;
    renderPage();
    await screen.findByTestId('ms-usage-groups');
    const before = requested.length;
    const views = ['day', 'week', 'month', 'user', 'agent', 'model', 'purpose', 'conversation'];
    for (const view of [...views, ...views]) {
      fireEvent.click(screen.getByTestId(`ms-usage-view-${view}`));
    }
    // The last click was Chats: its one read is what lands.
    expect(await screen.findByRole('button', { name: 'conv-1' })).toBeInTheDocument();
    expect(requested.length - before).toBe(1);
    expect(screen.queryByTestId('ms-usage-error')).not.toBeInTheDocument();
    expect(screen.queryByTestId('ms-usage-empty')).not.toBeInTheDocument();
  });

  it('a refused read never reads as no data: the banner says so, with Try again, and Try again reads it', async () => {
    renderPage();
    await screen.findByTestId('ms-usage-groups');
    refuseOnce.add('model');
    fireEvent.click(screen.getByTestId('ms-usage-view-model'));
    const banner = await screen.findByTestId('ms-usage-error');
    expect(banner).toHaveTextContent('com_mindstone_usage_rate_limited');
    expect(screen.queryByTestId('ms-usage-empty')).not.toBeInTheDocument();
    expect(screen.queryByTestId('ms-usage-totals')).not.toBeInTheDocument();
    fireEvent.click(screen.getByTestId('ms-usage-retry'));
    await waitFor(() => expect(screen.queryByTestId('ms-usage-error')).not.toBeInTheDocument());
    // Read again, the answer is a real (empty) one, and only then does it say so.
    expect(await screen.findByTestId('ms-usage-empty')).toBeInTheDocument();
  });

  it('a refused week or month read is the same: the banner, never no data', async () => {
    renderPage();
    await screen.findByTestId('ms-usage-groups');
    refuseOnce.add('day');
    fireEvent.click(screen.getByTestId('ms-usage-view-week'));
    expect(await screen.findByTestId('ms-usage-error')).toHaveTextContent(
      'com_mindstone_usage_rate_limited',
    );
    expect(screen.queryByTestId('ms-usage-empty')).not.toBeInTheDocument();
  });

  it('a refusal with no words of its own (a proxy) still says the limit', async () => {
    renderPage();
    await screen.findByTestId('ms-usage-groups');
    mockGet.mockRejectedValueOnce({ response: { status: 429, data: 'Too Many Requests' } });
    fireEvent.click(screen.getByTestId('ms-usage-view-agent'));
    expect(await screen.findByTestId('ms-usage-error')).toHaveTextContent(
      'com_mindstone_usage_rate_limited',
    );
  });

  it('a refused scope read says so and keeps "own" for now; Try again reads the scope, then the rows', async () => {
    refuseScope = true;
    renderPage();
    expect(await screen.findByTestId('ms-usage-error')).toHaveTextContent(
      'com_mindstone_usage_rate_limited',
    );
    expect(
      await screen.findByRole('heading', { level: 1, name: 'com_mindstone_usage_my_title' }),
    ).toBeInTheDocument();
    expect(screen.queryByTestId('ms-usage-view-user')).not.toBeInTheDocument();
    fireEvent.click(screen.getByTestId('ms-usage-retry'));
    expect(
      await screen.findByRole('heading', { level: 1, name: 'com_mindstone_usage_title' }),
    ).toBeInTheDocument();
    expect(screen.getByTestId('ms-usage-view-user')).toBeInTheDocument();
    expect(screen.queryByTestId('ms-usage-error')).not.toBeInTheDocument();
    expect(requested.filter((url) => url === `${BASE}/scope`)).toHaveLength(2);
  });

  it('any other scope failure is still "own", with no banner', async () => {
    mockGet.mockRejectedValueOnce({ response: { status: 502, data: { error: 'down' } } });
    renderPage();
    expect(
      await screen.findByRole('heading', { level: 1, name: 'com_mindstone_usage_my_title' }),
    ).toBeInTheDocument();
    await screen.findByTestId('ms-usage-groups');
    expect(screen.queryByTestId('ms-usage-error')).not.toBeInTheDocument();
  });

  it('"All time" over 500 days is paced: at most 5 pages start in any second, and the limit never trips', async () => {
    limitOn = true;
    dayPages = 11;
    renderPage();
    await screen.findByTestId('ms-usage-groups');
    fireEvent.change(screen.getByTestId('ms-usage-range'), { target: { value: 'all' } });
    fireEvent.click(screen.getByTestId('ms-usage-view-week'));
    await waitFor(
      () => expect(requested.filter((url) => url.includes('limit=500')).length).toBe(11),
      { timeout: 8000 },
    );
    const pages = startedAt[`${BASE}/summary`].slice(-11);
    for (let i = 5; i < pages.length; i += 1) {
      // The mock records a start a few microtasks after the page's own log does, so a gap can read
      // 999: the exact 1000 ms boundary is pinned in usageReportPace.spec.ts.
      expect(pages[i] - pages[i - 5]).toBeGreaterThanOrEqual(990);
    }
    await screen.findByTestId('ms-usage-groups');
    expect(screen.queryByTestId('ms-usage-error')).not.toBeInTheDocument();
  }, 15000);

  it('a refused chat read says the limit, with no turns shown', async () => {
    renderPage();
    await screen.findByTestId('ms-usage-groups');
    fireEvent.click(screen.getByTestId('ms-usage-view-conversation'));
    const chat = await screen.findByRole('button', { name: 'conv-1' });
    mockGet.mockRejectedValueOnce({ response: { status: 429, data: 'Too Many Requests' } });
    fireEvent.click(chat);
    expect(await screen.findByTestId('ms-usage-chat-error')).toHaveTextContent(
      'com_mindstone_usage_rate_limited',
    );
    expect(screen.queryByTestId('ms-usage-turns')).not.toBeInTheDocument();
  });

  it('a week read already left asks for no more pages', async () => {
    dayPages = 11;
    renderPage();
    await screen.findByTestId('ms-usage-groups');
    fireEvent.click(screen.getByTestId('ms-usage-view-week'));
    await waitFor(() =>
      expect(requested.filter((url) => url.includes('limit=500')).length).toBeGreaterThan(0),
    );
    fireEvent.click(screen.getByTestId('ms-usage-view-agent'));
    // Past the 5 pages the pace allows in the first second, and the wait after them.
    await new Promise((resolve) => setTimeout(resolve, 1400));
    expect(requested.filter((url) => url.includes('limit=500')).length).toBeLessThanOrEqual(5);
    expect(await screen.findByTestId('ms-usage-none')).toBeInTheDocument();
  }, 10000);

  it('a 30-day range is one request for a week view', async () => {
    renderPage();
    await screen.findByTestId('ms-usage-groups');
    const before = summaries();
    fireEvent.click(screen.getByTestId('ms-usage-view-week'));
    await waitFor(() => expect(summaries() - before).toBe(1));
    await screen.findByText('com_mindstone_usage_week_of:2026-11-30');
  });
});

describe('what the page does at once, and what it waits for', () => {
  const { request } = jest.requireMock('librechat-data-provider') as {
    request: { getResponse: jest.Mock; put: jest.Mock };
  };
  beforeEach(() => {
    scope = 'all';
    jest.useFakeTimers({ doNotFake: ['nextTick', 'queueMicrotask'] });
    request.getResponse.mockReset();
    request.getResponse.mockResolvedValue({ data: new Blob(['x']), headers: {} });
    URL.createObjectURL = jest.fn(() => 'blob:report');
    URL.revokeObjectURL = jest.fn();
  });
  afterEach(() => {
    jest.useRealTimers();
  });
  const settle = (ms = 0) =>
    act(async () => {
      await jest.advanceTimersByTimeAsync(ms);
    });
  const summaries = () => requested.filter((url) => url.includes('/summary')).length;
  const open = async () => {
    renderPage();
    await settle(0);
    expect(screen.getByTestId('ms-usage-groups')).toBeInTheDocument();
  };

  it('two view changes 100 ms apart are one read', async () => {
    await open();
    const before = summaries();
    fireEvent.click(screen.getByTestId('ms-usage-view-agent'));
    await settle(100);
    fireEvent.click(screen.getByTestId('ms-usage-view-model'));
    await settle(400);
    expect(summaries() - before).toBe(1);
    expect(requested[requested.length - 1]).toContain('groupBy=model');
  });

  it('two view changes 300 ms apart are two reads', async () => {
    await open();
    const before = summaries();
    fireEvent.click(screen.getByTestId('ms-usage-view-agent'));
    await settle(300);
    fireEvent.click(screen.getByTestId('ms-usage-view-model'));
    await settle(300);
    expect(summaries() - before).toBe(2);
  });

  it('a change is not read before 250 ms have passed', async () => {
    await open();
    const before = summaries();
    fireEvent.click(screen.getByTestId('ms-usage-view-agent'));
    await settle(200);
    expect(summaries() - before).toBe(0);
    await settle(100);
    expect(summaries() - before).toBe(1);
  });

  it('an export asks at once, with no timer run', async () => {
    await open();
    fireEvent.click(screen.getByText('com_mindstone_usage_export_csv'));
    await settle(0);
    expect(request.getResponse).toHaveBeenCalledTimes(1);
  });

  it('Try again reads at once, with no timer run', async () => {
    await open();
    refuseOnce.add('model');
    fireEvent.click(screen.getByTestId('ms-usage-view-model'));
    await settle(300);
    expect(screen.getByTestId('ms-usage-error')).toBeInTheDocument();
    const before = summaries();
    fireEvent.click(screen.getByTestId('ms-usage-retry'));
    await settle(0);
    expect(summaries() - before).toBe(1);
    expect(screen.queryByTestId('ms-usage-error')).not.toBeInTheDocument();
  });

  it('Try again after a refused scope read, when the scope changes, reads the rows at once', async () => {
    refuseScope = true;
    renderPage();
    await settle(0);
    expect(screen.getByTestId('ms-usage-error')).toBeInTheDocument();
    await settle(300);
    const before = summaries();
    fireEvent.click(screen.getByTestId('ms-usage-retry'));
    await settle(0);
    expect(screen.getByTestId('ms-usage-view-user')).toBeInTheDocument();
    expect(summaries() - before).toBe(1);
  });

  it('after Try again, a later view change still waits 250 ms', async () => {
    await open();
    refuseOnce.add('agent');
    fireEvent.click(screen.getByTestId('ms-usage-view-agent'));
    await settle(300);
    fireEvent.click(screen.getByTestId('ms-usage-retry'));
    await settle(0);
    expect(screen.queryByTestId('ms-usage-error')).not.toBeInTheDocument();
    const before = summaries();
    fireEvent.click(screen.getByTestId('ms-usage-view-model'));
    await settle(200);
    expect(summaries() - before).toBe(0);
    await settle(100);
    expect(summaries() - before).toBe(1);
  });

  it('a double click on Try again after a refused scope read reads the scope once', async () => {
    refuseScope = true;
    renderPage();
    await settle(0);
    await settle(300);
    const button = screen.getByTestId('ms-usage-retry');
    const before = requested.filter((url) => url === `${BASE}/scope`).length;
    fireEvent.click(button);
    fireEvent.click(button);
    await settle(0);
    expect(requested.filter((url) => url === `${BASE}/scope`).length - before).toBe(1);
  });

  it('a second Try again, after a scope retry that is refused again, reads the scope again', async () => {
    refuseScope = true;
    renderPage();
    await settle(0);
    await settle(300);
    const scopes = () => requested.filter((url) => url === `${BASE}/scope`).length;
    const before = scopes();
    refuseScope = true;
    fireEvent.click(screen.getByTestId('ms-usage-retry'));
    await settle(0);
    expect(scopes() - before).toBe(1);
    fireEvent.click(screen.getByTestId('ms-usage-retry'));
    await settle(0);
    expect(scopes() - before).toBe(2);
  });

  it('a week read left while a day page is in flight asks for no further page', async () => {
    dayPages = 3;
    let release: () => void = () => undefined;
    const hold = new Promise<void>((resolve) => {
      release = resolve;
    });
    const real = mockGet.getMockImplementation() as typeof mockGet;
    mockGet.mockImplementation(async (url: string) => {
      const answer = await real(url);
      if (url.includes('cursor=p1')) await hold;
      return answer;
    });
    try {
      await open();
      fireEvent.click(screen.getByTestId('ms-usage-view-week'));
      await settle(300);
      const pages = () => requested.filter((url) => url.includes('limit=500')).length;
      expect(pages()).toBe(2);
      fireEvent.click(screen.getByTestId('ms-usage-view-agent'));
      await settle(0);
      release();
      await settle(0);
      await settle(300);
      expect(pages()).toBe(2);
    } finally {
      mockGet.mockImplementation(real);
    }
  });

  it('the price table reloads the report at once when it is saved, with no timer run', async () => {
    seenModels = [{ model: 'ollama/qwen3', calls: 4, price: null, pricing: 'unpriced' }];
    await open();
    await settle(0);
    fireEvent.click(screen.getByTestId('ms-prices-edit-ollama/qwen3'));
    const form = screen.getByTestId('ms-prices-form');
    fireEvent.change(within(form).getByLabelText('com_mindstone_prices_input'), {
      target: { value: '0' },
    });
    fireEvent.change(within(form).getByLabelText('com_mindstone_prices_output'), {
      target: { value: '0.5' },
    });
    fireEvent.change(within(form).getByLabelText('com_mindstone_prices_source'), {
      target: { value: 'our GPU cost' },
    });
    const before = summaries();
    fireEvent.click(screen.getByTestId('ms-prices-save'));
    await settle(0);
    expect(request.put).toHaveBeenCalledTimes(1);
    expect(summaries() - before).toBe(1);
  });

  it('a price save that finishes after another view was chosen reads the view on screen', async () => {
    seenModels = [{ model: 'ollama/qwen3', calls: 4, price: null, pricing: 'unpriced' }];
    await open();
    fireEvent.click(screen.getByTestId('ms-prices-edit-ollama/qwen3'));
    const form = screen.getByTestId('ms-prices-form');
    for (const [label, value] of [
      ['com_mindstone_prices_input', '0'],
      ['com_mindstone_prices_output', '0.5'],
      ['com_mindstone_prices_source', 'our GPU cost'],
    ])
      fireEvent.change(within(form).getByLabelText(label), { target: { value } });
    let release: () => void = () => undefined;
    request.put.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          release = () => resolve({ ok: true });
        }),
    );
    fireEvent.click(screen.getByTestId('ms-prices-save'));
    await settle(0);
    fireEvent.click(screen.getByTestId('ms-usage-view-agent'));
    await settle(400);
    release();
    await settle(0);
    expect(requested[requested.length - 1]).toContain('groupBy=agent');
    expect(screen.queryByTestId('ms-usage-empty')).not.toBeInTheDocument();
  });
});

describe('Try again, load more and the banner', () => {
  beforeEach(() => {
    scope = 'all';
  });

  it('Try again after a refused scope read never reads the view that was left', async () => {
    scope = 'own';
    refuseScope = true;
    renderPage();
    await screen.findByTestId('ms-usage-error');
    let release: () => void = () => undefined;
    holdScope = new Promise<void>((resolve) => {
      release = resolve;
    });
    fireEvent.click(screen.getByTestId('ms-usage-retry'));
    fireEvent.click(screen.getByTestId('ms-usage-view-agent'));
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 400));
    });
    await act(async () => {
      release();
    });
    expect(await screen.findByTestId('ms-usage-none')).toBeInTheDocument();
    expect(screen.queryByTestId('ms-usage-empty')).not.toBeInTheDocument();
    expect(requested[requested.length - 1]).toContain('groupBy=agent');
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 100));
    });
    // One read for the view on screen: Try again added none for the view it was clicked in.
    expect(requested.filter((url) => url.includes('groupBy=agent'))).toHaveLength(1);
  });

  it('Load more that is refused shows the banner, and the next one that is answered clears it', async () => {
    pagedModel = true;
    refuseMore = true;
    renderPage();
    await screen.findByTestId('ms-usage-groups');
    fireEvent.click(screen.getByTestId('ms-usage-view-model'));
    const more = await screen.findByText('com_mindstone_usage_more');
    fireEvent.click(more);
    expect(await screen.findByTestId('ms-usage-error')).toHaveTextContent(
      'com_mindstone_usage_rate_limited',
    );
    expect(screen.getByRole('button', { name: 'm1' })).toBeInTheDocument();
    fireEvent.click(screen.getByText('com_mindstone_usage_more'));
    expect(await screen.findByRole('button', { name: 'm2' })).toBeInTheDocument();
    expect(screen.queryByTestId('ms-usage-error')).not.toBeInTheDocument();
  });

  it('Week, Month, Week in quick turn share one pace: 5 page starts in any second', async () => {
    limitOn = true;
    dayPages = 11;
    renderPage();
    await screen.findByTestId('ms-usage-groups');
    fireEvent.change(screen.getByTestId('ms-usage-range'), { target: { value: 'all' } });
    for (const view of ['week', 'month', 'week']) {
      fireEvent.click(screen.getByTestId(`ms-usage-view-${view}`));
      await new Promise((resolve) => setTimeout(resolve, 350));
    }
    await waitFor(
      () =>
        expect(requested.filter((url) => url.includes('limit=500')).length).toBeGreaterThanOrEqual(
          11,
        ),
      { timeout: 10000 },
    );
    const starts = startedAt[`${BASE}/summary`].filter((_, i) =>
      requested.filter((url) => url.includes('/summary'))[i]?.includes('limit=500'),
    );
    for (let i = 5; i < starts.length; i += 1) {
      // The mock records a start a few microtasks after the page's own log does, so a gap can read
      // 999: the exact 1000 ms boundary is pinned in usageReportPace.spec.ts.
      expect(starts[i] - starts[i - 5]).toBeGreaterThanOrEqual(990);
    }
    expect(screen.queryByTestId('ms-usage-error')).not.toBeInTheDocument();
  }, 20000);

  it('leaving the page ends a read that is paging: no more pages are asked for', async () => {
    dayPages = 11;
    const view = renderPage();
    await screen.findByTestId('ms-usage-groups');
    fireEvent.click(screen.getByTestId('ms-usage-view-week'));
    await waitFor(() =>
      expect(requested.filter((url) => url.includes('limit=500')).length).toBeGreaterThanOrEqual(5),
    );
    view.unmount();
    const after = requested.length;
    await new Promise((resolve) => setTimeout(resolve, 2200));
    expect(requested.length - after).toBe(0);
  }, 15000);

  it('leaving the page while a second read waits for its first page slot asks for no page at all', async () => {
    dayPages = 11;
    renderPage();
    await screen.findByTestId('ms-usage-groups');
    fireEvent.change(screen.getByTestId('ms-usage-range'), { target: { value: 'all' } });
    fireEvent.click(screen.getByTestId('ms-usage-view-week'));
    await waitFor(() =>
      expect(requested.filter((url) => url.includes('limit=500')).length).toBeGreaterThanOrEqual(5),
    );
    // The five slots of this second are used; the Month read waits for its first page.
    fireEvent.click(screen.getByTestId('ms-usage-view-month'));
    await new Promise((resolve) => setTimeout(resolve, 350));
    cleanup();
    const after = requested.length;
    await new Promise((resolve) => setTimeout(resolve, 1800));
    expect(requested.length - after).toBe(0);
  }, 15000);

  it('a read left for another view while it waits for its first page slot asks for no page', async () => {
    dayPages = 11;
    renderPage();
    await screen.findByTestId('ms-usage-groups');
    fireEvent.change(screen.getByTestId('ms-usage-range'), { target: { value: 'all' } });
    fireEvent.click(screen.getByTestId('ms-usage-view-week'));
    await waitFor(() =>
      expect(requested.filter((url) => url.includes('limit=500')).length).toBeGreaterThanOrEqual(5),
    );
    fireEvent.click(screen.getByTestId('ms-usage-view-month'));
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 350));
    });
    const pagesBefore = requested.filter((url) => url.includes('limit=500')).length;
    fireEvent.click(screen.getByTestId('ms-usage-view-agent'));
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 1800));
    });
    expect(requested.filter((url) => url.includes('limit=500')).length).toBe(pagesBefore);
    expect(await screen.findByTestId('ms-usage-none')).toBeInTheDocument();
  }, 15000);

  it('a refused scope read does not put "no data" beside its banner', async () => {
    refuseScope = true;
    emptyReport = true;
    renderPage();
    await screen.findByTestId('ms-usage-error');
    await new Promise((resolve) => setTimeout(resolve, 400));
    expect(requested.some((url) => url.includes('/summary'))).toBe(true);
    expect(screen.queryByTestId('ms-usage-empty')).not.toBeInTheDocument();
  });

  it("a refused scope read and a rows failure of another kind: the banner gives the rows' own words", async () => {
    refuseScope = true;
    failAgents = true;
    renderPage();
    await screen.findByTestId('ms-usage-error');
    fireEvent.click(screen.getByTestId('ms-usage-view-agent'));
    await waitFor(() =>
      expect(screen.getByTestId('ms-usage-error')).toHaveTextContent('the gateway is down'),
    );
  });
});

describe('exports', () => {
  const { request } = jest.requireMock('librechat-data-provider') as {
    request: { getResponse: jest.Mock };
  };
  beforeEach(() => {
    scope = 'all';
    request.getResponse.mockReset();
    request.getResponse.mockResolvedValue({
      data: new Blob(['x']),
      headers: { 'x-mindstone-usage-rows': '9' },
    });
    URL.createObjectURL = jest.fn(() => 'blob:report');
    URL.revokeObjectURL = jest.fn();
  });

  it.each([
    ['docx', 'ms-usage-export-docx'],
    ['pdf', 'ms-usage-export-pdf'],
  ])('the report as %s, grouped as the page is: weeks too', async (format, testId) => {
    renderPage();
    await screen.findByTestId('ms-usage-groups');
    fireEvent.click(screen.getByTestId('ms-usage-view-week'));
    fireEvent.click(screen.getByTestId(testId));
    await waitFor(() => expect(request.getResponse).toHaveBeenCalledTimes(1));
    const [url, options] = request.getResponse.mock.calls[0];
    const parsed = new URL(url, 'http://x');
    expect(parsed.pathname).toBe(`${BASE}/export.${format}`);
    expect(parsed.searchParams.get('groupBy')).toBe('week');
    expect(options).toEqual({ responseType: 'blob' });
    expect(await screen.findByText('com_mindstone_usage_report_done')).toBeInTheDocument();
  });

  it('names each download for its format, and lets go of its object URL', async () => {
    jest.useFakeTimers({ doNotFake: ['nextTick', 'queueMicrotask'] });
    const names: string[] = [];
    // How many object URLs had been let go when each link was clicked: none before its own click.
    const revokedAtClick: number[] = [];
    const revokedJustAfter: number[] = [];
    const click = jest.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (
      this: HTMLAnchorElement,
    ) {
      names.push(this.download);
      revokedAtClick.push((URL.revokeObjectURL as jest.Mock).mock.calls.length);
      // After the download code's synchronous rest, before any timer: a URL let go at once shows here.
      queueMicrotask(() =>
        revokedJustAfter.push((URL.revokeObjectURL as jest.Mock).mock.calls.length),
      );
    });
    try {
      renderPage();
      await screen.findByTestId('ms-usage-groups');
      for (const id of ['ms-usage-export-docx', 'ms-usage-export-pdf']) {
        fireEvent.click(screen.getByTestId(id));
        await waitFor(() => expect(names).toHaveLength(id.endsWith('docx') ? 1 : 2));
      }
      jest.runOnlyPendingTimers();
      expect(names[0]).toMatch(/^mindstone-usage-report-\d{4}-\d{2}-\d{2}\.docx$/);
      expect(names[1]).toMatch(/^mindstone-usage-report-\d{4}-\d{2}-\d{2}\.pdf$/);
      expect(revokedAtClick).toEqual([0, 1]);
      expect(revokedJustAfter).toEqual([0, 1]);
      expect(URL.revokeObjectURL).toHaveBeenCalledTimes(2);
      expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:report');
    } finally {
      click.mockRestore();
      jest.useRealTimers();
    }
  });

  it('a report refused with no words of its own says the report failed', async () => {
    request.getResponse.mockRejectedValueOnce({
      response: {
        status: 502,
        data: new Blob(['<html>bad gateway</html>'], { type: 'text/html' }),
      },
    });
    renderPage();
    await screen.findByTestId('ms-usage-groups');
    fireEvent.click(screen.getByTestId('ms-usage-export-pdf'));
    expect(await screen.findByText('com_mindstone_usage_report_failed')).toBeInTheDocument();
  });

  it.each(['csv', 'docx', 'pdf'])(
    'a %s export refused by the rate limit says so, as an alert, with no file made',
    async (format) => {
      request.getResponse.mockRejectedValueOnce({
        response: {
          status: 429,
          data: new Blob([JSON.stringify({ ok: false, error: RATE_WORDS, code: 'rate_limited' })], {
            type: 'application/json',
          }),
        },
      });
      renderPage();
      await screen.findByTestId('ms-usage-groups');
      fireEvent.click(
        format === 'csv'
          ? screen.getByText('com_mindstone_usage_export_csv')
          : screen.getByTestId(`ms-usage-export-${format}`),
      );
      const note = await screen.findByTestId('ms-usage-export-note');
      expect(note).toHaveTextContent('com_mindstone_usage_rate_limited');
      expect(note).toHaveAttribute('role', 'alert');
      expect(URL.createObjectURL).not.toHaveBeenCalled();
    },
  );

  it('a CSV refused with a 429 that has no JSON body still says the rate limit', async () => {
    request.getResponse.mockRejectedValueOnce({
      response: { status: 429, data: new Blob(['Too Many Requests'], { type: 'text/plain' }) },
    });
    renderPage();
    await screen.findByTestId('ms-usage-groups');
    fireEvent.click(screen.getByText('com_mindstone_usage_export_csv'));
    expect(await screen.findByTestId('ms-usage-export-note')).toHaveTextContent(
      'com_mindstone_usage_rate_limited',
    );
  });

  it('the page driven past the limit: a view change and a run of exports in one second say the limit in both places', async () => {
    limitOn = true;
    request.getResponse.mockImplementation(async () => {
      try {
        hit();
      } catch (error) {
        const failed = error as { response: { status: number; data: unknown } };
        throw {
          response: {
            status: failed.response.status,
            data: new Blob([JSON.stringify(failed.response.data)], { type: 'application/json' }),
          },
        };
      }
      return { data: new Blob(['x']), headers: {} };
    });
    renderPage();
    await screen.findByTestId('ms-usage-groups');
    // Page open used 3 of the 10 in the second; eight exports use the rest, and the next is refused.
    for (let i = 0; i < 9; i += 1)
      fireEvent.click(screen.getByText('com_mindstone_usage_export_csv'));
    fireEvent.click(screen.getByTestId('ms-usage-view-agent'));
    // The export that was refused says the limit, as an alert.
    await waitFor(() =>
      expect(screen.getByTestId('ms-usage-export-note')).toHaveTextContent(
        'com_mindstone_usage_rate_limited',
      ),
    );
    expect(screen.getByTestId('ms-usage-export-note')).toHaveAttribute('role', 'alert');
    // The view change that was refused says the limit, and is never "no data".
    expect(await screen.findByTestId('ms-usage-error')).toHaveTextContent(
      'com_mindstone_usage_rate_limited',
    );
    expect(screen.queryByTestId('ms-usage-empty')).not.toBeInTheDocument();
  });

  it('the CSV still takes no week grouping: one line per call', async () => {
    renderPage();
    await screen.findByTestId('ms-usage-groups');
    fireEvent.click(screen.getByTestId('ms-usage-view-week'));
    fireEvent.click(screen.getByText('com_mindstone_usage_export_csv'));
    await waitFor(() => expect(request.getResponse).toHaveBeenCalledTimes(1));
    const parsed = new URL(request.getResponse.mock.calls[0][0], 'http://x');
    expect(parsed.pathname).toBe(`${BASE}/export.csv`);
    expect(parsed.searchParams.get('groupBy')).toBeNull();
  });

  it("a cut-short report says so, and a refused one shows the gateway's words", async () => {
    request.getResponse.mockResolvedValueOnce({
      data: new Blob(['x']),
      headers: { 'x-mindstone-usage-truncated': 'true' },
    });
    renderPage();
    await screen.findByTestId('ms-usage-groups');
    fireEvent.click(screen.getByTestId('ms-usage-export-pdf'));
    expect(await screen.findByText('com_mindstone_usage_report_truncated')).toBeInTheDocument();
    request.getResponse.mockRejectedValueOnce({
      // Asked for as a blob, the refusal's JSON arrives as a blob.
      response: {
        status: 400,
        data: new Blob([JSON.stringify({ ok: false, error: 'groupBy is one of day, week' })], {
          type: 'application/json',
        }),
      },
    });
    fireEvent.click(screen.getByTestId('ms-usage-export-docx'));
    expect(await screen.findByText('groupBy is one of day, week')).toBeInTheDocument();
  });
});
