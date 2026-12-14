/**
 * The conversation's plan above the message box (MindStone-Agent #342 item 3), against a stand-in for the
 * plan route: shown only when the conversation has one, read again when a reply finishes (never while one
 * is streaming, never polled), collapsible, and cleared with "Clear plan". A new conversation asks nothing.
 */
import { join } from 'path';
import { readFileSync } from 'fs';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import PlanCard, { planConversationId } from '../PlanCard';
import english from '~/locales/en/translation.json';

jest.mock('~/hooks', () => ({
  useLocalize: () => (key: string, values?: Record<string, string>) =>
    values ? `${key}:${Object.values(values).join('|')}` : key,
}));

type Item = { text: string; status: string };
let plans: Record<string, Item[]>;
let deleteFails: boolean;
let deleteGone: boolean;
/** Requests for these ids wait until released. */
const held = new Map<string, () => void>();
const hold = (id: string) => new Promise<void>((resolve) => held.set(id, resolve));
let holdIds: Set<string>;
let holdDelete: boolean;
const mockGet = jest.fn(async (url: string) => {
  const id = decodeURIComponent(url.replace('/api/mindstone-plan/conversations/', ''));
  if (holdIds.has(id)) await hold(id);
  const items = plans[id];
  if (!items)
    throw {
      response: { status: 404, data: { ok: false, error: 'no plan for that conversation' } },
    };
  return {
    ok: true,
    items,
    counts: { total: items.length, done: items.filter((i) => i.status === 'done').length },
  };
});
const mockDelete = jest.fn(async (url: string) => {
  if (deleteFails) throw { response: { status: 502, data: { ok: false } } };
  if (deleteGone)
    throw {
      response: { status: 404, data: { ok: false, error: 'no plan for that conversation' } },
    };
  if (holdDelete) await hold('delete');
  const id = decodeURIComponent(url.replace('/api/mindstone-plan/conversations/', ''));
  delete plans[id];
  return { ok: true, cleared: true };
});
jest.mock('librechat-data-provider', () => ({
  ...jest.requireActual('librechat-data-provider'),
  request: {
    get: (url: string) => mockGet(url),
    delete: (url: string) => mockDelete(url),
  },
}));

const three: Item[] = [
  { text: 'Write the agenda', status: 'done' },
  { text: 'Draft likely questions', status: 'in_progress' },
  { text: 'Summarize Q3', status: 'pending' },
];

beforeEach(() => {
  plans = { c1: three };
  deleteFails = false;
  deleteGone = false;
  holdIds = new Set();
  holdDelete = false;
  held.clear();
  mockGet.mockClear();
  mockDelete.mockClear();
});

it('every key it uses is in the English translations', () => {
  const source = readFileSync(join(__dirname, '../PlanCard.tsx'), 'utf8');
  for (const key of new Set(source.match(/com_mindstone_[a-z0-9_]+/g)))
    expect(english).toHaveProperty(key);
});

it('shows the plan with its done count and each step’s status', async () => {
  render(<PlanCard conversationId="c1" isSubmitting={false} />);
  expect(await screen.findByTestId('ms-plan')).toBeInTheDocument();
  expect(screen.getByTestId('ms-plan-summary')).toHaveTextContent('com_mindstone_plan_summary:1|3');
  const items = screen.getByTestId('ms-plan-items').querySelectorAll('li');
  expect([...items].map((li) => li.getAttribute('data-status'))).toEqual([
    'done',
    'in_progress',
    'pending',
  ]);
  expect(items[1]).toHaveTextContent(
    'com_mindstone_plan_status_in_progress: Draft likely questions',
  );
  expect(mockGet).toHaveBeenCalledWith('/api/mindstone-plan/conversations/c1');
});

it('no plan (a 404) shows nothing', async () => {
  const { container } = render(<PlanCard conversationId="other" isSubmitting={false} />);
  await waitFor(() => expect(mockGet).toHaveBeenCalledTimes(1));
  expect(container).toBeEmptyDOMElement();
});

it('an empty plan (what the route answers when there is none) shows nothing', async () => {
  plans = { c2: [] };
  const { container } = render(<PlanCard conversationId="c2" isSubmitting={false} />);
  await waitFor(() => expect(mockGet).toHaveBeenCalledTimes(1));
  expect(container).toBeEmptyDOMElement();
});

it('waits for the conversation’s messages to load before reading the plan (#131)', async () => {
  const { rerender } = render(
    <PlanCard conversationId="c1" isSubmitting={false} messagesLoaded={false} />,
  );
  await act(async () => undefined);
  expect(mockGet).not.toHaveBeenCalled();
  expect(screen.queryByTestId('ms-plan')).toBeNull();
  rerender(<PlanCard conversationId="c1" isSubmitting={false} messagesLoaded />);
  expect(await screen.findByTestId('ms-plan')).toBeInTheDocument();
  expect(mockGet).toHaveBeenCalledTimes(1);
});

