import React from 'react';
import { RecoilRoot, useRecoilCallback } from 'recoil';
import { Constants, QueryKeys } from 'librechat-data-provider';
import { act, renderHook, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes, useLocation, useNavigate, useParams } from 'react-router-dom';
import type { TConversation, TMessage, TSubmission } from 'librechat-data-provider';
import type { QueuedMessage, RunEnd } from '~/store/families';
import { getDraft, getConversationDraftId } from '~/utils/drafts';
import useEventHandlers from '~/hooks/SSE/useEventHandlers';
import { ownTabStorage } from 'test/storageOwner';
import { buildFinalRunEnd } from '~/utils/steer';
import useChatHelpers from '../useChatHelpers';
import useQueueDrain from '../useQueueDrain';
import store from '~/store';

/**
 * FINAL first (#100): the server publishes the early-abort FINAL before the
 * abort HTTP response returns, so the page can handle the FINAL (the real
 * `finalHandler`, then the run-end signal as useResumableSSE writes it) and
 * let the drain send BEFORE `stopGenerating` sees its response. Drives the real
 * `stopGenerating`, `finalHandler`, `useQueueDrain` and `ask` in that order.
 *
 * Original header of the sibling spec follows.
 * Drives the real `stopGenerating` and then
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
  useMarkFilesUsageMutation: () => ({ mutate: jest.fn() }),
  supportsGenerationProtocolV2: (value: unknown) =>
    value != null &&
    typeof value === 'object' &&
    (value as { generationProtocolVersion?: unknown }).generationProtocolVersion === 2,
}));

jest.mock('~/Providers', () => ({
  useLiveAnnouncer: () => ({ announcePolite: jest.fn(), announceAssertive: jest.fn() }),
}));
jest.mock('~/hooks/Agents', () => ({ useApplyAgentTemplate: () => jest.fn() }));
jest.mock('~/hooks/AuthContext', () => ({ useAuthContext: () => ({ token: 'token' }) }));
const mockResetSubagentAtoms = jest.fn();
const mockResetPtcAtoms = jest.fn();
jest.mock('~/hooks/SSE/useStepHandler', () => () => ({
  stepHandler: jest.fn(),
  clearStepMaps: jest.fn(),
  resetSubagentAtoms: mockResetSubagentAtoms,
  resetPtcAtoms: mockResetPtcAtoms,
  prunePtcTraces: jest.fn(),
  syncStepMessage: jest.fn(),
  cancelPendingDeltaFlush: jest.fn(),
  flushPendingDeltas: jest.fn(),
}));
jest.mock('~/hooks/SSE/useContentHandler', () => () => ({
  contentHandler: jest.fn(),
  resetContentHandler: jest.fn(),
}));
jest.mock('~/hooks/SSE/useAttachmentHandler', () => () => jest.fn());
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
const NEW = String(Constants.NEW_CONVO);
const RESOLVED = 'resolved-new-chat';
const CONVO = 'convo-saved';
const NO_PARENT = '00000000-0000-0000-0000-000000000000';

const refusal = () =>
  mockLoggerWarn.mock.calls.find(
    ([message]) =>
      message === '[useChatFunctions] Refusing to append to a preliminary assistant message',
  );

type Mount = {
  conversationId: string;
  cacheKey: string;
  messages: TMessage[];
  submission: TSubmission;
  interrupt?: QueuedMessage;
  /** Where the interrupt arm is keyed (defaults to the composer's conversation). */
  armKey?: string;
  /** The conversation atom when it already holds the server id (`created`
   *  handled) while the route is still the one in `conversationId`. */
  atomConversationId?: string;
  /** A second pane (index 1) does not own the route. */
  paneIndex?: number;
  stagedQuotes?: string[];
};

