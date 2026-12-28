/**
 * A MindStone conversation's row in the list says who it is with (MindStone-Agent #417): the
 * icon shows the agent's name as a tooltip but is hidden from screen readers, so the row's
 * button carries the name as its accessible description, as text, and follows a rename. Since
 * console #268 that description is also a visible caption under the row's title (CV1 to CV3).
 */
import { DndProvider } from 'react-dnd';
import { HTML5Backend } from 'react-dnd-html5-backend';
import { act, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { TConversation } from 'librechat-data-provider';

type PinVariables = { conversationId: string; pinned: boolean };
type PinOptions = { onSuccess?: () => void; onError?: () => void };
const pinCalls: Array<{ variables: PinVariables; options?: PinOptions }> = [];

const mockGet = jest.fn();
jest.mock('librechat-data-provider', () => {
  const actual = jest.requireActual('librechat-data-provider');
  return { ...actual, request: { ...actual.request, get: (...a: unknown[]) => mockGet(...a) } };
});

jest.mock('@librechat/client', () => ({
  useMediaQuery: () => false,
  useToastContext: () => ({ showToast: jest.fn() }),
  Spinner: () => <div data-testid="spinner" />,
  TooltipAnchor: ({ render: trigger }: { render: React.ReactNode }) => trigger,
  /* Stands in for the shared primitive: the row's actions compose through it,
   * so it has to pass its props to a real button for these assertions. */
  Button: ({
    children,
    variant: _variant,
    size: _size,
    ...props
  }: React.ComponentProps<'button'> & { variant?: string; size?: string }) => (
    <button type="button" {...props}>
      {children}
    </button>
  ),
}));

jest.mock('~/hooks', () => ({
  useLocalize: () => (key: string, options?: { 0?: string }) =>
    options?.[0] != null ? `${key}:${options[0]}` : key,
  useNavigateToConvo: () => ({ navigateToConvo: jest.fn() }),
  useShiftKey: () => false,
}));

jest.mock('~/data-provider', () => ({
  useGetStartupConfig: () => ({ data: { sharedLinksEnabled: false } }),
  useUpdateConversationMutation: () => ({ mutateAsync: jest.fn() }),
  usePinConversationMutation: () => ({
    mutate: (variables: PinVariables, options?: PinOptions) => {
      pinCalls.push({ variables, options });
    },
  }),
}));

jest.mock('react-router-dom', () => ({
  useParams: () => ({ conversationId: 'c1' }),
}));

jest.mock('recoil', () => ({
  useRecoilValue: () => [],
}));

jest.mock('~/store', () => ({
  __esModule: true,
  default: { allConversationsSelector: 'allConversationsSelector' },
}));

jest.mock('~/utils', () => ({
  cn: (...classes: unknown[]) => classes.filter(Boolean).join(' '),
  logger: { error: jest.fn() },
  setDocumentTitle: jest.fn(),
}));

jest.mock('../ConvoOptions', () => ({
  ConvoOptions: () => <div data-testid="convo-options" />,
}));

jest.mock('../ConversationEndpointIcon', () => ({
  __esModule: true,
  default: () => <div data-testid="convo-icon" />,
}));

jest.mock('../RenameForm', () => ({
  __esModule: true,
  default: () => <form data-testid="rename-form" />,
}));

import Conversation from '../Convo';

const conversation = {
  conversationId: 'c1',
  endpoint: 'MindStone',
  model: 'mindstone/default',
  title: 'Pump maintenance',
} as unknown as TConversation;

function renderRow(names: Record<string, string> | undefined, convo = conversation) {
  mockGet.mockResolvedValue(names ? { names } : {});
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
    logger: { log: () => undefined, warn: () => undefined, error: () => undefined },
  });
  render(
    <QueryClientProvider client={client}>
      <DndProvider backend={HTML5Backend}>
        <Conversation conversation={convo} retainView={jest.fn()} toggleNav={jest.fn()} />
      </DndProvider>
    </QueryClientProvider>,
  );
  return client;
}

const row = () => screen.getByRole('button', { name: 'com_ui_conversation_label' });

/** A User's names answer that carries the rule for who answered (#250). */
const USER_NAMES = { 'mindstone/default': 'Juniper', 'mindstone/analyst': 'Threat Analyst' };
/**
 * What the names route sends a User (console #250): their own agents' names, and `answeredBy` over their own list,
 * which the chat no longer reads (console #263).
 */
const USER_ANSWERED_BY = {
  otherwise: 'mindstone/default',
  listed: ['mindstone/default', 'mindstone/analyst'],
};
/** Lets the names answer land, so a label that would change on it has changed. */
const namesSettled = async () => {
  await waitFor(() => expect(mockGet).toHaveBeenCalled());
  await new Promise((resolve) => setTimeout(resolve, 50));
};

beforeEach(() => {
  mockGet.mockReset();
  pinCalls.length = 0;
});