it('a new or pending conversation asks nothing', async () => {
  for (const id of ['new', 'PENDING', undefined, null]) {
    const { container, unmount } = render(<PlanCard conversationId={id} isSubmitting={false} />);
    expect(container).toBeEmptyDOMElement();
    unmount();
  }
  expect(mockGet).not.toHaveBeenCalled();
  expect(planConversationId('abc')).toBe('abc');
});

it('reads again when a reply finishes, not while it streams', async () => {
  plans = {};
  const { rerender } = render(<PlanCard conversationId="c1" isSubmitting={false} />);
  await waitFor(() => expect(mockGet).toHaveBeenCalledTimes(1));
  expect(screen.queryByTestId('ms-plan')).toBeNull();
  rerender(<PlanCard conversationId="c1" isSubmitting />);
  plans = { c1: three };
  await act(async () => undefined);
  expect(mockGet).toHaveBeenCalledTimes(1);
  rerender(<PlanCard conversationId="c1" isSubmitting={false} />);
  expect(await screen.findByTestId('ms-plan')).toBeInTheDocument();
  expect(mockGet).toHaveBeenCalledTimes(2);
});

it('switching conversation shows that conversation’s plan, or none', async () => {
  plans = { c1: three, c2: [{ text: 'Only step', status: 'pending' }] };
  const { rerender } = render(<PlanCard conversationId="c1" isSubmitting={false} />);
  await screen.findByText('Write the agenda', { exact: false });
  rerender(<PlanCard conversationId="c2" isSubmitting={false} />);
  await screen.findByText('Only step', { exact: false });
  expect(screen.queryByText('Write the agenda', { exact: false })).toBeNull();
  rerender(<PlanCard conversationId="c3" isSubmitting={false} />);
  await waitFor(() => expect(screen.queryByTestId('ms-plan')).toBeNull());
});

it('collapses and expands', async () => {
  render(<PlanCard conversationId="c1" isSubmitting={false} />);
  const toggle = await screen.findByTestId('ms-plan-toggle');
  expect(toggle).toHaveAttribute('aria-expanded', 'true');
  fireEvent.click(toggle);
  expect(toggle).toHaveAttribute('aria-expanded', 'false');
  expect(screen.queryByTestId('ms-plan-items')).toBeNull();
  fireEvent.click(toggle);
  expect(screen.getByTestId('ms-plan-items')).toBeInTheDocument();
});

it('Clear plan removes it', async () => {
  render(<PlanCard conversationId="c1" isSubmitting={false} />);
  fireEvent.click(await screen.findByTestId('ms-plan-clear'));
  await waitFor(() => expect(screen.queryByTestId('ms-plan')).toBeNull());
  expect(mockDelete).toHaveBeenCalledWith('/api/mindstone-plan/conversations/c1');
  expect(plans.c1).toBeUndefined();
});

it('a clear that fails says so and keeps the plan', async () => {
  deleteFails = true;
  render(<PlanCard conversationId="c1" isSubmitting={false} />);
  fireEvent.click(await screen.findByTestId('ms-plan-clear'));
  await waitFor(() =>
    expect(screen.getByRole('alert')).toHaveTextContent('com_mindstone_plan_clear_failed'),
  );
  expect(screen.getByTestId('ms-plan')).toBeInTheDocument();
});

it('an id is encoded in the path', async () => {
  plans = { 'a/b?c': three };
  render(<PlanCard conversationId="a/b?c" isSubmitting={false} />);
  await screen.findByTestId('ms-plan');
  expect(mockGet).toHaveBeenCalledWith('/api/mindstone-plan/conversations/a%2Fb%3Fc');
});

it('switching conversations never shows the last one’s plan while the new one loads', async () => {
  plans = { c1: three, c2: [{ text: 'Only step', status: 'pending' }] };
  const { rerender } = render(<PlanCard conversationId="c1" isSubmitting={false} />);
  await screen.findByText('Write the agenda', { exact: false });
  holdIds = new Set(['c2']);
  rerender(<PlanCard conversationId="c2" isSubmitting={false} />);
  // c2's answer hasn't come: c1's plan is gone, and there is no Clear to press.
  expect(screen.queryByTestId('ms-plan')).toBeNull();
  expect(screen.queryByTestId('ms-plan-clear')).toBeNull();
  await act(async () => held.get('c2')?.());
  expect(await screen.findByText('Only step', { exact: false })).toBeInTheDocument();
});

