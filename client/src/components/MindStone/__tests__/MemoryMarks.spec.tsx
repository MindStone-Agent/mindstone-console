/**
 * "Memories in this chat" (console #432), against stand-ins for the two proxies' routes, in the English the page ships
 * with: which route a chat uses (none for a User on MindStone's own agents), what the list shows (titles, how and when,
 * never an id), the two marks and their answers (counted, already counted, each failure), the line about the cap, the
 * sending state, when the list is read, and that an Admin's answer shows its count and a User's never does.
 * scripts/mindstone-memory-marks-panel-mutation.mjs breaks each rule in the code and checks the test named for it fails.
 */
import { existsSync, readFileSync } from 'fs';
import { dirname, join, resolve } from 'path';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import MemoryMarksPanel, { MemoryMarks } from '../MemoryMarks';
import { markRoute } from '../memoryMarks';
import type { MarkRoute } from '../memoryMarks';
import english from '~/locales/en/translation.json';

const strings = english as Record<string, string>;
const text = (key: string, value?: string) =>
  (strings[key] ?? key).replace(/\{\{0\}\}/g, value ?? '');

jest.mock('~/hooks', () => {
  const table = jest.requireActual('~/locales/en/translation.json') as Record<string, string>;
  return {
    useLocalize: () => (key: string, values?: Record<string, string>) =>
      (table[key] ?? key).replace(/\{\{(\d+)\}\}/g, (_m: string, i: string) => values?.[i] ?? ''),
  };
});

let mockUser: { role: string } | null = null;
jest.mock('~/hooks/AuthContext', () => ({
  useAuthContext: () => ({ user: mockUser }),
}));

type Reply = { status?: number; data?: unknown; network?: boolean };
/** Each GET url's answer; a missing url is a 404. */
let lists: Record<string, Reply>;
/** The answers the next POSTs get, in order; after them, an applied mark with hits 1. */
let marks: Reply[];
/** Requests for these urls wait until released. */
const held = new Map<string, () => void>();
let holdUrls: Set<string>;
const hold = (url: string) => new Promise<void>((done) => held.set(url, done));
const fail = (reply: Reply) =>
  reply.network
    ? new Error('Network Error')
    : { response: { status: reply.status, data: reply.data } };

const mockGet = jest.fn(async (url: string) => {
  if (holdUrls.has(url)) await hold(url);
  const reply = lists[url] ?? { status: 404, data: { ok: false, error: 'not found' } };
  if (reply.network || (reply.status ?? 200) >= 400) throw fail(reply);
  return reply.data;
});
const mockPost = jest.fn(async (url: string, _body: unknown) => {
  if (holdUrls.has(url)) await hold(url);
  const reply = marks.shift() ?? { data: applied('helped', { hits: 1 }) };
  if (reply.network || (reply.status ?? 200) >= 400) throw fail(reply);
  return reply.data;
});
jest.mock('librechat-data-provider', () => ({
  ...jest.requireActual('librechat-data-provider'),
  request: {
    get: (url: string) => mockGet(url),
    post: (url: string, body: unknown) => mockPost(url, body),
  },
}));

const C1 = '0b6f3c8e-2a41-4c7e-9d3b-5f1e2a7c9d01';
const C2 = '0b6f3c8e-2a41-4c7e-9d3b-5f1e2a7c9d02';
const OWN = 'memory:memory/heron-bell.md';
const SHARED = 'memory:memory/shared-workshop.md';
const UNTITLED = 'transcript:YWJj.jsonl:e1';
const HOUR_AGO = () => new Date(Date.now() - 3_600_000).toISOString();

function applied(outcome: 'helped' | 'prevented', weights: Record<string, unknown>) {
  return { ok: true, memoryId: OWN, outcome, result: 'applied', weights };
}
function capped(outcome: 'helped' | 'prevented', weights: Record<string, unknown>) {
  return { ...applied(outcome, weights), result: 'capped' };
}