function mount(options: Mount) {
  const { conversationId, cacheKey, messages, submission, interrupt } = options;
  const atomId = options.atomConversationId ?? conversationId;
  const paneIndex = options.paneIndex ?? INDEX;
  let resolveAbort: ((body: unknown) => void) | undefined;
  mockAbortMutateAsync.mockReturnValue(
    new Promise((resolve) => {
      resolveAbort = resolve;
    }),
  );
  const queryClient = new QueryClient();
  queryClient.setQueryData<TMessage[]>([QueryKeys.messages, cacheKey], messages);
  const read: {
    submission?: () => TSubmission | null;
    stoppedText?: (id: string) => string | undefined;
    quotes?: (id: string) => string[];
    setRunEnd?: (end: RunEnd) => void;
    setConversationId?: (id: string) => void;
    navigate?: (to: string) => void;
    search?: string;
    setSubmission?: (value: TSubmission | null) => void;
    clearArm?: () => void;
    path?: string;
  } = {};
  function Reader() {
    const routerLocation = useLocation();
    read.path = routerLocation.pathname;
    read.search = routerLocation.search;
    const routerNavigate = useNavigate();
    read.navigate = (to: string) => routerNavigate(to);
    read.submission = useRecoilCallback(
      ({ snapshot }) =>
        () =>
          snapshot.getLoadable(store.submissionByIndex(paneIndex)).getValue(),
      [],
    );
    read.stoppedText = useRecoilCallback(
      ({ snapshot }) =>
        (id: string) =>
          snapshot.getLoadable(store.stoppedComposerTextByConvoId(id)).getValue(),
      [],
    );
    read.quotes = useRecoilCallback(
      ({ snapshot }) =>
        (id: string) =>
          snapshot.getLoadable(store.pendingQuotesByConvoId(id)).getValue(),
      [],
    );
    read.clearArm = useRecoilCallback(
      ({ set }) =>
        () =>
          set(store.drainAfterAbortByIndex(paneIndex), false),
      [],
    );
    read.setSubmission = useRecoilCallback(
      ({ set }) =>
        (value: TSubmission | null) =>
          set(store.submissionByIndex(paneIndex), value),
      [],
    );
    read.setConversationId = useRecoilCallback(
      ({ set }) =>
        (id: string) =>
          set(
            store.conversationByIndex(paneIndex),
            (prev) => ({ ...prev, conversationId: id }) as TConversation,
          ),
      [],
    );
    read.setRunEnd = useRecoilCallback(
      ({ set }) =>
        (end: RunEnd) =>
          set(store.runEndByIndex(paneIndex), end),
      [],
    );
    return null;
  }
  const wrapper = ({ children }: { children: React.ReactNode }) => (
    <QueryClientProvider client={queryClient}>
      <RecoilRoot
        initializeState={({ set }) => {
          set(store.conversationKeysAtom, [...new Set([INDEX, paneIndex])]);
          set(store.conversationByIndex(paneIndex), {
            conversationId: atomId,
            endpoint: 'agents',
            model: 'gpt-4o',
            agent_id: 'agent-1',
          } as unknown as TConversation);
          set(store.submissionByIndex(paneIndex), submission);
          set(store.activeGenerationCreatedAtByConvoId(atomId), 41);
          set(store.activeGenerationProtocolVersionByConvoId(atomId), 2);
          if (options.stagedQuotes) {
            set(store.pendingQuotesByConvoId(conversationId), options.stagedQuotes);
          }
          if (interrupt) {
            set(store.queuedMessagesByConvoId(atomId), [interrupt]);
            set(store.drainAfterAbortByIndex(paneIndex), {
              conversationId: options.armKey ?? atomId,
              generationCreatedAt: 41,
            });
          }
        }}
      >
        <MemoryRouter initialEntries={[`/c/${conversationId}`]}>
          <Routes>
            <Route
              path="/c/:conversationId"
              element={
                <>
                  <Reader />
                  {children}
                </>
              }
            />
          </Routes>
        </MemoryRouter>
      </RecoilRoot>
    </QueryClientProvider>
  );
  const hook = renderHook(
    () => {
      /** Like ChatView: the route param keys both the helpers and the drain. */
      const routeId = useParams().conversationId ?? conversationId;
      const helpers = useChatHelpers(paneIndex, routeId);
      useQueueDrain(paneIndex, routeId, helpers.ask);
      const events = useEventHandlers({
        setMessages: helpers.setMessages,
        getMessages: helpers.getMessages,
        setCompleted: jest.fn(),
        runIndex: paneIndex,
        setConversation: jest.fn(),
        setIsSubmitting: jest.fn(),
        setShowStopButton: jest.fn(),
      } as unknown as Parameters<typeof useEventHandlers>[0]);
      return { helpers, events };
    },
    { wrapper },
  );
  const cached = (key = cacheKey) =>
    queryClient.getQueryData<TMessage[]>([QueryKeys.messages, key]) ?? [];
  return {
    ...hook,
    read,
    cached,
    queryClient,
    resolveAbort: (body: unknown) => resolveAbort?.(body),
  };
}

