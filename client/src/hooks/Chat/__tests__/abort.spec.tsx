import React from 'react';
import { Constants, QueryKeys } from 'librechat-data-provider';
import { RecoilRoot, useSetRecoilState, useRecoilValue } from 'recoil';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, render, renderHook, screen, waitFor } from '@testing-library/react';
import type { TSubmission, TConversation, TMessage } from 'librechat-data-provider';
import type { DrainAfterAbort, RunEnd } from '~/store/families';
import StoppedBeforeReply, {
  isStoppedBeforeReply,
} from '~/components/Chat/Messages/Content/StoppedBeforeReply';
import useChatHelpers from '../useChatHelpers';
import { useAbortCleanup } from '../abort';
import store from '~/store';

const mockAbortMutateAsync = jest.fn();
const mockConvertSteersToQueued = jest.fn();

/** stopGenerating moves a saved first turn off /c/new (#100); these harnesses
 *  render without a router. */
jest.mock('react-router-dom', () => ({
  ...jest.requireActual('react-router-dom'),
  useNavigate: () => jest.fn(),
}));

jest.mock('~/data-provider', () => ({
  useGetStartupConfig: () => ({ data: undefined }),
  useAbortStreamMutation: () => ({ mutateAsync: mockAbortMutateAsync }),
  supportsGenerationProtocolV2: (value: unknown) =>
    value != null &&
    typeof value === 'object' &&
    (value as { generationProtocolVersion?: unknown }).generationProtocolVersion === 2,
}));

jest.mock('~/hooks/Messages/useLatestMessage', () => ({
  useLatestMessage: () => null,
  useLatestMessageId: () => null,
}));

jest.mock('~/hooks/Chat/useChatFunctions', () => ({
  __esModule: true,
  default: () => ({ ask: jest.fn(), regenerate: jest.fn() }),
}));

jest.mock('~/hooks/useNewConvo', () => ({
  __esModule: true,
  default: () => ({ newConversation: jest.fn() }),
}));

jest.mock('~/hooks/Chat/useSteerConvert', () => ({
  __esModule: true,
  default: () => mockConvertSteersToQueued,
}));

const INDEX = 0;
const OTHER_INDEX = 1;

const submission = (id: string) =>
  ({ userMessage: { messageId: id, text: id } }) as unknown as TSubmission;

function setup() {
  const handles: {
    captureSubmission?: ReturnType<typeof useAbortCleanup>['captureSubmission'];
    clearSubmissionsUnlessReplaced?: ReturnType<
      typeof useAbortCleanup
    >['clearSubmissionsUnlessReplaced'];
    setSubmission?: (value: TSubmission | null) => void;
    setOtherSubmission?: (value: TSubmission | null) => void;
  } = {};
  const current: { submission: TSubmission | null; otherSubmission: TSubmission | null } = {
    submission: null,
    otherSubmission: null,
  };

  function Harness() {
    const cleanup = useAbortCleanup(INDEX);
    handles.captureSubmission = cleanup.captureSubmission;
    handles.clearSubmissionsUnlessReplaced = cleanup.clearSubmissionsUnlessReplaced;
    handles.setSubmission = useSetRecoilState(store.submissionByIndex(INDEX));
    handles.setOtherSubmission = useSetRecoilState(store.submissionByIndex(OTHER_INDEX));
    current.submission = useRecoilValue(store.submissionByIndex(INDEX));
    current.otherSubmission = useRecoilValue(store.submissionByIndex(OTHER_INDEX));
    return null;
  }

  const wrapper = ({ children }: { children: React.ReactNode }) => (
    <RecoilRoot
      initializeState={({ set }) => {
        // clearAllSubmissions iterates the registered conversation keys.
        set(store.conversationKeysAtom, [INDEX, OTHER_INDEX]);
      }}
    >
      <Harness />
      {children}
    </RecoilRoot>
  );
  renderHook(() => null, { wrapper });
  return { handles, current };
}