const ADMIN_ROUTE = markRoute({
  conversationId: C1,
  endpoint: 'MindStone',
  model: 'mindstone/default',
  isAdmin: true,
}) as MarkRoute;
const USER_ROUTE = markRoute({
  conversationId: C1,
  endpoint: 'MindStone',
  model: 'mindstone/ua-abc123',
  isAdmin: false,
}) as MarkRoute;

function listed(...memories: Array<Record<string, unknown>>) {
  return { data: { ok: true, conversationId: C1, memories } };
}
const BELL = { memoryId: OWN, title: 'Heron bell tower', how: ['injected'], canMark: true };
const WORKSHOP = {
  memoryId: SHARED,
  title: 'Workshop key',
  how: ['searched', 'read'],
  canMark: true,
};

beforeEach(() => {
  mockUser = { role: 'ADMIN' };
  lists = {
    [ADMIN_ROUTE.list]: listed({ ...BELL, lastAt: HOUR_AGO() }, WORKSHOP),
    [USER_ROUTE.list]: listed({ ...BELL, lastAt: HOUR_AGO() }, WORKSHOP),
  };
  marks = [];
  holdUrls = new Set();
  held.clear();
  mockGet.mockClear();
  mockPost.mockClear();
});

/** Renders the panel for one route and opens it once the list is shown. */
async function openPanel(route: MarkRoute = ADMIN_ROUTE, conversationId = C1) {
  const view = render(
    <MemoryMarks conversationId={conversationId} route={route} isSubmitting={false} />,
  );
  fireEvent.click(await screen.findByTestId('ms-marks-toggle'));
  return view;
}
const row = (title: string) =>
  screen
    .getAllByTestId('ms-marks-row')
    .find((li) => li.textContent?.includes(title)) as HTMLElement;
const click = (title: string, outcome: 'helped' | 'prevented') =>
  fireEvent.click(within(row(title)).getByTestId(`ms-marks-${outcome}`));

it('every key it uses is in the English translations', () => {
  for (const file of ['../MemoryMarks.tsx', '../memoryMarks.ts']) {
    const source = readFileSync(join(__dirname, file), 'utf8');
    for (const key of new Set(source.match(/com_mindstone_[a-z0-9_]+/g))) {
      expect([file, key, key in strings]).toEqual([file, key, true]);
    }
  }
});

