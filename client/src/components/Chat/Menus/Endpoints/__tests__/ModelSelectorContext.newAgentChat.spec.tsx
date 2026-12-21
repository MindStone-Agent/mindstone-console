/**
 * The chat a new agent opens from the header picker's New agent dialog (console #250), with the real
 * selector provider, the real chat provider and the real new-chat path (useNewConvo), against a
 * models list the test serves. The create reads the models list again and then hands the agent on
 * at once, before the page has rendered that read: the chat must still open on the new agent, as a
 * new conversation. When the list the create read doesn't name the agent (it isn't listed yet, or
 * the read failed), no chat opens on any other agent: the conversation stays as it was and a line
 * says the agent was saved.
 */
import React, { useEffect } from 'react';
import { MemoryRouter } from 'react-router-dom';
import { RecoilRoot, useRecoilValue } from 'recoil';
import { act, render, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider, useQueryClient } from '@tanstack/react-query';
import type { TConversation } from 'librechat-data-provider';
import { ModelSelectorProvider, useModelSelectorContext } from '../ModelSelectorContext';
import { ModelSelectorChatProvider } from '../ModelSelectorChatContext';
import store from '~/store';

/** What the gateway's model list answers; `null` makes the read fail. */
let mockServerModels: Record<string, string[]> | null = {};
jest.mock('librechat-data-provider/react-query', () => {
  const actual = jest.requireActual('librechat-data-provider/react-query');
  const { useQuery } = jest.requireActual('@tanstack/react-query');
  return {
    ...actual,
    // As the real hook: key ['models'], staleTime Infinity; the server answer is the test's.
    useGetModelsQuery: () =>
      useQuery(
        ['models'],
        async () => {
          if (mockServerModels === null) {
            throw new Error('models read failed');
          }
          return { ...mockServerModels };
        },
        { staleTime: Infinity, refetchOnMount: false, refetchOnWindowFocus: false },
      ),
  };
});
jest.mock('~/data-provider', () => ({
  ...jest.requireActual('~/data-provider'),
  useGetStartupConfig: () => ({ data: undefined }),
  useGetEndpointsQuery: () => ({ data: { MindStone: { type: 'custom', order: 0 } } }),
  useDeleteFilesMutation: () => ({ mutateAsync: jest.fn() }),
  useListAgentsQuery: () => ({ data: null }),
}));
jest.mock('~/Providers', () => ({
  ...jest.requireActual('~/Providers'),
  useAgentsMapContext: () => undefined,
  useAssistantsMapContext: () => undefined,
  useLiveAnnouncer: () => ({ announcePolite: jest.fn() }),
}));
jest.mock('~/hooks', () => ({
  // The real new-chat path and its own reads; the rest of the selector's hooks are stubs.
  useNewConvo: (...args: unknown[]) => jest.requireActual('~/hooks/useNewConvo').default(...args),
  useGetConversation: (...args: unknown[]) =>
    jest.requireActual('~/hooks/Conversations/useGetConversation').default(...args),
  useHasAccess: () => true,
  useLocalize: () => jest.requireActual('test/agentsSpec').localizeEnglish,
  useSelectorEffects: () => undefined,
  useKeyDialog: () => ({}),
  useEndpoints: () => ({ mappedEndpoints: [], endpointRequiresUserKey: () => false }),
}));
jest.mock('~/hooks/Input/useSelectMention', () => () => ({
  onSelectEndpoint: jest.fn(),
  onSelectSpec: jest.fn(),
}));
const mockShowToast = jest.fn();
jest.mock('@librechat/client', () => ({
  ...jest.requireActual('@librechat/client'),
  useToastContext: () => ({ showToast: mockShowToast }),
}));

/** A custom endpoint's value is its configured name, not an EModelEndpoint member. */
const OPEN = {
  conversationId: 'c1',
  endpoint: 'MindStone' as TConversation['endpoint'],
  model: 'mindstone/default',
  title: 'Pump checks',
  createdAt: '2026-12-20T00:00:00.000Z',
  updatedAt: '2026-12-20T00:00:00.000Z',
} as TConversation;

let api: { created: (agent: { id: string; name?: string }) => void; reread: () => Promise<void> };
let shown: TConversation | null = null;

function Harness() {
  const { handleNewAgentCreated } = useModelSelectorContext();
  const queryClient = useQueryClient();
  shown = useRecoilValue(store.conversationByIndex(0));
  useEffect(() => {
    api = {
      created: handleNewAgentCreated,
      reread: () => queryClient.invalidateQueries(['models']),
    };
  });
  return null;
}

async function renderOpenChat() {
  mockServerModels = { MindStone: ['mindstone/default', 'mindstone/analyst'] };
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
    logger: { log: () => undefined, warn: () => undefined, error: () => undefined },
  });
  render(
    <QueryClientProvider client={client}>
      <RecoilRoot initializeState={({ set }) => set(store.conversationByIndex(0), OPEN)}>
        <MemoryRouter initialEntries={['/c/c1']}>
          <ModelSelectorChatProvider>
            <ModelSelectorProvider startupConfig={undefined}>
              <Harness />
            </ModelSelectorProvider>
          </ModelSelectorChatProvider>
        </MemoryRouter>
      </RecoilRoot>
    </QueryClientProvider>,
  );
  await waitFor(() => expect(client.getQueryData(['models'])).toBeDefined());
}

/** As useAgentsApi.create and AgentForm do it: the models read again, then the agent handed on at once. */
async function createWriter() {
  await act(async () => {
    await api.reread();
    api.created({ id: 'writer', name: 'Writer' });
  });
}

beforeEach(() => {
  jest.clearAllMocks();
  shown = null;
});

describe("the new agent's chat", () => {
  it('opens as a new conversation on mindstone/<id>, after the list the create read is rendered', async () => {
    await renderOpenChat();
    expect(shown?.conversationId).toBe('c1');
    mockServerModels = {
      MindStone: ['mindstone/default', 'mindstone/analyst', 'mindstone/writer'],
    };
    await createWriter();
    await waitFor(() => expect(shown?.conversationId).toBe('new'));
    expect(shown?.endpoint).toBe('MindStone');
    expect(shown?.model).toBe('mindstone/writer');
    expect(mockShowToast).not.toHaveBeenCalled();
  });

  it("a new agent the list doesn't name opens no chat on another agent: the conversation stays and a line says it was saved", async () => {
    await renderOpenChat();
    await createWriter();
    await waitFor(() => expect(mockShowToast).toHaveBeenCalledTimes(1));
    expect(mockShowToast).toHaveBeenCalledWith(
      expect.objectContaining({
        message: 'Writer was saved. You can open it from the model menu.',
      }),
    );
    expect(shown?.conversationId).toBe('c1');
    expect(shown?.model).toBe('mindstone/default');
  });

  it('a failed read of the list opens no chat either, and says the agent was saved', async () => {
    await renderOpenChat();
    mockServerModels = null;
    await createWriter();
    await waitFor(() => expect(mockShowToast).toHaveBeenCalledTimes(1));
    expect(mockShowToast).toHaveBeenCalledWith(
      expect.objectContaining({
        message: 'Writer was saved. You can open it from the model menu.',
      }),
    );
    expect(shown?.conversationId).toBe('c1');
    expect(shown?.model).toBe('mindstone/default');
  });
});