describe('useAbortCleanup', () => {
  it('clears all submissions when the captured submission is still current', async () => {
    const { handles, current } = setup();
    const aborted = submission('aborted-run');

    act(() => {
      handles.setSubmission!(aborted);
      handles.setOtherSubmission!(submission('added-pane'));
    });

    const captured = handles.captureSubmission!();
    expect(captured).toBe(aborted);

    act(() => {
      handles.clearSubmissionsUnlessReplaced!(captured);
    });

    await waitFor(() => expect(current.submission).toBeNull());
    expect(current.otherSubmission).toBeNull();
  });

  it('keeps a submission that replaced the aborted one while the abort was in flight', async () => {
    const { handles, current } = setup();
    const aborted = submission('aborted-run');
    const nextRun = submission('interrupt-follow-up');

    act(() => {
      handles.setSubmission!(aborted);
    });
    const captured = handles.captureSubmission!();

    // The final SSE fired the interrupt drain and started the next run
    // before the abort HTTP response resolved.
    act(() => {
      handles.setSubmission!(nextRun);
    });
    act(() => {
      handles.clearSubmissionsUnlessReplaced!(captured);
    });

    await new Promise((resolve) => setTimeout(resolve, 25));
    expect(current.submission).toBe(nextRun);
  });

  it('keeps a new submission even when the abort started with none captured', async () => {
    const { handles, current } = setup();
    const nextRun = submission('drained-after-abort');

    const captured = handles.captureSubmission!();
    expect(captured).toBeNull();

    act(() => {
      handles.setSubmission!(nextRun);
    });
    act(() => {
      handles.clearSubmissionsUnlessReplaced!(captured);
    });

    await new Promise((resolve) => setTimeout(resolve, 25));
    expect(current.submission).toBe(nextRun);
  });

  it('still clears when the submission was already nulled elsewhere', async () => {
    const { handles, current } = setup();
    const aborted = submission('aborted-run');

    act(() => {
      handles.setSubmission!(aborted);
      handles.setOtherSubmission!(submission('added-pane'));
    });
    const captured = handles.captureSubmission!();

    act(() => {
      handles.setSubmission!(null);
    });
    act(() => {
      handles.clearSubmissionsUnlessReplaced!(captured);
    });

    await waitFor(() => expect(current.otherSubmission).toBeNull());
    expect(current.submission).toBeNull();
  });
});