/** The early-abort FINAL as GenerationJobManager publishes it. */
const earlyAbortFinal = (text: string, quotes?: string[]) =>
  ({
    final: true,
    aborted: true,
    earlyAbort: true,
    conversation: null,
    title: 'New Chat',
    requestMessage: { messageId: 'x', text, ...(quotes && { quotes }), isCreatedByUser: true },
    responseMessage: null,
  }) as unknown as Parameters<ReturnType<typeof useEventHandlers>['finalHandler']>[0];

/** The run end useResumableSSE writes right after finalHandler for an
 *  early-abort FINAL, built by the same function it calls. */
const runEndAfterFinal = (finalConvoId: string, startedAsNewConvo: boolean) =>
  buildFinalRunEnd({
    finalConvoId,
    earlyAbort: true,
    startedAsNewConvo,
    aborted: true,
    unfinished: false,
    finalHandled: true,
    generationCreatedAt: 41,
  });

const interruptItem: QueuedMessage = {
  id: 'queued-1',
  text: 'Reply with just the word ready.',
  createdAt: 1,
};
const firstUser = {
  messageId: 'first-user',
  parentMessageId: NO_PARENT,
  conversationId: RESOLVED,
  isCreatedByUser: true,
  text: 'Write three sentences about tides.',
} as unknown as TMessage;
const firstPlaceholder = {
  messageId: 'first-user_',
  parentMessageId: 'first-user',
  conversationId: RESOLVED,
  isCreatedByUser: false,
  unfinished: false,
  text: '',
  content: [],
} as unknown as TMessage;
const firstSubmission = {
  userMessage: {
    messageId: 'first-user',
    parentMessageId: NO_PARENT,
    text: 'Write three sentences about tides.',
    quotes: ['an excerpt'],
  },
  initialResponse: { messageId: 'first-user_', parentMessageId: 'first-user' },
  messages: [],
  conversation: { conversationId: NEW },
} as unknown as TSubmission;
const earlyAbortBody = {
  success: true,
  aborted: RESOLVED,
  generationProtocolVersion: 2,
  earlyAbort: true,
};

/** A subdirectory deploy: the server rewrites `<base href>` and the router's
 *  basename follows it. '' is the root (no base element). */
const setBase = (base: string) => {
  document.querySelector('base')?.remove();
  if (base !== '') {
    const el = document.createElement('base');
    el.setAttribute('href', `${base}/`);
    document.head.appendChild(el);
  }
};

