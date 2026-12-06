/**
 * The usage page (MindStone-Agent #323) against a stand-in for the Console's usage route, which
 * answers in the gateway's shapes. What it must hold: a non-admin's page is "My usage" with no user
 * grouping and never sends a user filter; an admin's is "Usage" with one; an unpriced cost reads as
 * unpriced (never $0) with a note; weeks are rolled up from days; a chat opens to its turns.
 */
import { join } from 'path';
import { readFileSync } from 'fs';
import { MemoryRouter } from 'react-router-dom';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import english from '~/locales/en/translation.json';
import UsageView from '../UsageView';

jest.mock('~/hooks', () => ({
  useLocalize: () => (key: string, values?: Record<string, string>) =>
    values ? `${key}:${Object.values(values).join('|')}` : key,
}));

const BASE = '/api/mindstone-usage';
let scope: 'all' | 'own';
/** When set, the Chats summary waits for it: a slow answer, to catch rows left over from the last view. */
let holdChats: Promise<void> | null = null;
/** Set once a held Chats answer has been sent back. */
let chatsAnswered = false;
/** When set, the agent grouping fails. */
let failAgents = false;
const requested: string[] = [];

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
  if (url === `${BASE}/scope`) return { scope };
  // The price table's reads (admins only): no models priced.
  if (url === `${BASE}/models`) return { ok: true, models: [] };
  if (url === '/api/mindstone/admin/usage/prices') return { ok: true, prices: [], etag: '"e1"' };
  const parsed = new URL(url, 'http://x');
  if (parsed.pathname === `${BASE}/summary`) {
    const groupBy = parsed.searchParams.get('groupBy');
    const all = totals({
      calls: 5,
      totalTokens: 500,
      cost: 1.5,
      unpricedCalls: 2,
      pricing: 'partial',
    });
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