describe('the memories panel', () => {
  it("C1 route choice: a User agent's own route for its owner, the Admin pages' for an Admin on MindStone's agents, and nothing for a User there", async () => {
    const cases: Array<[string, string, string, string | undefined]> = [
      ['USER', 'MindStone', 'mindstone/ua-abc123', USER_ROUTE.list],
      ['ADMIN', 'MindStone', 'mindstone/ua-abc123', USER_ROUTE.list],
      ['ADMIN', 'MindStone', 'mindstone/default', ADMIN_ROUTE.list],
      [
        'ADMIN',
        'MindStone',
        'mindstone/analyst',
        `/api/mindstone/admin/conversations/${C1}/memories`,
      ],
      ['USER', 'MindStone', 'mindstone/default', undefined],
      ['USER', 'MindStone', 'mindstone/analyst', undefined],
      ['ADMIN', 'openAI', 'gpt-4o', undefined],
      ['ADMIN', 'MindStone', 'mindstone/title', undefined],
    ];
    for (const [role, endpoint, model, url] of cases) {
      mockUser = { role };
      mockGet.mockClear();
      const { container, unmount } = render(
        <MemoryMarksPanel
          conversationId={C1}
          endpoint={endpoint}
          model={model}
          isSubmitting={false}
        />,
      );
      if (url) {
        await screen.findByTestId('ms-marks');
        expect([role, model, mockGet.mock.calls.map(([u]) => u)]).toEqual([role, model, [url]]);
      } else {
        await act(async () => undefined);
        expect([role, model, mockGet.mock.calls.length]).toEqual([role, model, 0]);
        expect(container).toBeEmptyDOMElement();
      }
      unmount();
    }
    expect(USER_ROUTE.mark).toBe('/api/mindstone/agents/ua-abc123/memory/feedback');
    expect(ADMIN_ROUTE.mark).toBe('/api/mindstone/admin/memory/feedback');
    // The conversation id is encoded in the path.
    expect(
      markRoute({
        conversationId: 'a/b?c',
        endpoint: 'MindStone',
        model: 'mindstone/default',
        isAdmin: true,
      })?.list,
    ).toBe('/api/mindstone/admin/conversations/a%2Fb%3Fc/memories');
  });

  it('C2 list: each title, how and when it came up, in the order given, a title-less memory named as such, and never an id; nothing when the list is empty or the read fails', async () => {
    lists[ADMIN_ROUTE.list] = listed(
      { ...BELL, lastAt: HOUR_AGO() },
      { memoryId: UNTITLED, how: ['read'], lastAt: HOUR_AGO() },
      WORKSHOP,
    );
    const { container, unmount } = await openPanel();
    expect(screen.getByTestId('ms-marks-count')).toHaveTextContent('(3)');
    const titles = screen.getAllByTestId('ms-marks-title').map((p) => p.textContent);
    expect(titles).toEqual([
      'Heron bell tower',
      text('com_mindstone_marks_untitled'),
      'Workshop key',
    ]);
    const metas = screen.getAllByTestId('ms-marks-meta').map((p) => p.textContent);
    expect(metas[0]).toBe(`${text('com_mindstone_marks_how_injected')} · 1 hour ago`);
    expect(metas[2]).toBe(
      `${text('com_mindstone_marks_how_searched')}, ${text('com_mindstone_marks_how_read')}`,
    );
    for (const id of [OWN, SHARED, UNTITLED, 'heron-bell', 'YWJj']) {
      expect([id, container.innerHTML.includes(id)]).toEqual([id, false]);
    }
    unmount();
    const failures: Reply[] = [
      { data: { ok: true, memories: [] } },
      { status: 404, data: { ok: false, error: 'unknown MindStone admin endpoint' } },
      { status: 403, data: { message: 'Forbidden' } },
      { status: 502, data: { ok: false } },
      { network: true },
    ];
    for (const reply of failures) {
      lists[ADMIN_ROUTE.list] = reply;
      mockGet.mockClear();
      const view = render(
        <MemoryMarks conversationId={C1} route={ADMIN_ROUTE} isSubmitting={false} />,
      );
      await waitFor(() => expect(mockGet).toHaveBeenCalledTimes(1));
      await act(async () => undefined);
      expect([reply.status ?? 'empty', view.container.innerHTML]).toEqual([
        reply.status ?? 'empty',
        '',
      ]);
      view.unmount();
    }
  });

  it('C3 This helped: the mark sends exactly the memory, the conversation and helped, and an Admin sees the times-used count from the answer', async () => {
    marks = [{ data: applied('helped', { hits: 3, prevented: 0 }) }];
    await openPanel();
    click('Heron bell tower', 'helped');
    await waitFor(() =>
      expect(within(row('Heron bell tower')).getByTestId('ms-marks-counted')).toHaveTextContent(
        text('com_mindstone_marks_counted_hits', '3'),
      ),
    );
    expect(mockPost.mock.calls).toEqual([
      [ADMIN_ROUTE.mark, { memoryId: OWN, conversationId: C1, outcome: 'helped' }],
    ]);
  });

  it('C4 This prevented a mistake: the mark sends prevented, and an Admin sees the prevented count from the answer', async () => {
    marks = [{ data: applied('prevented', { hits: 5, prevented: 2 }) }];
    await openPanel();
    click('Workshop key', 'prevented');
    await waitFor(() =>
      expect(within(row('Workshop key')).getByTestId('ms-marks-counted')).toHaveTextContent(
        text('com_mindstone_marks_counted_prevented', '2'),
      ),
    );
    expect(mockPost.mock.calls).toEqual([
      [ADMIN_ROUTE.mark, { memoryId: SHARED, conversationId: C1, outcome: 'prevented' }],
    ]);
    expect(row('Workshop key').textContent).not.toContain('5');
  });

  it('C5 already counted: a capped answer says so and keeps the count line, and another click still sends', async () => {
    marks = [
      { data: applied('helped', { hits: 1 }) },
      { data: capped('helped', { hits: 1 }) },
      { data: capped('helped', { hits: 1 }) },
    ];
    await openPanel();
    const counted = () => within(row('Heron bell tower')).getByTestId('ms-marks-counted');
    const note = () => within(row('Heron bell tower')).getByTestId('ms-marks-capped');
    click('Heron bell tower', 'helped');
    await waitFor(() =>
      expect(counted()).toHaveTextContent(text('com_mindstone_marks_counted_hits', '1')),
    );
    expect(note()).toHaveTextContent('');
    click('Heron bell tower', 'helped');
    await waitFor(() => expect(note()).toHaveTextContent(text('com_mindstone_marks_capped')));
    expect(counted()).toHaveTextContent(text('com_mindstone_marks_counted_hits', '1'));
    click('Heron bell tower', 'helped');
    await waitFor(() => expect(mockPost).toHaveBeenCalledTimes(3));
    await waitFor(() =>
      expect(within(row('Heron bell tower')).getByTestId('ms-marks-helped')).not.toHaveAttribute(
        'aria-disabled',
      ),
    );
    expect(note()).toHaveTextContent(text('com_mindstone_marks_capped'));
  });

  it('C6 failures: each says why in an alert, and the buttons work again', async () => {
    const cases: Array<[Reply, string]> = [
      [
        {
          status: 404,
          data: { ok: false, code: 'memory_not_found', error: 'no memory you can mark' },
        },
        'com_mindstone_marks_gone',
      ],
      [{ status: 429, data: { ok: false, code: 'rate_limited' } }, 'com_mindstone_marks_busy'],
      [{ status: 502, data: { ok: false } }, 'com_mindstone_marks_failed'],
      [
        { status: 404, data: { ok: false, code: 'conversation_not_found' } },
        'com_mindstone_marks_failed',
      ],
      [{ network: true }, 'com_mindstone_marks_failed'],
      [{ data: { ok: true } }, 'com_mindstone_marks_failed'],
    ];
    await openPanel();
    for (const [reply, key] of cases) {
      marks = [reply];
      click('Heron bell tower', 'prevented');
      await waitFor(() =>
        expect(within(row('Heron bell tower')).getByRole('alert')).toHaveTextContent(text(key)),
      );
      for (const outcome of ['helped', 'prevented']) {
        expect(
          within(row('Heron bell tower')).getByTestId(`ms-marks-${outcome}`),
        ).not.toHaveAttribute('aria-disabled');
      }
      expect(within(row('Heron bell tower')).getByTestId('ms-marks-counted')).toHaveTextContent('');
    }
    // A mark that then counts takes the alert away.
    marks = [{ data: applied('helped', { hits: 4 }) }];
    click('Heron bell tower', 'helped');
    await waitFor(() =>
      expect(within(row('Heron bell tower')).getByRole('alert')).toHaveTextContent(''),
    );
  });

  it('C15 a mark refused for permission (403) says so plainly, with no hint to try again', async () => {
    marks = [{ status: 403, data: { message: 'Forbidden' } }];
    await openPanel();
    click('Heron bell tower', 'helped');
    const alert = () => within(row('Heron bell tower')).getByRole('alert');
    await waitFor(() =>
      expect(alert()).toHaveTextContent("You don't have permission to mark memories."),
    );
    expect(alert().textContent).toBe(text('com_mindstone_marks_forbidden'));
    expect(alert().textContent).not.toMatch(/try again/i);
    expect(within(row('Heron bell tower')).getByTestId('ms-marks-counted')).toHaveTextContent('');
  });

  it("C7 sending: both of the row's buttons are disabled, and a second click sends nothing until the answer comes", async () => {
    await openPanel();
    holdUrls = new Set([ADMIN_ROUTE.mark]);
    const bell = row('Heron bell tower');
    const helped = within(bell).getByTestId('ms-marks-helped');
    const prevented = within(bell).getByTestId('ms-marks-prevented');
    helped.focus();
    fireEvent.click(helped);
    fireEvent.click(helped);
    await waitFor(() => expect(helped).toHaveAttribute('aria-disabled', 'true'));
    expect(prevented).toHaveAttribute('aria-disabled', 'true');
    expect(bell).toHaveAttribute('aria-busy', 'true');
    fireEvent.click(helped);
    fireEvent.click(prevented);
    expect(mockPost).toHaveBeenCalledTimes(1);
    // The clicked button keeps focus while its mark is on its way.
    expect(document.activeElement).toBe(helped);
    // The other row is not held back.
    expect(within(row('Workshop key')).getByTestId('ms-marks-helped')).not.toHaveAttribute(
      'aria-disabled',
    );
    await act(async () => held.get(ADMIN_ROUTE.mark)?.());
    await waitFor(() => expect(helped).not.toHaveAttribute('aria-disabled'));
    expect(prevented).not.toHaveAttribute('aria-disabled');
    expect(mockPost).toHaveBeenCalledTimes(1);
  });

  it('C8 the cap line is shown whenever the panel is open', async () => {
    await openPanel();
    expect(screen.getByTestId('ms-marks-cap')).toHaveTextContent(text('com_mindstone_marks_cap'));
    expect(text('com_mindstone_marks_cap')).toContain(
      'once as "This helped" and once as "This prevented a mistake"',
    );
    // The gateway counts its day in UTC, and the line says so.
    expect(screen.getByTestId('ms-marks-cap')).toHaveTextContent('The day is counted in UTC');
    fireEvent.click(screen.getByTestId('ms-marks-toggle'));
    expect(screen.queryByTestId('ms-marks-cap')).toBeNull();
    fireEvent.click(screen.getByTestId('ms-marks-toggle'));
    expect(screen.getByTestId('ms-marks-cap')).toBeVisible();
  });

  it('C9 accessibility: a labelled section, a toggle that says what it controls, each memory a group named by its title, a status line, and a title with markup shown as text', async () => {
    const markup = '<img src=x onerror="window.__marks=1">Bell';
    lists[ADMIN_ROUTE.list] = listed({ ...BELL, title: markup });
    render(<MemoryMarks conversationId={C1} route={ADMIN_ROUTE} isSubmitting={false} />);
    const section = await screen.findByRole('region', { name: text('com_mindstone_marks_title') });
    const toggle = within(section).getByRole('button', { name: /Memories in this chat/ });
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByTestId('ms-marks-list')).toBeNull();
    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute('aria-expanded', 'true');
    expect(document.getElementById(toggle.getAttribute('aria-controls') ?? '')).toBe(
      screen.getByTestId('ms-marks-list'),
    );
    const group = screen.getByRole('group', { name: markup });
    expect(
      within(group).getByRole('button', { name: text('com_mindstone_marks_helped') }),
    ).toBeInTheDocument();
    expect(
      within(group).getByRole('button', { name: text('com_mindstone_marks_prevented') }),
    ).toBeInTheDocument();
    expect(within(row('Bell')).getByRole('status')).toBeInTheDocument();
    expect(screen.getByTestId('ms-marks-title').textContent).toBe(markup);
    expect(section.querySelector('img')).toBeNull();
    expect((window as unknown as { __marks?: number }).__marks).toBeUndefined();
  });

  it("C10 read timing: after the messages load and again when a reply finishes, never while one streams; another conversation's list is never shown", async () => {
    const { rerender } = render(
      <MemoryMarks
        conversationId={C1}
        route={ADMIN_ROUTE}
        isSubmitting={false}
        messagesLoaded={false}
      />,
    );
    await act(async () => undefined);
    expect(mockGet).not.toHaveBeenCalled();
    rerender(<MemoryMarks conversationId={C1} route={ADMIN_ROUTE} isSubmitting={false} />);
    await screen.findByTestId('ms-marks');
    expect(mockGet).toHaveBeenCalledTimes(1);
    rerender(<MemoryMarks conversationId={C1} route={ADMIN_ROUTE} isSubmitting />);
    await act(async () => undefined);
    expect(mockGet).toHaveBeenCalledTimes(1);
    rerender(<MemoryMarks conversationId={C1} route={ADMIN_ROUTE} isSubmitting={false} />);
    await waitFor(() => expect(mockGet).toHaveBeenCalledTimes(2));
    // Another conversation: its read is held, and the last one's list is not shown meanwhile.
    const route2 = markRoute({
      conversationId: C2,
      endpoint: 'MindStone',
      model: 'mindstone/default',
      isAdmin: true,
    }) as MarkRoute;
    lists[route2.list] = listed({
      memoryId: 'memory:memory/other.md',
      title: 'Osprey nest',
      how: ['read'],
    });
    holdUrls = new Set([route2.list]);
    rerender(<MemoryMarks conversationId={C2} route={route2} isSubmitting={false} />);
    expect(screen.queryByTestId('ms-marks')).toBeNull();
    await act(async () => held.get(route2.list)?.());
    fireEvent.click(await screen.findByTestId('ms-marks-toggle'));
    expect(screen.getAllByTestId('ms-marks-title').map((p) => p.textContent)).toEqual([
      'Osprey nest',
    ]);
  });

  it('C11 no panel and no read on a new or pending conversation, and none on a shared link: the share page never loads the chat view or the panel', async () => {
    for (const conversationId of ['new', 'PENDING', '', null, undefined]) {
      expect(
        markRoute({
          conversationId,
          endpoint: 'MindStone',
          model: 'mindstone/default',
          isAdmin: true,
        }),
      ).toBeUndefined();
      const { container, unmount } = render(
        <MemoryMarksPanel
          conversationId={conversationId}
          endpoint="MindStone"
          model="mindstone/default"
          isSubmitting={false}
        />,
      );
      await act(async () => undefined);
      expect(container).toBeEmptyDOMElement();
      unmount();
    }
    expect(mockGet).not.toHaveBeenCalled();
    // The shared-link route (routes/index.tsx: share/:shareId) and every module it imports, followed through the
    // source: neither the chat view that mounts the panel nor the panel itself is among them.
    const src = resolve(__dirname, '../../..');
    const reached = importedFrom(join(src, 'routes/ShareRoute.tsx'), src);
    expect(reached.size).toBeGreaterThan(20);
    expect(reached.has(join(src, 'components/Share/ShareView.tsx'))).toBe(true);
    for (const file of ['components/Chat/ChatView.tsx', 'components/MindStone/MemoryMarks.tsx']) {
      expect([file, reached.has(join(src, file))]).toEqual([file, false]);
    }
    expect(readFileSync(join(src, 'routes/index.tsx'), 'utf8')).toMatch(
      /path: 'share\/:shareId',\s*element: <ShareRoute \/>/,
    );
  });

  it("C12 a User's mark shows no count, for own and shared memories alike, even when the answer carries weights", async () => {
    mockUser = { role: 'USER' };
    marks = [
      { data: applied('helped', { hits: 7, prevented: 4 }) },
      { data: applied('prevented', { hits: 8, prevented: 6 }) },
      { data: capped('helped', { hits: 9, prevented: 6 }) },
    ];
    await openPanel(USER_ROUTE);
    click('Heron bell tower', 'helped');
    await waitFor(() =>
      expect(within(row('Heron bell tower')).getByTestId('ms-marks-counted')).toHaveTextContent(
        text('com_mindstone_marks_counted'),
      ),
    );
    click('Workshop key', 'prevented');
    await waitFor(() =>
      expect(within(row('Workshop key')).getByTestId('ms-marks-counted')).toHaveTextContent(
        text('com_mindstone_marks_counted'),
      ),
    );
    click('Workshop key', 'helped');
    await waitFor(() =>
      expect(within(row('Workshop key')).getByTestId('ms-marks-capped')).toHaveTextContent(
        text('com_mindstone_marks_capped'),
      ),
    );
    const panel = screen.getByTestId('ms-marks-list').textContent ?? '';
    expect(panel).not.toMatch(/[4-9]/);
    expect(panel).not.toContain('Times used');
    expect(panel).not.toContain('Prevented a mistake:');
    expect(within(row('Heron bell tower')).getByTestId('ms-marks-counted').textContent).toBe(
      text('com_mindstone_marks_counted'),
    );
    expect(mockPost.mock.calls.map(([url]) => url)).toEqual([
      USER_ROUTE.mark,
      USER_ROUTE.mark,
      USER_ROUTE.mark,
    ]);
  });

  it("C13 an Admin's mark shows the count it moved, for each outcome", async () => {
    marks = [
      { data: applied('helped', { hits: 12, prevented: 3 }) },
      { data: applied('prevented', { hits: 12, prevented: 4 }) },
    ];
    await openPanel(ADMIN_ROUTE);
    click('Heron bell tower', 'helped');
    await waitFor(() =>
      expect(within(row('Heron bell tower')).getByTestId('ms-marks-counted').textContent).toBe(
        text('com_mindstone_marks_counted_hits', '12'),
      ),
    );
    click('Heron bell tower', 'prevented');
    await waitFor(() =>
      expect(within(row('Heron bell tower')).getByTestId('ms-marks-counted').textContent).toBe(
        text('com_mindstone_marks_counted_prevented', '4'),
      ),
    );
  });

  it("C14 from a mark's answer only whether it counted and its one count reach the page: no other weight, and no memory id", async () => {
    const secret = 'memory:memory/secret-answer-id.md';
    marks = [
      {
        data: {
          ok: true,
          memoryId: secret,
          outcome: 'helped',
          result: 'applied',
          weights: {
            hits: 3,
            prevented: 91,
            last_applied: '2026-07-04T05:06:07.000Z',
            critical: true,
            evergreen: true,
            half_life_days: 45,
            lastRecalled: {
              at: '2026-07-04T05:06:07.000Z',
              rank: 77,
              similarity: 0.66,
              score: 0.55,
            },
          },
        },
      },
    ];
    const { container } = await openPanel(ADMIN_ROUTE);
    click('Heron bell tower', 'helped');
    await waitFor(() =>
      expect(within(row('Heron bell tower')).getByTestId('ms-marks-counted')).toHaveTextContent(
        text('com_mindstone_marks_counted_hits', '3'),
      ),
    );
    // The page's text holds none of the other weights (the generated element ids aside, which hold digits).
    const shownText = container.textContent ?? '';
    for (const shown of ['91', '45', '77', '0.66', '0.55', '2026', 'important', 'long-lasting']) {
      expect([shown, shownText.includes(shown)]).toEqual([shown, false]);
    }
    // And no attribute or text anywhere holds the memory's id.
    for (const shown of ['secret-answer-id', secret, OWN, 'heron-bell']) {
      expect([shown, container.innerHTML.includes(shown)]).toEqual([shown, false]);
    }
  });
});

