import React from 'react';
import { render, screen } from '@testing-library/react';
import ChatView from '../ChatView';

let mockConversation: Record<string, unknown> | null;
let mockConversationId = 'child-thread';
let mockMessages: Array<Record<string, unknown>> = [{ messageId: 'message-1' }];

jest.mock('react-router-dom', () => ({
  useParams: () => ({ conversationId: mockConversationId }),
}));

jest.mock('recoil', () => ({
  atomFamily: () => () => ({}),
  useRecoilValue: () => false,
  useRecoilCallback: () => () => undefined,
}));

jest.mock('react-hook-form', () => ({
  useForm: () => ({}),
}));

jest.mock('@librechat/client', () => ({
  Spinner: () => <div data-testid="spinner" />,
}));

jest.mock('librechat-data-provider', () => ({
  /** Read when the client's storage helpers load (console #268). */
  LocalStorageKeys: jest.requireActual('librechat-data-provider').LocalStorageKeys,
  LOCAL_STORAGE_KEYS_NOT_PER_USER:
    jest.requireActual('librechat-data-provider').LOCAL_STORAGE_KEYS_NOT_PER_USER,
  LOCAL_STORAGE_KEY_FAMILIES:
    jest.requireActual('librechat-data-provider').LOCAL_STORAGE_KEY_FAMILIES,
  KEPT_LOCAL_STORAGE_KEY_FAMILIES:
    jest.requireActual('librechat-data-provider').KEPT_LOCAL_STORAGE_KEY_FAMILIES,
  tQueryParamsSchema: jest.requireActual('librechat-data-provider').tQueryParamsSchema,
  Constants: { NEW_CONVO: 'new', SEARCH: 'search' },
  buildTree: ({ messages }: { messages: unknown[] }) => messages,
}));

jest.mock('~/hooks', () => ({
  useAddedResponse: () => ({}),
  useResumeOnLoad: jest.fn(),
  useAdaptiveSSE: jest.fn(),
  useQueueDrain: jest.fn(),
  useQueuedTurnReveal: jest.fn(),
  useScrollbarGutterSeed: jest.fn(),
  useLocalize: () => (key: string) => key,
  useChatHelpers: () => ({
    conversation: mockConversation,
    getMessages: jest.fn(),
    ask: jest.fn(),
  }),
}));

jest.mock('~/Providers', () => {
  const Passthrough = ({ children }: { children: React.ReactNode }) => <>{children}</>;
  const Context = { Provider: Passthrough };
  return {
    ChatContext: Context,
    AddedChatContext: Context,
    ChatFormProvider: Passthrough,
    useFileMapContext: () => new Map(),
  };
});

jest.mock('~/data-provider', () => ({
  useGetMessagesByConvoId: () => ({
    data: mockMessages,
    isLoading: false,
    isFetching: false,
  }),
}));
/** The plan card and the memories panel have their own specs; here only where they are mounted counts. */
jest.mock('~/components/MindStone/PlanCard', () => (props: Record<string, unknown>) => (
  <div data-testid="plan-card" data-conversation={String(props.conversationId)} />
));
jest.mock('~/components/MindStone/MemoryMarks', () => (props: Record<string, unknown>) => (
  <div
    data-testid="memory-marks"
    data-conversation={String(props.conversationId)}
    data-model={String(props.model)}
  />
));

jest.mock('../Input/ConversationStarters', () => () => null);
/** MindStone's setup banner has its own spec (MindStone/__tests__/SetupBanner.spec.tsx). */
jest.mock('~/components/MindStone/SetupBanner', () => () => null);
/** The update banner too (MindStone/__tests__/UpdateBanner.spec.tsx). */
jest.mock('~/components/MindStone/UpdateBanner', () => () => null);
/** And its starter prompts (MindStone/__tests__/StarterPrompts.spec.tsx). */
jest.mock('~/components/MindStone/StarterPrompts', () => () => null);
jest.mock('../Messages/MessagesView', () => () => <div data-testid="messages" />);
jest.mock('../Presentation', () => ({ children }: { children: React.ReactNode }) => (
  <>{children}</>
));
jest.mock('../Input/ChatForm', () => () => <div data-testid="chat-form" />);
jest.mock('../Landing', () => () => <div data-testid="landing" />);
jest.mock('../Footer', () => ({
  __esModule: true,
  default: () => <div data-testid="footer" />,
  useConfiguredFooter: () => false,
}));
jest.mock('../Header', () => ({ readOnly }: { readOnly?: boolean }) => (
  <div data-read-only={String(readOnly)} data-testid="header" />
));