describe("a MindStone conversation's row names its agent for screen readers", () => {
  it("a conversation on an agent the names don't hold is never described with default's name (console #263)", async () => {
    mockGet.mockResolvedValueOnce({ names: USER_NAMES, answeredBy: USER_ANSWERED_BY });
    renderRow(USER_NAMES, { ...conversation, model: 'mindstone/ops' });
    await namesSettled();
    expect(row()).not.toHaveAccessibleDescription('com_ui_conversation_agent:Juniper');
  });

  it("describes the row with the agent's name, its accessible name unchanged", async () => {
    renderRow({ 'mindstone/default': 'Juniper' });
    await waitFor(() =>
      expect(row()).toHaveAccessibleDescription('com_ui_conversation_agent:Juniper'),
    );
    // Shown, not for screen readers alone (console #268): CV1 below.
    expect(screen.getByTestId('convo-agent-name')).not.toHaveClass('sr-only');
  });

  it('keeps markup in a name as text', async () => {
    renderRow({ 'mindstone/default': '<img src=x onerror=alert(1)>' });
    await waitFor(() =>
      expect(screen.getByTestId('convo-agent-name').textContent).toBe(
        'com_ui_conversation_agent:<img src=x onerror=alert(1)>',
      ),
    );
    expect(document.querySelector('[onerror]')).toBeNull();
  });

  it('follows a rename when the names are read again', async () => {
    const client = renderRow({ 'mindstone/default': 'Juniper' });
    await waitFor(() =>
      expect(row()).toHaveAccessibleDescription('com_ui_conversation_agent:Juniper'),
    );
    mockGet.mockResolvedValue({ names: { 'mindstone/default': 'Sage' } });
    await act(async () => {
      await client.refetchQueries(['mindstoneModelNames']);
    });
    await waitFor(() =>
      expect(row()).toHaveAccessibleDescription('com_ui_conversation_agent:Sage'),
    );
  });

  it('adds no description while the name is unknown, or for another endpoint', async () => {
    renderRow(undefined);
    await waitFor(() => expect(mockGet).toHaveBeenCalled());
    expect(screen.queryByTestId('convo-agent-name')).toBeNull();
    expect(row()).not.toHaveAttribute('aria-describedby');
  });
});

describe("each conversation row's visible agent caption (console #268)", () => {
  const OWN = 'mindstone/ua-a1research0001';
  const NAMES = { 'mindstone/default': 'Juniper', [OWN]: 'Research' };

  it('CV1 shows "With <name>" under the title, for a configured agent and for the caller\'s own, and it is the row\'s description', async () => {
    for (const [model, name] of [
      ['mindstone/default', 'Juniper'],
      [OWN, 'Research'],
    ]) {
      const { unmount } = renderCaptionRow(NAMES, { ...conversation, model });
      const caption = await screen.findByTestId('convo-agent-name');
      expect(caption.textContent).toBe(`com_ui_conversation_agent:${name}`);
      // Visible: no class or attribute hides it.
      expect(caption).not.toHaveClass('sr-only');
      expect(caption).toBeVisible();
      expect(caption).toHaveAttribute('title', name);
      // Under the title, in the same row button, and read out once, as the row's description.
      const title = screen.getByText('Pump maintenance');
      // The title's text, in the title's own box, in the column that holds the caption too.
      expect(caption.parentElement).toBe(title.parentElement?.parentElement);
      expect(
        title.compareDocumentPosition(caption) & Node.DOCUMENT_POSITION_FOLLOWING,
      ).toBeTruthy();
      expect(row()).toHaveAttribute('aria-describedby', caption.id);
      expect(row()).toHaveAccessibleDescription(`com_ui_conversation_agent:${name}`);
      unmount();
    }
  });

  it("CV2 no caption for a model the names don't hold: never another agent's name", async () => {
    for (const model of ['mindstone/ua-zz0000000001', 'mindstone/ops', 'mindstone/gone']) {
      const { unmount } = renderCaptionRow(NAMES, { ...conversation, model });
      await namesSettled();
      expect([model, screen.queryByTestId('convo-agent-name')]).toEqual([model, null]);
      expect(row()).not.toHaveAttribute('aria-describedby');
      const text = row().textContent ?? '';
      expect([model, /Juniper|Research/.test(text)]).toEqual([model, false]);
      unmount();
      mockGet.mockReset();
    }
  });

  it('CV3 the name is text, never markup, and is cut to one line by CSS with the whole name kept', async () => {
    const markup = '"><img src=x onerror=window.__cv3=1>';
    const long = `Research ${'and more '.repeat(10)}`.trim();
    for (const name of [markup, long]) {
      const { unmount } = renderCaptionRow({ [OWN]: name }, { ...conversation, model: OWN });
      const caption = await screen.findByTestId('convo-agent-name');
      expect(caption.textContent).toBe(`com_ui_conversation_agent:${name}`);
      expect(caption).toHaveClass('truncate');
      expect(caption).toHaveAttribute('title', name);
      expect(document.querySelector('img, [onerror]')).toBeNull();
      unmount();
      mockGet.mockReset();
    }
  });

  it('CV4 a name holding bidi controls (U+202A to U+202E, U+2066 to U+2069) reads in order without them', async () => {
    const name = '\u202ERe\u2067sea\u2069rch\u202C\u202A\u202B\u202D\u2066\u2068';
    renderCaptionRow({ [OWN]: name }, { ...conversation, model: OWN });
    const caption = await screen.findByTestId('convo-agent-name');
    expect(caption.textContent).toBe('com_ui_conversation_agent:Research');
    expect(caption).toHaveAttribute('title', 'Research');
    expect(row()).toHaveAccessibleDescription('com_ui_conversation_agent:Research');
  });
});

/** One row, unmountable, for the caption rows: each renders a few conversations in turn. */
function renderCaptionRow(names: Record<string, string>, convo: TConversation) {
  mockGet.mockResolvedValue({ names });
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
    logger: { log: () => undefined, warn: () => undefined, error: () => undefined },
  });
  return render(
    <QueryClientProvider client={client}>
      <DndProvider backend={HTML5Backend}>
        <Conversation conversation={convo} retainView={jest.fn()} toggleNav={jest.fn()} />
      </DndProvider>
    </QueryClientProvider>,
  );
}
