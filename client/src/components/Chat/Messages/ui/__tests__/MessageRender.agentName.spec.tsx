/**
 * A MindStone reply is headed by its agent's own name (MindStone-Agent #417): the real message
 * row and the real useMessageActions, with the names the model menu already
 * reads. The name is text (escaped), capped with the whole name in a tooltip,
 * "MindStone" while the agent has none, and a rename shows when the names are
 * next read, without a reload.
 */
import React from 'react';
import { RecoilRoot } from 'recoil';
import { act, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { TConversation, TMessage } from 'librechat-data-provider';
import type { TMessageChatContext } from '~/common';
import ContentRender from '~/components/Messages/ContentRender';
import MessageRender from '../MessageRender';

const mockGet = jest.fn();
jest.mock('librechat-data-provider', () => {
  const actual = jest.requireActual('librechat-data-provider');
  return { ...actual, request: { ...actual.request, get: (...a: unknown[]) => mockGet(...a) } };
});

jest.mock('~/hooks', () => ({
  useLocalize: () => (key: string) => key,
  useContentMetadata: () => ({ hasParallelContent: false }),
  useAttachments: () => ({ attachments: [], searchResults: undefined }),
  useMessageActions: (...args: unknown[]) =>
    jest.requireActual('~/hooks/Messages/useMessageActions').default(...args),
}));
jest.mock('~/hooks/AuthContext', () => ({ useAuthContext: () => ({ user: undefined }) }));
jest.mock('~/hooks/Chat', () => ({ useGetAddedConvo: () => () => null }));
jest.mock('~/components/Chat/Messages/HoverButtons', () => ({
  __esModule: true,
  default: () => null,
}));
jest.mock('~/components/Chat/Messages/SiblingSwitch', () => ({
  __esModule: true,
  default: () => null,
}));
jest.mock('~/components/Chat/Messages/Elapsed', () => ({
  __esModule: true,
  default: () => null,
  shouldShowElapsed: () => false,
}));
jest.mock('~/components/Chat/Messages/MessageIcon', () => ({
  __esModule: true,
  default: () => <span data-testid="message-icon" />,
}));
jest.mock('~/components/Chat/Messages/Content/ContentParts', () => ({
  __esModule: true,
  default: () => <div data-testid="content-parts" />,
}));
jest.mock('~/components/Chat/Messages/Content/MessageContent', () => ({
  __esModule: true,
  default: ({ text }: { text: string }) => <div data-testid="message-content">{text}</div>,
}));

/** A custom endpoint's value is its configured name, not an EModelEndpoint member. */
const conversation = {
  conversationId: 'c1',
  endpoint: 'MindStone' as TConversation['endpoint'],
  model: 'mindstone/default',
  title: 'Pump maintenance',
  createdAt: '2026-12-08T00:00:00.000Z',
  updatedAt: '2026-12-08T00:00:00.000Z',
} as TConversation;

const reply = {
  messageId: 'reply-1',
  parentMessageId: 'user-1',
  conversationId: 'c1',
  endpoint: 'MindStone',
  model: 'mindstone/default',
  sender: 'MindStone',
  text: 'Hello.',
  isCreatedByUser: false,
} as TMessage;

function chatContext(convo: TConversation = conversation): TMessageChatContext {
  return {
    ask: jest.fn(),
    index: 0,
    regenerate: jest.fn(),
    conversation: convo,
    latestMessageId: reply.messageId,
    latestMessageDepth: 0,
    handleContinue: jest.fn(),
    feedbackEnabled: false,
    isSubmitting: false,
  } as unknown as TMessageChatContext;
}

function renderReply(
  names: Record<string, string> | undefined,
  message: TMessage = reply,
  convo?: TConversation,
  Row: typeof MessageRender | typeof ContentRender = MessageRender,
) {
  mockGet.mockResolvedValue(names ? { names } : {});
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
    logger: { log: () => undefined, warn: () => undefined, error: () => undefined },
  });
  const view = render(
    <QueryClientProvider client={client}>
      <RecoilRoot>
        <Row
          message={message}
          currentEditId={null}
          setCurrentEditId={jest.fn()}
          siblingIdx={0}
          siblingCount={1}
          setSiblingIdx={jest.fn()}
          chatContext={chatContext(convo)}
        />
      </RecoilRoot>
    </QueryClientProvider>,
  );
  return { ...view, client };
}