jest.mock('~/utils', () => ({
  cn: (...values: Array<string | false | null | undefined>) => values.filter(Boolean).join(' '),
}));

jest.mock('~/store', () => ({
  __esModule: true,
  default: {
    submissionByIndex: jest.fn(),
    isSubmittingFamily: jest.fn(),
    centerFormOnLanding: {},
  },
}));

describe('ChatView child-thread execution identity', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockConversationId = 'child-thread';
    mockMessages = [{ messageId: 'message-1' }];
  });

  it('C11 the memories panel is mounted for an open conversation with its agent, and never on a read-only subagent thread or the landing page', () => {
    mockConversationId = 'c-open';
    mockConversation = {
      conversationId: 'c-open',
      title: 'Open chat',
      endpoint: 'MindStone',
      model: 'mindstone/ua-abc123',
    };
    const open = render(<ChatView />);
    const panel = screen.getByTestId('memory-marks');
    expect(panel).toHaveAttribute('data-conversation', 'c-open');
    expect(panel).toHaveAttribute('data-model', 'mindstone/ua-abc123');
    open.unmount();

    mockConversationId = 'child-thread';
    mockConversation = {
      conversationId: 'child-thread',
      title: 'Graph child',
      endpoint: 'MindStone',
      model: 'mindstone/default',
      subagentThread: { parentConversationId: 'parent-thread' },
    };
    const child = render(<ChatView />);
    expect(screen.getByRole('note')).toHaveTextContent('com_ui_subagent_thread_read_only');
    expect(screen.queryByTestId('memory-marks')).toBeNull();
    child.unmount();

    mockConversationId = 'new';
    mockMessages = [];
    mockConversation = { conversationId: 'new', endpoint: 'MindStone', model: 'mindstone/default' };
    render(<ChatView />);
    expect(screen.getByTestId('landing')).toBeInTheDocument();
    expect(screen.queryByTestId('memory-marks')).toBeNull();
  });

  it('C16 exactly one plan card and one memories panel, the open conversation’s, through re-renders and moves between conversations, with no duplicate key', () => {
    const duplicateKey = jest.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      const open = (id: string) => {
        mockConversationId = id;
        mockConversation = {
          conversationId: id,
          title: id,
          endpoint: 'MindStone',
          model: 'mindstone/ua-abc123',
        };
      };
      open('c-first');
      const { rerender } = render(<ChatView />);
      const one = (id: string) => {
        const cards = screen.getAllByTestId('plan-card').map((el) => el.dataset.conversation);
        const panels = screen.getAllByTestId('memory-marks').map((el) => el.dataset.conversation);
        return [id, cards, panels];
      };
      // The same conversation rendered again and again, as the panel's read and a reply make it.
      for (const step of [10, 11, 12]) {
        rerender(<ChatView index={step} />);
        expect(one('c-first')).toEqual(['c-first', ['c-first'], ['c-first']]);
      }
      // Another conversation, then another again: each move changes both siblings' keys at once.
      for (const [step, id] of ['c-second', 'c-third'].entries()) {
        open(id);
        // A new props object each time, so the memoized view renders again.
        rerender(<ChatView index={step} />);
        expect(one(id)).toEqual([id, [id], [id]]);
      }
      const messages = duplicateKey.mock.calls.map((call) => String(call[0]));
      expect(messages.filter((text) => text.includes('same key'))).toEqual([]);
    } finally {
      duplicateKey.mockRestore();
    }
  });

  it('renders a child without a standalone identity as view-only', () => {
    mockConversation = {
      conversationId: 'child-thread',
      title: 'Graph child',
      subagentThread: {
        parentConversationId: 'parent-thread',
      },
    };

    render(<ChatView />);

    expect(screen.queryByTestId('chat-form')).not.toBeInTheDocument();
    expect(screen.getByRole('note')).toHaveTextContent('com_ui_subagent_thread_read_only');
    expect(screen.getByTestId('header')).toHaveAttribute('data-read-only', 'true');
  });

  it('keeps a saved-agent child view-only after it settles', () => {
    mockConversation = {
      conversationId: 'child-thread',
      title: 'Saved agent child',
      subagentThread: {
        parentConversationId: 'parent-thread',
      },
    };

    render(<ChatView />);

    expect(screen.queryByTestId('chat-form')).not.toBeInTheDocument();
    expect(screen.getByRole('note')).toHaveTextContent('com_ui_subagent_thread_read_only');
    expect(screen.getByTestId('header')).toHaveAttribute('data-read-only', 'true');
  });
});