describe('useChatHelpers stopGenerating (abort steer targeting)', () => {
  const observed: { runEnd: RunEnd | null; drainAfterAbort: DrainAfterAbort | false } = {
    runEnd: null,
    drainAfterAbort: false,
  };

  function setupStop(conversationId: string, generationCreatedAt: number | null = 41) {
    let setDrainAfterAbort: ((value: DrainAfterAbort | false) => void) | undefined;
    function RunEndProbe() {
      observed.runEnd = useRecoilValue(store.runEndByIndex(INDEX));
      observed.drainAfterAbort = useRecoilValue(store.drainAfterAbortByIndex(INDEX));
      setDrainAfterAbort = useSetRecoilState(store.drainAfterAbortByIndex(INDEX));
      return null;
    }
    const queryClient = new QueryClient();
    const wrapper = ({ children }: { children: React.ReactNode }) => (
      <QueryClientProvider client={queryClient}>
        <RecoilRoot
          initializeState={({ set }) => {
            set(store.conversationByIndex(INDEX), {
              conversationId,
              endpoint: 'agents',
            } as TConversation);
            // Arm interrupt & send so the abort response writes the drain signal.
            set(store.drainAfterAbortByIndex(INDEX), {
              conversationId,
              generationCreatedAt: 41,
            });
            if (generationCreatedAt != null) {
              set(store.activeGenerationCreatedAtByConvoId(conversationId), generationCreatedAt);
              set(store.activeGenerationProtocolVersionByConvoId(conversationId), 2);
            }
          }}
        >
          <RunEndProbe />
          {children}
        </RecoilRoot>
      </QueryClientProvider>
    );
    return {
      ...renderHook(() => useChatHelpers(INDEX), { wrapper }),
      setDrainAfterAbort: (value: DrainAfterAbort | false) => setDrainAfterAbort?.(value),
    };
  }

  beforeEach(() => {
    observed.runEnd = null;
    observed.drainAfterAbort = false;
    mockAbortMutateAsync.mockReset();
    mockConvertSteersToQueued.mockReset();
    jest.spyOn(console, 'log').mockImplementation(() => undefined);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('keeps chips and the drain signal on the new composer while claiming under the resolved id', async () => {
    const pendingSteers = [{ steerId: 's1', text: 'leftover words' }];
    mockAbortMutateAsync.mockResolvedValue({
      success: true,
      aborted: 'convo-resolved',
      pendingSteers,
      generationProtocolVersion: 2,
    });

    const { result } = setupStop(String(Constants.NEW_CONVO));
    await act(async () => {
      await result.current.stopGenerating();
    });

    expect(mockAbortMutateAsync).toHaveBeenCalledWith({
      conversationId: String(Constants.NEW_CONVO),
      generationCreatedAt: 41,
    });
    // The user is still on /c/new (nothing navigated), so the chips and the
    // drain signal key under NEW_CONVO — but the parked server copy lives
    // under the RESOLVED job id and must be claimed there.
    expect(mockConvertSteersToQueued).toHaveBeenCalledWith(
      String(Constants.NEW_CONVO),
      pendingSteers,
      {
        claimParked: true,
        claimConversationId: 'convo-resolved',
        generationProtocolVersion: 2,
      },
    );
    expect(observed.runEnd).toMatchObject({
      conversationId: String(Constants.NEW_CONVO),
      outcome: 'aborted',
      generationCreatedAt: 41,
    });
  });

  it('prefers the response resolved id over the client-held id for an existing conversation', async () => {
    const pendingSteers = [{ steerId: 's2', text: 'other leftover' }];
    mockAbortMutateAsync.mockResolvedValue({
      success: true,
      aborted: 'convo-resolved',
      pendingSteers,
      generationProtocolVersion: 2,
    });

    const { result } = setupStop('convo-held');
    await act(async () => {
      await result.current.stopGenerating();
    });

    expect(mockConvertSteersToQueued).toHaveBeenCalledWith('convo-resolved', pendingSteers, {
      claimParked: true,
      claimConversationId: 'convo-resolved',
      generationProtocolVersion: 2,
    });
    expect(observed.runEnd).toMatchObject({
      conversationId: 'convo-resolved',
      outcome: 'aborted',
      generationCreatedAt: 41,
    });
  });

  it('fences abort to the attached generation epoch', async () => {
    mockAbortMutateAsync.mockResolvedValue({ success: true, aborted: 'convo-held' });

    const { result } = setupStop('convo-held', 41);
    await act(async () => {
      await result.current.stopGenerating();
    });

    expect(mockAbortMutateAsync).toHaveBeenCalledWith({
      conversationId: 'convo-held',
      generationCreatedAt: 41,
    });
  });

  it('does not arm a run-end drain when abort targets a replaced generation', async () => {
    mockAbortMutateAsync.mockRejectedValue({
      response: {
        status: 409,
        data: { code: 'RUN_REPLACED', generationProtocolVersion: 2 },
      },
    });

    const { result } = setupStop('convo-held', 41);
    await act(async () => {
      await result.current.stopGenerating();
    });

    expect(observed.runEnd).toBeNull();
    expect(mockConvertSteersToQueued).not.toHaveBeenCalled();
  });

  it('keeps Stop inert before the generation epoch is known', async () => {
    const { result } = setupStop('convo-held', null);

    await act(async () => {
      await result.current.stopGenerating();
    });

    expect(mockAbortMutateAsync).not.toHaveBeenCalled();
    expect(mockConvertSteersToQueued).not.toHaveBeenCalled();
    expect(observed.runEnd).toBeNull();
    expect(observed.drainAfterAbort).toEqual({
      conversationId: 'convo-held',
      generationCreatedAt: 41,
    });
  });

  it('waits for SSE reconciliation when abort persistence fails', async () => {
    mockAbortMutateAsync.mockResolvedValue({
      success: true,
      aborted: 'convo-held',
      persistenceFailed: true,
      generationProtocolVersion: 2,
    });
    const { result } = setupStop('convo-held');

    await act(async () => {
      await result.current.stopGenerating();
    });

    expect(mockAbortMutateAsync).toHaveBeenCalledWith({
      conversationId: 'convo-held',
      generationCreatedAt: 41,
    });
    expect(mockConvertSteersToQueued).not.toHaveBeenCalled();
    expect(observed.runEnd).toBeNull();
    expect(observed.drainAfterAbort).toBe(false);
  });

  it('does not release the abort-drain queue when natural completion already settled the run', async () => {
    mockAbortMutateAsync.mockResolvedValue({
      success: false,
      settled: true,
      code: 'RUN_ALREADY_SETTLED',
      streamId: 'convo-held',
      terminalStatus: 'complete',
      generationProtocolVersion: 2,
    });
    const { result } = setupStop('convo-held');

    await act(async () => {
      await result.current.stopGenerating();
    });

    expect(mockConvertSteersToQueued).not.toHaveBeenCalled();
    expect(observed.runEnd).toBeNull();
    expect(observed.drainAfterAbort).toBe(false);
  });

  it('does not let a late abort response clear another conversation epoch', async () => {
    let resolveAbort: ((value: unknown) => void) | undefined;
    mockAbortMutateAsync.mockReturnValue(
      new Promise((resolve) => {
        resolveAbort = resolve;
      }),
    );
    const { result, setDrainAfterAbort } = setupStop('convo-a');

    let stopPromise: Promise<void> | undefined;
    act(() => {
      stopPromise = result.current.stopGenerating();
    });
    act(() => {
      setDrainAfterAbort({ conversationId: 'convo-b', generationCreatedAt: 22 });
    });
    await act(async () => {
      resolveAbort?.({
        success: false,
        settled: true,
        code: 'RUN_ALREADY_SETTLED',
        generationProtocolVersion: 2,
      });
      await stopPromise;
    });

    expect(observed.drainAfterAbort).toEqual({
      conversationId: 'convo-b',
      generationCreatedAt: 22,
    });
  });

  it('does not release the armed queue for an unknown abort outcome', async () => {
    mockAbortMutateAsync.mockRejectedValue({ response: { status: 503 } });
    const { result } = setupStop('convo-held');

    await act(async () => {
      await result.current.stopGenerating();
    });

    expect(mockConvertSteersToQueued).not.toHaveBeenCalled();
    expect(observed.runEnd).toBeNull();
    expect(observed.drainAfterAbort).toEqual({
      conversationId: 'convo-held',
      generationCreatedAt: 41,
    });
  });

  it('releases the armed queue only when abort authoritatively returns 404', async () => {
    mockAbortMutateAsync.mockRejectedValue({ response: { status: 404 } });
    const { result } = setupStop('convo-held');

    await act(async () => {
      await result.current.stopGenerating();
    });

    expect(observed.runEnd).toMatchObject({
      conversationId: 'convo-held',
      outcome: 'aborted',
      generationCreatedAt: 41,
    });
  });

  it('falls back to the client-held id when the response carries no resolved id', async () => {
    mockAbortMutateAsync.mockResolvedValue({
      success: true,
      pendingSteers: [],
      generationProtocolVersion: 2,
    });

    const { result } = setupStop('convo-held');
    await act(async () => {
      await result.current.stopGenerating();
    });

    expect(mockConvertSteersToQueued).toHaveBeenCalledWith('convo-held', [], {
      claimParked: true,
      claimConversationId: 'convo-held',
      generationProtocolVersion: 2,
    });
    expect(observed.runEnd).toMatchObject({ conversationId: 'convo-held', outcome: 'aborted' });
  });
});

/**
 * #93: a Stop before the first token. The abort POST resolves with the
 * server's real body, and `clearSubmissionsUnlessReplaced` then tears the SSE
 * down before the abort FINAL (the only frame carrying the saved
 * `unfinished` row) is handled. Seeded with the state the live stream leaves
 * behind: the `created` event put the SERVER-stamped user id in the cache and
 * the preliminary `${userId}_` placeholder under it, while the stored
 * submission still holds the client user id.
 */
describe('useChatHelpers stopGenerating (stop before the first token, #93)', () => {
  const CONVO = 'convo-93';
  const SERVER_USER_ID = 'server-user-id';
  const prior = {
    messageId: 'prior-response',
    parentMessageId: 'prior-user',
    conversationId: CONVO,
    isCreatedByUser: false,
    unfinished: false,
    text: '',
    content: [{ type: 'text', text: '' }],
  } as unknown as TMessage;
  const userRow = {
    messageId: SERVER_USER_ID,
    parentMessageId: prior.messageId,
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
      parentMessageId: prior.messageId,
      text: 'Say hello',
    },
    initialResponse: { messageId: 'client-user-id_', parentMessageId: 'client-user-id' },
    messages: [prior],
    conversation: { conversationId: CONVO },
  } as unknown as TSubmission;

  function setupStoppedRun(messages: TMessage[]) {
    const queryClient = new QueryClient();
    queryClient.setQueryData<TMessage[]>([QueryKeys.messages, CONVO], messages);
    const observedSubmission: { current: TSubmission | null } = { current: null };
    function SubmissionProbe() {
      observedSubmission.current = useRecoilValue(store.submissionByIndex(INDEX));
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
          }}
        >
          <SubmissionProbe />
          {children}
        </RecoilRoot>
      </QueryClientProvider>
    );
    const hook = renderHook(() => useChatHelpers(INDEX, CONVO), { wrapper });
    const cached = () => queryClient.getQueryData<TMessage[]>([QueryKeys.messages, CONVO]) ?? [];
    return { ...hook, cached, observedSubmission };
  }

  beforeEach(() => {
    mockAbortMutateAsync.mockReset();
    mockConvertSteersToQueued.mockReset();
    jest.spyOn(console, 'log').mockImplementation(() => undefined);
    // The body the abort route returned in the live repro.
    mockAbortMutateAsync.mockResolvedValue({
      success: true,
      aborted: CONVO,
      generationProtocolVersion: 2,
    });
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('leaves the blank placeholder labelled "stopped before any reply" once the abort settles', async () => {
    const { result, cached, observedSubmission } = setupStoppedRun([
      prior,
      userRow,
      placeholder([]),
    ]);

    await act(async () => {
      await result.current.stopGenerating();
    });

    await waitFor(() => expect(observedSubmission.current).toBeNull());
    const response = cached().find((msg) => msg.messageId === `${SERVER_USER_ID}_`);
    expect(response).toMatchObject({ unfinished: true, content: [] });
    expect(isStoppedBeforeReply(response, false)).toBe(true);

    render(<>{isStoppedBeforeReply(response, false) && <StoppedBeforeReply />}</>);
    expect(screen.getByTestId('stopped-before-reply')).toBeInTheDocument();
    // Rows from before the run are never touched, even blank ones.
    expect(cached().find((msg) => msg.messageId === prior.messageId)).toBe(prior);
  });

  it('keeps the text of a reply stopped after some output and does not label it', async () => {
    const partial = placeholder([{ type: 'text', text: 'Hello from' }]);
    const { result, cached } = setupStoppedRun([prior, userRow, partial]);

    await act(async () => {
      await result.current.stopGenerating();
    });

    const response = cached().find((msg) => msg.messageId === `${SERVER_USER_ID}_`);
    expect(response).toBe(partial);
    expect(response?.content).toEqual([{ type: 'text', text: 'Hello from' }]);
    expect(isStoppedBeforeReply(response, false)).toBe(false);
  });

  it('leaves the history alone when a newer submission replaced the stopped run', async () => {
    let resolveAbort: ((value: unknown) => void) | undefined;
    mockAbortMutateAsync.mockReturnValue(
      new Promise((resolve) => {
        resolveAbort = resolve;
      }),
    );
    const messages = [prior, userRow, placeholder([])];
    const queryClient = new QueryClient();
    queryClient.setQueryData<TMessage[]>([QueryKeys.messages, CONVO], messages);
    let setSubmission: ((value: TSubmission | null) => void) | undefined;
    function SubmissionSetter() {
      setSubmission = useSetRecoilState(store.submissionByIndex(INDEX));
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
            } as unknown as TConversation);
            set(store.submissionByIndex(INDEX), runSubmission);
            set(store.activeGenerationCreatedAtByConvoId(CONVO), 41);
            set(store.activeGenerationProtocolVersionByConvoId(CONVO), 2);
          }}
        >
          <SubmissionSetter />
          {children}
        </RecoilRoot>
      </QueryClientProvider>
    );
    const { result } = renderHook(() => useChatHelpers(INDEX, CONVO), { wrapper });

    let stopPromise: Promise<void> | undefined;
    act(() => {
      stopPromise = result.current.stopGenerating();
    });
    act(() => {
      setSubmission?.({ ...runSubmission } as TSubmission);
    });
    await act(async () => {
      resolveAbort?.({ success: true, aborted: CONVO, generationProtocolVersion: 2 });
      await stopPromise;
    });

    expect(queryClient.getQueryData([QueryKeys.messages, CONVO])).toBe(messages);
  });
});