it('opening another conversation while a reply streams shows nothing of the last one', async () => {
  const { rerender } = render(<PlanCard conversationId="c1" isSubmitting={false} />);
  await screen.findByTestId('ms-plan');
  rerender(<PlanCard conversationId="c2" isSubmitting />);
  expect(screen.queryByTestId('ms-plan')).toBeNull();
  expect(mockDelete).not.toHaveBeenCalled();
});

it('a slow Clear clears only the plan it was pressed on', async () => {
  plans = { c1: three, c2: [{ text: 'Only step', status: 'pending' }] };
  const { rerender } = render(<PlanCard conversationId="c1" isSubmitting={false} />);
  holdDelete = true;
  fireEvent.click(await screen.findByTestId('ms-plan-clear'));
  rerender(<PlanCard conversationId="c2" isSubmitting={false} />);
  await screen.findByText('Only step', { exact: false });
  await act(async () => held.get('delete')?.());
  expect(mockDelete).toHaveBeenCalledWith('/api/mindstone-plan/conversations/c1');
  expect(screen.getByText('Only step', { exact: false })).toBeInTheDocument();
  expect(plans.c2).toBeDefined();
});

it('a read already on its way when Clear succeeds does not bring the plan back', async () => {
  const { rerender } = render(<PlanCard conversationId="c1" isSubmitting={false} />);
  await screen.findByTestId('ms-plan');
  // A reply finishes: a new read starts and is held (the gateway answered it before the delete).
  rerender(<PlanCard conversationId="c1" isSubmitting />);
  holdIds = new Set(['c1']);
  rerender(<PlanCard conversationId="c1" isSubmitting={false} />);
  fireEvent.click(screen.getByTestId('ms-plan-clear'));
  await waitFor(() => expect(screen.queryByTestId('ms-plan')).toBeNull());
  plans = { c1: three };
  await act(async () => held.get('c1')?.());
  expect(screen.queryByTestId('ms-plan')).toBeNull();
});

it('Clear on a plan that has gone already (a 404) just hides the card', async () => {
  deleteGone = true;
  render(<PlanCard conversationId="c1" isSubmitting={false} />);
  fireEvent.click(await screen.findByTestId('ms-plan-clear'));
  await waitFor(() => expect(screen.queryByTestId('ms-plan')).toBeNull());
});

describe('a read refused by the per-user limit (429)', () => {
  const refuse = () => {
    mockGet.mockRejectedValueOnce({
      response: { status: 429, data: { ok: false, code: 'rate_limited' } },
    });
  };

  it('keeps the plan on screen and says it could not be refreshed', async () => {
    const { rerender } = render(<PlanCard conversationId="c1" isSubmitting />);
    await act(async () => undefined);
    rerender(<PlanCard conversationId="c1" isSubmitting={false} />);
    expect(await screen.findByTestId('ms-plan')).toBeInTheDocument();
    refuse();
    rerender(<PlanCard conversationId="c1" isSubmitting />);
    rerender(<PlanCard conversationId="c1" isSubmitting={false} />);
    expect(await screen.findByText('com_mindstone_plan_refresh_failed')).toBeInTheDocument();
    expect(screen.getByTestId('ms-plan-items').querySelectorAll('li')).toHaveLength(3);
    // The next read that is answered takes the line away.
    rerender(<PlanCard conversationId="c1" isSubmitting />);
    rerender(<PlanCard conversationId="c1" isSubmitting={false} />);
    await waitFor(() =>
      expect(screen.queryByText('com_mindstone_plan_refresh_failed')).not.toBeInTheDocument(),
    );
  });

  it('with no plan shown for the conversation, shows nothing', async () => {
    refuse();
    const { container } = render(<PlanCard conversationId="c1" isSubmitting={false} />);
    await waitFor(() => expect(mockGet).toHaveBeenCalledTimes(1));
    await act(async () => undefined);
    expect(container).toBeEmptyDOMElement();
  });

  it('any other failure still takes the card away, as before', async () => {
    const { rerender } = render(<PlanCard conversationId="c1" isSubmitting />);
    await act(async () => undefined);
    rerender(<PlanCard conversationId="c1" isSubmitting={false} />);
    await screen.findByTestId('ms-plan');
    mockGet.mockRejectedValueOnce({ response: { status: 502, data: { ok: false } } });
    rerender(<PlanCard conversationId="c1" isSubmitting />);
    rerender(<PlanCard conversationId="c1" isSubmitting={false} />);
    await waitFor(() => expect(screen.queryByTestId('ms-plan')).not.toBeInTheDocument());
  });
});