/**
 * Every source file under `src` that `entry` imports, directly or through others: static imports, re-exports,
 * dynamic imports and requires, following `~/` and relative paths (packages are left out).
 */
function importedFrom(entry: string, src: string): Set<string> {
  const seen = new Set<string>();
  const queue = [entry];
  const pattern =
    /(?:import|export)\s+(?:type\s+)?(?:[^'"]*?\sfrom\s+)?['"]([^'"]+)['"]|import\(\s*['"]([^'"]+)['"]\s*\)|require\(\s*['"]([^'"]+)['"]\s*\)/g;
  while (queue.length > 0) {
    const file = queue.pop() as string;
    if (seen.has(file)) continue;
    seen.add(file);
    const source = readFileSync(file, 'utf8');
    for (const match of source.matchAll(pattern)) {
      const spec = match[1] ?? match[2] ?? match[3] ?? '';
      let base: string | undefined;
      if (spec.startsWith('~/')) base = join(src, spec.slice(2));
      else if (spec.startsWith('.')) base = resolve(dirname(file), spec);
      if (!base) continue;
      const found = [
        base,
        ...['.tsx', '.ts', '.jsx', '.js'].map((ext) => `${base}${ext}`),
        ...['.tsx', '.ts', '.jsx', '.js'].map((ext) => join(base as string, `index${ext}`)),
      ].find((candidate) => /\.(tsx?|jsx?)$/.test(candidate) && existsSync(candidate));
      if (found) queue.push(found);
    }
  }
  return seen;
}
