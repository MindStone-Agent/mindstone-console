import React from 'react';
import { RecoilRoot, useRecoilValue } from 'recoil';
import { QueryKeys } from 'librechat-data-provider';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { act, renderHook, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { TConversation, TMessage, TSubmission } from 'librechat-data-provider';
import { isStoppedBeforeReply } from '~/components/Chat/Messages/Content/StoppedBeforeReply';
import useChatHelpers from '../useChatHelpers';
import store from '~/store';

/**
 * Stop, then send without a reload (#100). Drives the real `stopGenerating` and then
 * the real `ask` (useChatFunctions) against the message cache the stop left
 * behind. Before the fix the page kept the preliminary `${userId}_` reply and
 * `ask` refused it as the parent of the follow-up.
 */

const mockAbortMutateAsync = jest.fn();
const mockLoggerWarn = jest.fn();

jest.mock('~/data-provider', () => ({
  useGetStartupConfig: () => ({ data: undefined }),
  useAbortStreamMutation: () => ({ mutateAsync: mockAbortMutateAsync }),
  startupConfigKey: (authenticated: boolean) => ['startupConfig', authenticated],
  supportsGenerationProtocolV2: (value: unknown) =>
    value != null &&
    typeof value === 'object' &&
    (value as { generationProtocolVersion?: unknown }).generationProtocolVersion === 2,
}));

jest.mock('~/hooks', () => ({
  useAuthContext: () => ({ user: { id: 'user-1' } }),
  useLocalize: () => (key: string) => key,
}));
jest.mock('~/hooks/useNewConvo', () => ({
  __esModule: true,
  default: () => ({ newConversation: jest.fn() }),
}));
jest.mock('~/hooks/Chat/useSteerConvert', () => ({
  __esModule: true,
  default: () => jest.fn(),
}));
jest.mock('~/hooks/Files/useSetFilesToDelete', () => () => jest.fn());
jest.mock('~/hooks/Agents/useCodeApprovalMode', () => () => ({
  modes: ['ask', 'acceptEdits'],
  selected: 'ask',
}));
jest.mock('~/hooks/Agents/useCodeWorkspace', () => () => ({
  resolveSubmission: () => ({}),
  rememberSelection: jest.fn(),
}));
jest.mock('~/hooks/Conversations/useGetConversation', () => () => () => null);
jest.mock('~/hooks/Conversations/useGetSender', () => () => () => 'Assistant');
jest.mock('~/hooks/Input/useUserKey', () => () => ({ getExpiry: () => 'expiry-key' }));
jest.mock('~/utils', () => ({
  ...jest.requireActual('~/utils'),
  logger: {
    log: jest.fn(),
    dir: jest.fn(),
    warn: (...args: unknown[]) => mockLoggerWarn(...args),
    error: jest.fn(),
    debug: jest.fn(),
    info: jest.fn(),
  },
  requestChatFocus: jest.fn(),
}));

const INDEX = 0;
const CONVO = 'convo-sts';
const SERVER_USER_ID = 'server-user-id';
const SAVED_REPLY_ID = 'saved-reply-uuid';
const NO_PARENT = '00000000-0000-0000-0000-000000000000';

const priorUser = {
  messageId: 'prior-user',
  parentMessageId: NO_PARENT,
  conversationId: CONVO,
  isCreatedByUser: true,
  text: 'Earlier',
  createdAt: '2026-12-05T10:00:00.000Z',
  updatedAt: '2026-12-05T10:00:00.000Z',
} as unknown as TMessage;
const priorReply = {
  messageId: 'prior-reply',
  parentMessageId: priorUser.messageId,
  conversationId: CONVO,
  isCreatedByUser: false,
  text: 'Earlier answer',
  content: [{ type: 'text', text: 'Earlier answer' }],
  createdAt: '2026-12-05T10:00:01.000Z',
  updatedAt: '2026-12-05T10:00:01.000Z',
} as unknown as TMessage;
/** The `created` event put the server user id in the cache. */
const userRow = {
  messageId: SERVER_USER_ID,
  parentMessageId: priorReply.messageId,
  conversationId: CONVO,
  isCreatedByUser: true,
  text: 'Say hello',
} as unknown as TMessage;
const placeholder = (content: unknown[]) =>
  ({
    messageId: `${SERVER_USER_ID}_`,
    parentMessageId: SERVER_USER_ID,
    conversationId: CONVO,
    isCreatedByUser: false,
    unfinished: false,
    error: false,
    text: '',
    content,
  }) as unknown as TMessage;
const runSubmission = {
  userMessage: {
    messageId: 'client-user-id',
    parentMessageId: priorReply.messageId,
    text: 'Say hello',
  },
  initialResponse: { messageId: 'client-user-id_', parentMessageId: 'client-user-id' },
  messages: [priorUser, priorReply],
  conversation: { conversationId: CONVO },
} as unknown as TSubmission;

const savedTurn = {
  requestMessage: {
    messageId: SERVER_USER_ID,
    parentMessageId: priorReply.messageId,
    createdAt: '2026-12-05T10:01:00.000Z',
    updatedAt: '2026-12-05T10:01:00.000Z',
  },
  responseMessage: {
    messageId: SAVED_REPLY_ID,
    parentMessageId: SERVER_USER_ID,
    createdAt: '2026-12-05T10:01:01.000Z',
    updatedAt: '2026-12-05T10:01:01.000Z',
  },
};

function setup(messages: TMessage[], options: { armInterrupt?: boolean } = {}) {
  const queryClient = new QueryClient();
  queryClient.setQueryData<TMessage[]>([QueryKeys.messages, CONVO], messages);
  const observed: { submission: TSubmission | null } = { submission: null };
  function Probe() {
    observed.submission = useRecoilValue(store.submissionByIndex(INDEX));
    return null;
  }
  const wrapper = ({ children }: { children: React.ReactNode }) => (
    <QueryClientProvider client={queryClient}>
      <RecoilRoot
        initializeState={({ set }) => {
          set(store.conversationKeysAtom, [INDEX]);
          set(store.conversationByIndex(INDEX), {
            conversationId: CONVO,
            endpoint: 'agents',
            model: 'gpt-4o',
            agent_id: 'agent-1',
          } as unknown as TConversation);
          set(store.submissionByIndex(INDEX), runSubmission);
          set(store.activeGenerationCreatedAtByConvoId(CONVO), 41);
          set(store.activeGenerationProtocolVersionByConvoId(CONVO), 2);
          if (options.armInterrupt === true) {
            set(store.drainAfterAbortByIndex(INDEX), {
              conversationId: CONVO,
              generationCreatedAt: 41,
            });
          }
        }}
      >
        <MemoryRouter initialEntries={[`/c/${CONVO}`]}>
          <Routes>
            <Route
              path="/c/:conversationId"
              element={
                <>
                  <Probe />
                  {children}
                </>
              }
            />
          </Routes>
        </MemoryRouter>
      </RecoilRoot>
    </QueryClientProvider>
  );
  const hook = renderHook(() => useChatHelpers(INDEX, CONVO), { wrapper });
  const cached = () => queryClient.getQueryData<TMessage[]>([QueryKeys.messages, CONVO]) ?? [];
  return { ...hook, cached, observed };
}

const refusal = () =>
  mockLoggerWarn.mock.calls.find(
    ([message]) =>
      message === '[useChatFunctions] Refusing to append to a preliminary assistant message',
  );

describe('stop, then send without a reload (#100)', () => {
  beforeEach(() => {
    mockAbortMutateAsync.mockReset();
    mockLoggerWarn.mockReset();
    jest.spyOn(console, 'log').mockImplementation(() => undefined);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  async function stopThenAsk(messages: TMessage[], abortBody: Record<string, unknown>) {
    mockAbortMutateAsync.mockResolvedValue(abortBody);
    const utils = setup(messages);
    await act(async () => {
      await utils.result.current.stopGenerating();
    });
    await waitFor(() => expect(utils.observed.submission).toBeNull());
    let accepted: unknown;
    act(() => {
      accepted = utils.result.current.ask({ text: 'Follow-up' });
    });
    return { ...utils, accepted };
  }

  it('sends the follow-up after a stop before the first token, parented on the saved reply', async () => {
    const { cached, observed, accepted } = await stopThenAsk(
      [priorUser, priorReply, userRow, placeholder([])],
      {
        success: true,
        aborted: CONVO,
        generationProtocolVersion: 2,
        savedTurn,
      },
    );

    expect(refusal()).toBeUndefined();
    expect(accepted).not.toBe(false);
    expect(observed.submission?.userMessage.parentMessageId).toBe(SAVED_REPLY_ID);
    expect(observed.submission?.userMessage.text).toBe('Follow-up');

    const stopped = cached().find((msg) => msg.messageId === SAVED_REPLY_ID);
    expect(stopped).toMatchObject({
      parentMessageId: SERVER_USER_ID,
      unfinished: true,
      createdAt: savedTurn.responseMessage.createdAt,
    });
    // The "Stopped before any reply" line still shows for it.
    expect(isStoppedBeforeReply(stopped, false)).toBe(true);
    expect(cached().some((msg) => msg.messageId === `${SERVER_USER_ID}_`)).toBe(false);
  });

  it('sends the follow-up after a stop with partial text and keeps that text', async () => {
    const partial = [{ type: 'text', text: 'Hello from' }];
    const { cached, observed, accepted } = await stopThenAsk(
      [priorUser, priorReply, userRow, placeholder(partial)],
      { success: true, aborted: CONVO, generationProtocolVersion: 2, savedTurn },
    );

    expect(refusal()).toBeUndefined();
    expect(accepted).not.toBe(false);
    expect(observed.submission?.userMessage.parentMessageId).toBe(SAVED_REPLY_ID);
    const stopped = cached().find((msg) => msg.messageId === SAVED_REPLY_ID);
    expect(stopped?.content).toEqual(partial);
    expect(isStoppedBeforeReply(stopped, false)).toBe(false);
  });

  it('moves a client-id user row onto the saved id and re-parents its reply', async () => {
    const clientUser = { ...userRow, messageId: 'client-user-id' } as TMessage;
    const clientReply = {
      ...placeholder([]),
      messageId: 'client-user-id_',
      parentMessageId: 'client-user-id',
    } as TMessage;
    const { cached, observed } = await stopThenAsk(
      [priorUser, priorReply, clientUser, clientReply],
      {
        success: true,
        aborted: CONVO,
        generationProtocolVersion: 2,
        savedTurn,
      },
    );

    expect(refusal()).toBeUndefined();
    expect(observed.submission?.userMessage.parentMessageId).toBe(SAVED_REPLY_ID);
    // The first four rows; `ask` appended the follow-up turn after them.
    expect(
      cached()
        .slice(0, 4)
        .map((msg) => [msg.messageId, msg.parentMessageId]),
    ).toEqual([
      [priorUser.messageId, NO_PARENT],
      [priorReply.messageId, priorUser.messageId],
      [SERVER_USER_ID, priorReply.messageId],
      [SAVED_REPLY_ID, SERVER_USER_ID],
    ]);
  });

  it('keeps the reply the abort FINAL already put in place, adding only its timestamps', async () => {
    const finalized = {
      ...placeholder([]),
      messageId: SAVED_REPLY_ID,
      unfinished: true,
    } as TMessage;
    const { cached, accepted, observed } = await stopThenAsk(
      [priorUser, priorReply, userRow, finalized],
      { success: true, aborted: CONVO, generationProtocolVersion: 2, savedTurn },
    );
    expect(accepted).not.toBe(false);
    expect(observed.submission?.userMessage.parentMessageId).toBe(SAVED_REPLY_ID);
    const rows = cached().filter((msg) => msg.messageId === SAVED_REPLY_ID);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      parentMessageId: SERVER_USER_ID,
      unfinished: true,
      createdAt: savedTurn.responseMessage.createdAt,
    });
  });

  it('stamps the saved timestamps when the server saved the reply under the preliminary id', async () => {
    const { cached, accepted, observed } = await stopThenAsk(
      [priorUser, priorReply, userRow, placeholder([])],
      {
        success: true,
        aborted: CONVO,
        generationProtocolVersion: 2,
        savedTurn: {
          ...savedTurn,
          responseMessage: { ...savedTurn.responseMessage, messageId: `${SERVER_USER_ID}_` },
        },
      },
    );
    expect(refusal()).toBeUndefined();
    expect(accepted).not.toBe(false);
    expect(observed.submission?.userMessage.parentMessageId).toBe(`${SERVER_USER_ID}_`);
    expect(cached().find((msg) => msg.messageId === `${SERVER_USER_ID}_`)).toMatchObject({
      unfinished: true,
      createdAt: savedTurn.responseMessage.createdAt,
    });
  });

  /** The body the abort route returned live when Stop landed before the run's
   *  `created` event (nothing saved), now with the explicit flag. */
  const earlyAbortBody = {
    success: true,
    aborted: CONVO,
    generationProtocolVersion: 2,
    earlyAbort: true,
  };

  it('drops the unsaved turn after an early abort and parents the follow-up on the last saved reply', async () => {
    const { cached, observed, accepted } = await stopThenAsk(
      [priorUser, priorReply, userRow, placeholder([])],
      earlyAbortBody,
    );

    expect(refusal()).toBeUndefined();
    expect(accepted).not.toBe(false);
    expect(observed.submission?.userMessage.parentMessageId).toBe(priorReply.messageId);
    expect(observed.submission?.userMessage.text).toBe('Follow-up');
    // What a reload shows: the server saved neither row, so neither stays.
    const ids = cached().map((msg) => msg.messageId);
    expect(ids.slice(0, 2)).toEqual([priorUser.messageId, priorReply.messageId]);
    expect(ids).not.toContain(SERVER_USER_ID);
    expect(ids).not.toContain(`${SERVER_USER_ID}_`);
    // No "Stopped before any reply" row is left behind for a turn that was dropped.
    expect(cached().some((msg) => isStoppedBeforeReply(msg, false))).toBe(false);
  });

  it('has dropped the unsaved turn when an early abort signals the interrupt-and-send drain', async () => {
    mockAbortMutateAsync.mockResolvedValue(earlyAbortBody);
    const queryClient = new QueryClient();
    queryClient.setQueryData<TMessage[]>(
      [QueryKeys.messages, CONVO],
      [priorUser, priorReply, userRow, placeholder([])],
    );
    const seenAtRunEnd: Array<string | undefined> = [];
    function RunEndProbe() {
      const runEnd = useRecoilValue(store.runEndByIndex(INDEX));
      if (runEnd != null) {
        const rows = queryClient.getQueryData<TMessage[]>([QueryKeys.messages, CONVO]) ?? [];
        seenAtRunEnd.push(rows.at(-1)?.messageId);
      }
      return null;
    }
    const wrapper = ({ children }: { children: React.ReactNode }) => (
      <QueryClientProvider client={queryClient}>
        <RecoilRoot
          initializeState={({ set }) => {
            set(store.conversationKeysAtom, [INDEX]);
            set(store.conversationByIndex(INDEX), {
              conversationId: CONVO,
              endpoint: 'agents',
            } as unknown as TConversation);
            set(store.submissionByIndex(INDEX), runSubmission);
            set(store.activeGenerationCreatedAtByConvoId(CONVO), 41);
            set(store.activeGenerationProtocolVersionByConvoId(CONVO), 2);
            set(store.drainAfterAbortByIndex(INDEX), {
              conversationId: CONVO,
              generationCreatedAt: 41,
            });
          }}
        >
          <MemoryRouter initialEntries={[`/c/${CONVO}`]}>
            <RunEndProbe />
            {children}
          </MemoryRouter>
        </RecoilRoot>
      </QueryClientProvider>
    );
    const { result } = renderHook(() => useChatHelpers(INDEX, CONVO), { wrapper });
    await act(async () => {
      await result.current.stopGenerating();
    });
    await waitFor(() => expect(seenAtRunEnd.length).toBeGreaterThan(0));
    expect(seenAtRunEnd[0]).toBe(priorReply.messageId);
  });

  it('keeps the normal (saved) path when the abort response is not an early abort', async () => {
    const { cached } = await stopThenAsk([priorUser, priorReply, userRow, placeholder([])], {
      success: true,
      aborted: CONVO,
      generationProtocolVersion: 2,
      savedTurn,
    });
    expect(cached().some((msg) => msg.messageId === SERVER_USER_ID)).toBe(true);
    expect(cached().find((msg) => msg.messageId === SAVED_REPLY_ID)?.unfinished).toBe(true);
  });

  it('still refuses when the abort response names no saved turn (older server)', async () => {
    const { accepted } = await stopThenAsk([priorUser, priorReply, userRow, placeholder([])], {
      success: true,
      aborted: CONVO,
      generationProtocolVersion: 2,
    });
    expect(accepted).toBe(false);
    expect(refusal()).toBeDefined();
  });

  it('has the saved reply in the cache when the interrupt-and-send drain is signalled', async () => {
    mockAbortMutateAsync.mockResolvedValue({
      success: true,
      aborted: CONVO,
      generationProtocolVersion: 2,
      savedTurn,
    });
    const messages = [priorUser, priorReply, userRow, placeholder([])];
    const queryClient = new QueryClient();
    queryClient.setQueryData<TMessage[]>([QueryKeys.messages, CONVO], messages);
    const seenAtRunEnd: Array<string | undefined> = [];
    function RunEndProbe() {
      const runEnd = useRecoilValue(store.runEndByIndex(INDEX));
      if (runEnd != null) {
        const rows = queryClient.getQueryData<TMessage[]>([QueryKeys.messages, CONVO]) ?? [];
        seenAtRunEnd.push(rows.at(-1)?.messageId);
      }
      return null;
    }
    const wrapper = ({ children }: { children: React.ReactNode }) => (
      <QueryClientProvider client={queryClient}>
        <RecoilRoot
          initializeState={({ set }) => {
            set(store.conversationKeysAtom, [INDEX]);
            set(store.conversationByIndex(INDEX), {
              conversationId: CONVO,
              endpoint: 'Slow',
              endpointType: 'custom',
            } as unknown as TConversation);
            set(store.submissionByIndex(INDEX), runSubmission);
            set(store.activeGenerationCreatedAtByConvoId(CONVO), 41);
            set(store.activeGenerationProtocolVersionByConvoId(CONVO), 2);
            set(store.drainAfterAbortByIndex(INDEX), {
              conversationId: CONVO,
              generationCreatedAt: 41,
            });
          }}
        >
          <MemoryRouter initialEntries={[`/c/${CONVO}`]}>
            <RunEndProbe />
            {children}
          </MemoryRouter>
        </RecoilRoot>
      </QueryClientProvider>
    );
    const { result } = renderHook(() => useChatHelpers(INDEX, CONVO), { wrapper });
    await act(async () => {
      await result.current.stopGenerating();
    });
    await waitFor(() => expect(seenAtRunEnd.length).toBeGreaterThan(0));
    // The drain asks off the cache, so the saved reply must be there once it is signalled.
    expect(seenAtRunEnd[0]).toBe(SAVED_REPLY_ID);
  });
});