describe('early abort with the FINAL handled before the abort response (#100)', () => {
  beforeEach(() => {
    mockAbortMutateAsync.mockReset();
    mockLoggerWarn.mockReset();
    localStorage.clear();
    ownTabStorage();
    jest.spyOn(console, 'log').mockImplementation(() => undefined);
  });

  afterEach(() => {
    jest.restoreAllMocks();
    window.history.replaceState(null, '', '/');
    document.querySelector('base')?.remove();
  });

  it("sends a new chat's interrupting message with no predecessor", async () => {
    const { result, read, cached, resolveAbort } = mount({
      conversationId: NEW,
      cacheKey: NEW,
      messages: [firstUser, firstPlaceholder],
      submission: firstSubmission,
      interrupt: interruptItem,
    });
    let stopPromise: Promise<void> | undefined;
    act(() => {
      stopPromise = result.current.helpers.stopGenerating();
    });
    act(() => {
      result.current.events.finalHandler(
        earlyAbortFinal('Write three sentences about tides.', ['an excerpt']),
        firstSubmission as never,
      );
      read.setRunEnd?.(runEndAfterFinal(RESOLVED, true));
    });
    await waitFor(() => expect(read.submission?.()?.userMessage.text).toBe(interruptItem.text));
    const sent = read.submission?.() as TSubmission & { expectedPredecessorCreatedAt?: number };
    expect(refusal()).toBeUndefined();
    expect(sent.userMessage.parentMessageId).toBe(NO_PARENT);
    expect(sent.expectedPredecessorCreatedAt).toBeUndefined();

    await act(async () => {
      resolveAbort(earlyAbortBody);
      await stopPromise;
    });
    // The late abort response leaves the started message alone.
    expect(read.submission?.()?.userMessage.text).toBe(interruptItem.text);
    expect(cached().map((msg) => msg.messageId)).not.toContain('first-user');
    expect(read.path).toBe(`/c/${NEW}`);
    // Interrupt-and-send: the stopped question is not put back, by either path.
    expect(read.stoppedText?.(NEW)).toBeUndefined();
    expect(getDraft(getConversationDraftId(INDEX, NEW)) ?? '').toBe('');
    expect(read.quotes?.(NEW)).toEqual([]);
  });

  it('keeps the predecessor when a normal (not early) first-turn abort is keyed to the new chat', async () => {
    const X = 'server-chat-x';
    const { result, read, resolveAbort, queryClient } = mount({
      conversationId: NEW,
      cacheKey: NEW,
      messages: [firstUser, firstPlaceholder],
      submission: firstSubmission,
      interrupt: interruptItem,
    });
    let stopPromise: Promise<void> | undefined;
    act(() => {
      stopPromise = result.current.helpers.stopGenerating();
    });
    // useResumableSSE keeps the run's rows under the stream id as well as NEW_CONVO.
    queryClient.setQueryData([QueryKeys.messages, X], [firstUser, firstPlaceholder]);
    // `created` reached the page while the abort was in flight: the server saved
    // the turn under X and the conversation atom now holds X; the URL is /c/new.
    act(() => {
      read.setConversationId?.(X);
    });
    await act(async () => {
      resolveAbort({
        success: true,
        aborted: X,
        generationProtocolVersion: 2,
        savedTurn: {
          requestMessage: { messageId: 'first-user', parentMessageId: NO_PARENT, createdAt: 'c1' },
          responseMessage: {
            messageId: 'saved-first-reply',
            parentMessageId: 'first-user',
            createdAt: 'c2',
          },
        },
      });
      await stopPromise;
    });
    await waitFor(() => expect(read.submission?.()?.userMessage.text).toBe(interruptItem.text));
    const sent = read.submission?.() as TSubmission & { expectedPredecessorCreatedAt?: number };
    expect(refusal()).toBeUndefined();
    expect(sent.conversation?.conversationId).toBe(X);
    expect(sent.userMessage.parentMessageId).toBe('saved-first-reply');
    // The server's predecessor guard still applies to this conversation.
    expect(sent.expectedPredecessorCreatedAt).toBe(41);
  });

  it.each([
    ['the new-chat key', NEW],
    ['the stream id key', RESOLVED],
  ])(
    'sees the interrupt arm under %s when the FINAL carries the stream id',
    async (_label, armKey) => {
      const hydrated = {
        ...firstSubmission,
        conversation: { conversationId: RESOLVED },
      } as unknown as TSubmission;
      const { result, read } = mount({
        conversationId: NEW,
        cacheKey: NEW,
        messages: [firstUser, firstPlaceholder],
        submission: firstSubmission,
        interrupt: interruptItem,
        armKey,
      });
      act(() => {
        void result.current.helpers.stopGenerating();
      });
      act(() => {
        result.current.events.finalHandler(
          earlyAbortFinal('Write three sentences about tides.', ['an excerpt']),
          hydrated as never,
        );
      });
      expect(read.stoppedText?.(NEW)).toBeUndefined();
      expect(getDraft(getConversationDraftId(INDEX, NEW)) ?? '').toBe('');
    },
  );

  it.each([
    ['at the root', ''],
    ['under a /sub base path', '/sub'],
  ])(
    "drains a new chat's interrupt after a saved first-turn Stop %s (created handled, route still /c/new)",
    async (_label, base) => {
      setBase(base);
      const X = 'server-chat-x';
      const savedUser = { ...firstUser, conversationId: X } as TMessage;
      const savedPlaceholder = { ...firstPlaceholder, conversationId: X } as TMessage;
      const { result, read, resolveAbort, queryClient } = mount({
        conversationId: NEW,
        atomConversationId: X,
        cacheKey: NEW,
        messages: [savedUser, savedPlaceholder],
        submission: firstSubmission,
        interrupt: interruptItem,
      });
      queryClient.setQueryData([QueryKeys.messages, X], [savedUser, savedPlaceholder]);
      /** At the root useResumableSSE stamps the saved id into the address bar
       *  (replaceState). Under a base it does not (it is not base-aware), so the
       *  address bar is still `${base}/c/new`. */
      window.history.replaceState(
        null,
        '',
        base === '' ? `/c/${X}?endpoint=agents` : `${base}/c/${NEW}?endpoint=agents`,
      );
      mockResetSubagentAtoms.mockClear();
      mockResetPtcAtoms.mockClear();
      let stopPromise: Promise<void> | undefined;
      act(() => {
        stopPromise = result.current.helpers.stopGenerating();
      });
      await act(async () => {
        resolveAbort({
          success: true,
          aborted: X,
          generationProtocolVersion: 2,
          savedTurn: {
            requestMessage: {
              messageId: 'first-user',
              parentMessageId: NO_PARENT,
              createdAt: 'c1',
            },
            responseMessage: {
              messageId: 'saved-first-reply',
              parentMessageId: 'first-user',
              createdAt: 'c2',
            },
          },
        });
        await stopPromise;
      });
      await waitFor(() => expect(read.submission?.()?.userMessage.text).toBe(interruptItem.text));
      const sent = read.submission?.() as TSubmission & { expectedPredecessorCreatedAt?: number };
      expect(refusal()).toBeUndefined();
      expect(read.path).toBe(`/c/${X}`);
      expect(sent.conversation?.conversationId).toBe(X);
      expect(sent.userMessage.parentMessageId).toBe('saved-first-reply');
      expect(sent.expectedPredecessorCreatedAt).toBe(41);
      expect(read.search).toBe('?endpoint=agents');
      // The move keeps the stopped run's live subagent/PTC state, like the FINAL's.
      expect(mockResetSubagentAtoms).not.toHaveBeenCalled();
      expect(mockResetPtcAtoms).not.toHaveBeenCalled();
    },
  );

  it.each([
    ['at the root', ''],
    ['under a /sub base path', '/sub'],
  ])(
    'does not pull the user back when they opened another chat before the abort response (%s)',
    async (_label, base) => {
      setBase(base);
      const X = 'server-chat-x';
      const savedUser = { ...firstUser, conversationId: X } as TMessage;
      const savedPlaceholder = { ...firstPlaceholder, conversationId: X } as TMessage;
      const { result, read, resolveAbort, queryClient } = mount({
        conversationId: NEW,
        atomConversationId: X,
        cacheKey: NEW,
        messages: [savedUser, savedPlaceholder],
        submission: firstSubmission,
      });
      queryClient.setQueryData([QueryKeys.messages, X], [savedUser, savedPlaceholder]);
      // Reachable state: the saved id at the root, still /c/new under a base.
      window.history.replaceState(null, '', base === '' ? `/c/${X}` : `${base}/c/${NEW}`);
      mockResetSubagentAtoms.mockClear();
      let stopPromise: Promise<void> | undefined;
      act(() => {
        stopPromise = result.current.helpers.stopGenerating();
      });
      // Sidebar click: useNavigateToConvo clears the submission and navigates.
      act(() => {
        read.setSubmission?.(null);
        read.navigate?.('/c/other-chat');
        window.history.replaceState(null, '', `${base}/c/other-chat`);
      });
      await act(async () => {
        resolveAbort({
          success: true,
          aborted: X,
          generationProtocolVersion: 2,
          savedTurn: {
            requestMessage: {
              messageId: 'first-user',
              parentMessageId: NO_PARENT,
              createdAt: 'c1',
            },
            responseMessage: {
              messageId: 'saved-first-reply',
              parentMessageId: 'first-user',
              createdAt: 'c2',
            },
          },
        });
        await stopPromise;
      });
      expect(read.path).toBe('/c/other-chat');
      expect(window.location.pathname).toBe(`${base}/c/other-chat`);
      // A real switch still resets the live subagent state.
      expect(mockResetSubagentAtoms).toHaveBeenCalled();
    },
  );

  it.each([
    ['at the root', ''],
    ['under a /sub base path', '/sub'],
  ])(
    'leaves the address bar on the new chat after a first-turn early abort (%s)',
    async (_label, base) => {
      setBase(base);
      /** At the root the address bar holds the stamped stream id, which this
       *  branch puts back to /c/new. Under a base no stamp happens, so it stays
       *  on `${base}/c/new` and the branch has nothing to undo. */
      window.history.replaceState(
        null,
        '',
        base === '' ? `/c/${RESOLVED}?endpoint=agents` : `${base}/c/${NEW}?endpoint=agents`,
      );
      const { result, resolveAbort } = mount({
        conversationId: NEW,
        cacheKey: NEW,
        messages: [firstUser, firstPlaceholder],
        submission: firstSubmission,
      });
      let stopPromise: Promise<void> | undefined;
      act(() => {
        stopPromise = result.current.helpers.stopGenerating();
      });
      await act(async () => {
        resolveAbort(earlyAbortBody);
        await stopPromise;
      });
      expect(window.location.pathname).toBe(`${base}/c/${NEW}`);
      expect(window.location.search).toBe('?endpoint=agents');
    },
  );

  it('does not move the route for a second pane (only the primary pane owns it)', async () => {
    const X = 'server-chat-x';
    const savedUser = { ...firstUser, conversationId: X } as TMessage;
    const savedPlaceholder = { ...firstPlaceholder, conversationId: X } as TMessage;
    const { result, read, resolveAbort, queryClient } = mount({
      conversationId: NEW,
      atomConversationId: X,
      cacheKey: NEW,
      messages: [savedUser, savedPlaceholder],
      submission: firstSubmission,
      paneIndex: 1,
    });
    queryClient.setQueryData([QueryKeys.messages, X], [savedUser, savedPlaceholder]);
    window.history.replaceState(null, '', `/c/${X}`);
    let stopPromise: Promise<void> | undefined;
    act(() => {
      stopPromise = result.current.helpers.stopGenerating();
    });
    await act(async () => {
      resolveAbort({
        success: true,
        aborted: X,
        generationProtocolVersion: 2,
        savedTurn: {
          requestMessage: { messageId: 'first-user', parentMessageId: NO_PARENT, createdAt: 'c1' },
          responseMessage: {
            messageId: 'saved-first-reply',
            parentMessageId: 'first-user',
            createdAt: 'c2',
          },
        },
      });
      await stopPromise;
    });
    expect(read.path).toBe(`/c/${NEW}`);
  });

  it('decides interrupt-and-send from the arm held at Stop, not one the drain already consumed', async () => {
    const { result, read, resolveAbort } = mount({
      conversationId: NEW,
      cacheKey: NEW,
      messages: [firstUser, firstPlaceholder],
      submission: firstSubmission,
      interrupt: interruptItem,
    });
    let stopPromise: Promise<void> | undefined;
    act(() => {
      stopPromise = result.current.helpers.stopGenerating();
    });
    // The drain took the arm (off a FINAL) before the abort response returned.
    act(() => {
      read.clearArm?.();
    });
    await act(async () => {
      resolveAbort(earlyAbortBody);
      await stopPromise;
    });
    expect(read.stoppedText?.(NEW)).toBeUndefined();
    expect(getDraft(getConversationDraftId(INDEX, NEW)) ?? '').toBe('');
  });

  it('restores a plain Stop once when the FINAL wins, merging staged quotes, and the late response adds nothing', async () => {
    const { result, read, cached, resolveAbort } = mount({
      conversationId: NEW,
      cacheKey: NEW,
      messages: [firstUser, firstPlaceholder],
      submission: firstSubmission,
      stagedQuotes: ['staged excerpt'],
    });
    let stopPromise: Promise<void> | undefined;
    act(() => {
      stopPromise = result.current.helpers.stopGenerating();
    });
    act(() => {
      result.current.events.finalHandler(
        earlyAbortFinal('Write three sentences about tides.', ['an excerpt']),
        firstSubmission as never,
      );
      read.setRunEnd?.(runEndAfterFinal(RESOLVED, true));
    });
    expect(read.stoppedText?.(NEW)).toBe('Write three sentences about tides.');
    expect(getDraft(getConversationDraftId(INDEX, NEW))).toBe('Write three sentences about tides.');
    expect(read.quotes?.(NEW)).toEqual(['staged excerpt', 'an excerpt']);
    await act(async () => {
      resolveAbort(earlyAbortBody);
      await stopPromise;
    });
    expect(cached()).toEqual([]);
    expect(read.quotes?.(NEW)).toEqual(['staged excerpt', 'an excerpt']);
    expect(read.path).toBe(`/c/${NEW}`);
  });

  it('keeps a saved chat when the FINAL of an early-aborted regenerate of its first reply wins', async () => {
    const priorUser = {
      messageId: 'prior-user',
      parentMessageId: NO_PARENT,
      conversationId: CONVO,
      isCreatedByUser: true,
      text: 'Earlier',
      createdAt: '2026-12-05T10:00:00.000Z',
    } as unknown as TMessage;
    const priorReply = {
      messageId: 'prior-reply',
      parentMessageId: 'prior-user',
      conversationId: CONVO,
      isCreatedByUser: false,
      text: 'Earlier answer',
      content: [{ type: 'text', text: 'Earlier answer' }],
      createdAt: '2026-12-05T10:00:01.000Z',
    } as unknown as TMessage;
    const regenPlaceholder = {
      messageId: 'prior-reply_',
      parentMessageId: 'prior-user',
      conversationId: CONVO,
      isCreatedByUser: false,
      unfinished: false,
      text: '',
      content: [],
    } as unknown as TMessage;
    const regenSubmission = {
      isRegenerate: true,
      userMessage: { ...priorUser, quotes: ['saved excerpt'] },
      initialResponse: { messageId: 'prior-reply_', parentMessageId: 'prior-user' },
      messages: [priorUser],
      regenerateMessages: [priorUser, priorReply],
      conversation: { conversationId: CONVO },
    } as unknown as TSubmission;
    const { result, read, cached, resolveAbort } = mount({
      conversationId: CONVO,
      cacheKey: CONVO,
      messages: [priorUser, regenPlaceholder],
      submission: regenSubmission,
    });
    let stopPromise: Promise<void> | undefined;
    act(() => {
      stopPromise = result.current.helpers.stopGenerating();
    });
    act(() => {
      result.current.events.finalHandler(
        earlyAbortFinal('Earlier', ['saved excerpt']),
        regenSubmission as never,
      );
      read.setRunEnd?.(runEndAfterFinal(CONVO, false));
    });
    expect(read.path).toBe(`/c/${CONVO}`);
    expect(cached().map((msg) => msg.messageId)).toEqual(['prior-user', 'prior-reply']);
    expect(read.stoppedText?.(CONVO)).toBeUndefined();
    expect(getDraft(getConversationDraftId(INDEX, CONVO)) ?? '').toBe('');
    expect(read.quotes?.(CONVO)).toEqual([]);
    await act(async () => {
      resolveAbort({ ...earlyAbortBody, aborted: CONVO });
      await stopPromise;
    });
    await waitFor(() => expect(read.submission?.()).toBeNull());
    act(() => {
      result.current.helpers.ask({ text: 'Next question' });
    });
    expect(refusal()).toBeUndefined();
    expect(read.submission?.()?.userMessage.parentMessageId).toBe('prior-reply');
  });
});