const label = () => screen.getByTestId('message-sender-label');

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

beforeEach(() => mockGet.mockReset());

describe('the reply sender label for a MindStone agent', () => {
  it("a reply on an agent the names don't hold reads as the sender, never default's name (console #263)", async () => {
    mockGet.mockResolvedValueOnce({ names: USER_NAMES, answeredBy: USER_ANSWERED_BY });
    renderReply(USER_NAMES, { ...reply, model: 'mindstone/ops' } as TMessage);
    await namesSettled();
    expect(label()).toHaveTextContent(/^MindStone$/);
    expect(label()).not.toHaveTextContent(/ops/);
  });

  it("shows the agent's own name, not MindStone", async () => {
    renderReply({ 'mindstone/default': 'Juniper' });
    await waitFor(() => expect(label()).toHaveTextContent('Juniper'));
    expect(label()).not.toHaveTextContent('MindStone');
    expect(label()).not.toHaveAttribute('title');
    expect(mockGet).toHaveBeenCalledWith('/api/mindstone-model-names');
  });

  it("shows the name of the reply's own agent when the conversation's is another", async () => {
    renderReply({ 'mindstone/default': 'Juniper', 'mindstone/analyst': 'Threat Analyst' }, {
      ...reply,
      model: 'mindstone/analyst',
    } as TMessage);
    await waitFor(() => expect(label()).toHaveTextContent('Threat Analyst'));
  });

  it('reads MindStone while the agent is on setup\'s placeholder (the route sends "MindStone")', async () => {
    renderReply({ 'mindstone/default': 'MindStone' });
    await waitFor(() => expect(mockGet).toHaveBeenCalled());
    expect(label()).toHaveTextContent(/^MindStone$/);
  });

  it("reads MindStone, not the agent's id, when the gateway gives the id for an IDENTITY.md with no title", async () => {
    renderReply({ 'mindstone/default': 'default' });
    await waitFor(() => expect(mockGet).toHaveBeenCalled());
    await act(async () => undefined);
    expect(label()).toHaveTextContent('MindStone');
    expect(label()).not.toHaveTextContent('default');
  });

  it('reads MindStone, the sender, while the names are unknown or could not be read', async () => {
    renderReply(undefined);
    await waitFor(() => expect(mockGet).toHaveBeenCalled());
    expect(label()).toHaveTextContent(/^MindStone$/);
  });

  it('leaves a reply from another endpoint as its sender, and asks for no names', async () => {
    renderReply(
      { 'mindstone/default': 'Juniper' },
      { ...reply, endpoint: 'openAI', model: 'gpt-x', sender: 'GPT-X' } as TMessage,
      { ...conversation, endpoint: 'openAI', model: 'gpt-x' } as TConversation,
    );
    expect(label()).toHaveTextContent(/^GPT-X$/);
    await act(async () => undefined);
    expect(mockGet).not.toHaveBeenCalled();
  });

  it('renders HTML in a name as text: no element is made from it', async () => {
    const hostile = '<img src=x onerror=alert(1)>';
    const { container } = renderReply({ 'mindstone/default': hostile });
    await waitFor(() => expect(label().textContent).toBe(hostile));
    expect(container.querySelector('img')).toBeNull();
    expect(container.querySelector('[onerror]')).toBeNull();
    expect(label().innerHTML).toBe('&lt;img src=x onerror=alert(1)&gt;');
  });

  it('renders a script tag in a name as text', async () => {
    const hostile = '<script>window.__pwned=1</script>Ju';
    const { container } = renderReply({ 'mindstone/default': hostile });
    await waitFor(() => expect(label().textContent).toBe(hostile));
    expect(container.querySelector('script')).toBeNull();
    expect((window as unknown as { __pwned?: number }).__pwned).toBeUndefined();
  });

  it('shows a name without its bidi override, so it cannot run the header backwards', async () => {
    renderReply({ 'mindstone/default': '\u202Egnp.exe\u202C' });
    await waitFor(() => expect(label().textContent).toBe('gnp.exe'));
    expect(label().textContent).not.toMatch(/[\u202A-\u202E\u2066-\u2069]/);
  });

  it('shows a name without zero-width characters', async () => {
    renderReply({ 'mindstone/default': 'Ju\u200Dni\u200Bper\uFEFF' });
    await waitFor(() => expect(label().textContent).toBe('Juniper'));
  });

  it('caps an overlong name at 40 characters, with the whole name in its tooltip', async () => {
    const long = `${'Agent '.repeat(33)}End`.slice(0, 200);
    renderReply({ 'mindstone/default': long });
    await waitFor(() => expect(label().textContent?.endsWith('…')).toBe(true));
    expect(Array.from(label().textContent ?? '')).toHaveLength(40);
    expect(screen.getByTitle(long.replace(/\s+/g, ' ').trim())).toBeInTheDocument();
  });

  it('never reveals mindstone/<id> on hover under a name, even when the sender is the derived one', async () => {
    // "AI" is what getResponseSender derives for this endpoint and model, so isConfiguredSender alone says false.
    renderReply({ 'mindstone/default': 'Juniper' }, { ...reply, sender: 'AI' } as TMessage);
    await waitFor(() => expect(label()).toHaveTextContent(/^Juniper$/));
    expect(screen.queryByText('mindstone/default')).toBeNull();
    expect(screen.queryByText('com_ui_message_model')).toBeNull();
  });

  it('still reveals the model on hover for a reply with a derived sender and no name', async () => {
    renderReply(undefined, { ...reply, sender: 'AI' } as TMessage);
    await waitFor(() => expect(mockGet).toHaveBeenCalled());
    expect(screen.getByText('mindstone/default')).toBeInTheDocument();
  });

  it('shows a rename when the names are read again, with nothing reloaded', async () => {
    const { client } = renderReply({ 'mindstone/default': 'Juniper' });
    await waitFor(() => expect(label()).toHaveTextContent('Juniper'));
    mockGet.mockResolvedValue({ names: { 'mindstone/default': 'Sage' } });
    await act(async () => {
      await client.refetchQueries(['mindstoneModelNames']);
    });
    await waitFor(() => expect(label()).toHaveTextContent(/^Sage$/));
  });
});

describe('the reply sender label on a reply with content parts', () => {
  const structured = {
    ...reply,
    content: [{ type: 'text', text: 'Hello.' }],
  } as unknown as TMessage;

  it("shows the agent's own name, capped, with the whole name in its tooltip", async () => {
    const long = `Juniper ${'x'.repeat(60)}`;
    renderReply({ 'mindstone/default': long }, structured, undefined, ContentRender);
    await waitFor(() => expect(label().textContent?.startsWith('Juniper ')).toBe(true));
    expect(Array.from(label().textContent ?? '')).toHaveLength(40);
    expect(screen.getByTitle(long)).toBeInTheDocument();
  });

  it('renders HTML in a name as text', async () => {
    const hostile = '<img src=x onerror=alert(1)>';
    const { container } = renderReply(
      { 'mindstone/default': hostile },
      structured,
      undefined,
      ContentRender,
    );
    await waitFor(() => expect(label().textContent).toBe(hostile));
    expect(container.querySelector('img')).toBeNull();
  });
});
