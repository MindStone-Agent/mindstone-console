import { getDefaultStore } from 'jotai';
import { act, renderHook } from '@testing-library/react';
import type { TSubmission } from 'librechat-data-provider';
import { MINDSTONE_REPLY_STATUS_EVENT, mindstoneReplyStatusAtom } from '~/store/replyStatus';

type Listener = (e: Partial<MessageEvent>) => void;
const mockSSEInstances: Array<{ listeners: Record<string, Listener>; stream: jest.Mock }> = [];

jest.mock('sse.js', () => ({
  SSE: jest.fn().mockImplementation(() => {
    const listeners: Record<string, Listener> = {};
    const instance = {
      listeners,
      addEventListener: jest.fn((event: string, cb: Listener) => {
        listeners[event] = cb;
      }),
      stream: jest.fn(),
      dispatchEvent: jest.fn(),
      close: jest.fn(),
      readyState: 1,
    };
    mockSSEInstances.push(instance);
    return instance;
  }),
}));

jest.mock('recoil', () => ({
  ...jest.requireActual('recoil'),
  useSetRecoilState: () => jest.fn(),
}));

jest.mock('~/store', () => ({
  __esModule: true,
  default: {
    activeRunFamily: jest.fn(() => ({})),
    abortScrollFamily: jest.fn(() => ({})),
    showStopButtonByIndex: jest.fn(() => ({})),
  },
}));

jest.mock('~/hooks/AuthContext', () => ({
  useAuthContext: () => ({ token: 'test-token', isAuthenticated: true }),
}));

jest.mock('~/data-provider', () => ({
  useGetStartupConfig: () => ({ data: { balance: { enabled: false } } }),
  useGetUserBalance: () => ({ refetch: jest.fn() }),
}));

const mockStepHandler = jest.fn();
jest.mock('~/hooks/SSE/useEventHandlers', () => {
  const actual = jest.requireActual('~/hooks/SSE/useEventHandlers');
  return {
    __esModule: true,
    ...actual,
    default: jest.fn(() => ({
      clearStepMaps: jest.fn(),
      stepHandler: mockStepHandler,
      syncHandler: jest.fn(),
      finalHandler: jest.fn(),
      errorHandler: jest.fn(),
      messageHandler: jest.fn(),
      contentHandler: jest.fn(),
      createdHandler: jest.fn(),
      titleHandler: jest.fn(),
      attachmentHandler: jest.fn(),
      abortConversation: jest.fn(),
      cancelPendingDeltaFlush: jest.fn(),
      flushPendingDeltas: jest.fn(),
    })),
  };
});

jest.mock('~/hooks/SSE/useUsageHandler', () => ({
  __esModule: true,
  default: () => ({
    contextHandler: jest.fn(),
    usageHandler: jest.fn(),
    tapStream: jest.fn(),
    tapContent: jest.fn(),
    finalizeUsage: jest.fn(),
    resetLive: jest.fn(),
    attributePending: jest.fn(),
  }),
}));

jest.mock('librechat-data-provider', () => ({
  ...jest.requireActual('librechat-data-provider'),
  createPayload: jest.fn(() => ({ payload: { model: 'gpt-4o' }, server: '/api/agents/chat' })),
  removeNullishValues: jest.fn((v: unknown) => v),
}));

import useSSE from '~/hooks/SSE/useSSE';

const submission = {
  conversation: { conversationId: 'conv-1' },
  userMessage: {
    messageId: 'msg-1',
    conversationId: 'conv-1',
    text: 'Hello',
    isCreatedByUser: true,
  },
  initialResponse: {
    messageId: 'msg-1_',
    conversationId: 'conv-1',
    text: '',
    isCreatedByUser: false,
  },
  messages: [],
  endpointOption: { endpoint: 'agents' },
} as unknown as TSubmission;

const chatHelpers = {
  setMessages: jest.fn(),
  getMessages: jest.fn(() => []),
  setConversation: jest.fn(),
  setIsSubmitting: jest.fn(),
  newConversation: jest.fn(),
};

describe('useSSE', () => {
  afterEach(() => {
    getDefaultStore().set(mindstoneReplyStatusAtom, null);
    mockSSEInstances.length = 0;
  });

  it('a MindStone reply status sets the line under the reply and goes no further; the next text clears it (MindStone-Agent #416)', () => {
    const { unmount } = renderHook(() => useSSE(submission, chatHelpers));
    const sse = mockSSEInstances.at(-1);
    expect(sse).toBeDefined();
    act(() => {
      sse!.listeners.message({
        data: JSON.stringify({
          event: MINDSTONE_REPLY_STATUS_EVENT,
          data: {
            status: 'reply_held',
            text: 'Writing a proposal for your approval…',
            conversationId: 'conv-1',
          },
        }),
      });
    });
    expect(getDefaultStore().get(mindstoneReplyStatusAtom)?.text).toBe(
      'Writing a proposal for your approval…',
    );
    expect(mockStepHandler).not.toHaveBeenCalled();
    act(() => {
      sse!.listeners.message({
        data: JSON.stringify({
          event: 'on_message_delta',
          data: { id: 'step-1', delta: { content: [] } },
        }),
      });
    });
    expect(getDefaultStore().get(mindstoneReplyStatusAtom)).toBeNull();
    expect(mockStepHandler).toHaveBeenCalledTimes(1);
    unmount();
  });

  const setStatus = () =>
    getDefaultStore().set(mindstoneReplyStatusAtom, {
      text: 'Writing a proposal for your approval…',
      conversationId: 'conv-1',
    });

  it('a new submission clears a status left from an earlier reply', () => {
    setStatus();
    const { unmount } = renderHook(() => useSSE(submission, chatHelpers));
    expect(getDefaultStore().get(mindstoneReplyStatusAtom)).toBeNull();
    unmount();
  });

  it('a stream error clears the status', async () => {
    const { unmount } = renderHook(() => useSSE(submission, chatHelpers));
    setStatus();
    await act(async () => {
      await mockSSEInstances.at(-1)!.listeners.error({ data: JSON.stringify({ text: 'boom' }) });
    });
    expect(getDefaultStore().get(mindstoneReplyStatusAtom)).toBeNull();
    unmount();
  });

  it('a cancel or unmount clears the status', () => {
    const { unmount } = renderHook(() => useSSE(submission, chatHelpers));
    setStatus();
    unmount();
    expect(getDefaultStore().get(mindstoneReplyStatusAtom)).toBeNull();
  });
});
