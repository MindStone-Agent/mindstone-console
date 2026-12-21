/**
 * The header of the chat a new agent opens (console #250): the real model selector, its real chat
 * provider, its real selection effects and model list, and the real new-chat path, with the
 * gateway's answers stubbed. An Admin is in a chat on another agent, opens New agent from the model
 * menu and saves. The names route keeps its answer for ten seconds, so the names read the create
 * starts still lacks the new agent. From the moment the new chat renders, the selected-model button
 * names the new agent: never the previous agent, never the raw `mindstone/<id>`. Every commit's
 * header text is recorded beside the conversation it belongs to.
 */
import React, { Profiler } from 'react';
import { MemoryRouter } from 'react-router-dom';
import { RecoilRoot, useRecoilValue } from 'recoil';
import userEvent from '@testing-library/user-event';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import type { TConversation } from 'librechat-data-provider';
import { adminAgent, adminOptions } from 'test/agentsFixtures';
import { renderWithQueryClient } from 'test/queryClient';
import { stubRequests } from 'test/agentsSpec';
import ModelSelector from '../ModelSelector';
import store from '~/store';

let mockStub: ReturnType<typeof stubRequests>;
jest.mock('librechat-data-provider', () => ({
  ...jest.requireActual('librechat-data-provider'),
  request: {
    get: (url: string) => mockStub.request.get(url),
    post: (url: string, body?: unknown) => mockStub.request.post(url, body),
    put: (url: string, body?: unknown) => mockStub.request.put(url, body),
    patch: (url: string, body?: unknown) => mockStub.request.patch(url, body),
    delete: (url: string) => mockStub.request.delete(url),
  },
}));

/** The model list the Console reads for each endpoint (/api/models). */
let mockModels: Record<string, string[]> = {};
jest.mock('librechat-data-provider/react-query', () => {
  const { useQuery } = jest.requireActual('@tanstack/react-query');
  return {
    ...jest.requireActual('librechat-data-provider/react-query'),
    // As the real hook: one query for the page, read again when a write invalidates it.
    useGetModelsQuery: () =>
      useQuery(['models'], async () => ({ ...mockModels }), {
        staleTime: Infinity,
        refetchOnMount: false,
        refetchOnWindowFocus: false,
      }),
  };
});

jest.mock('~/hooks', () => ({
  useLocalize: () => jest.requireActual('test/agentsSpec').localizeEnglish,
  useAuthContext: () => ({ user: { id: 'u1', role: 'ADMIN' } }),
  useFavorites: () => ({
    isFavoriteModel: () => false,
    toggleFavoriteModel: jest.fn(),
    isFavoriteAgent: () => false,
    toggleFavoriteAgent: jest.fn(),
  }),
  useHasAccess: () => true,
  useKeyDialog: () => ({
    keyDialogOpen: false,
    keyDialogEndpoint: null,
    onOpenChange: jest.fn(),
    handleOpenKeyDialog: jest.fn(),
  }),
  // The real selection effects, model list and new-chat path: the header is made of them.
  useSelectorEffects: (...args: unknown[]) =>
    jest.requireActual('~/hooks/Endpoint/useSelectorEffects').default(...args),
  useEndpoints: (...args: unknown[]) =>
    jest.requireActual('~/hooks/Endpoint/useEndpoints').useEndpoints(...args),
  useNewConvo: (...args: unknown[]) => jest.requireActual('~/hooks/useNewConvo').default(...args),
  useGetConversation: (...args: unknown[]) =>
    jest.requireActual('~/hooks/Conversations/useGetConversation').default(...args),
}));
// The selection effects set options only for the agents and assistants endpoints, never MindStone.
jest.mock('~/hooks/Conversations/useSetIndexOptions', () => () => ({
  setOption: () => () => undefined,
}));
jest.mock('~/hooks/useKeyboardShortcuts', () => ({
  useShortcutAriaKey: () => undefined,
  useShortcutHint: (_name: string, text: string) => text,
}));
jest.mock('~/Providers', () => ({
  ...jest.requireActual('~/Providers'),
  useAgentsMapContext: () => undefined,
  useAssistantsMapContext: () => undefined,
  useLiveAnnouncer: () => ({ announcePolite: jest.fn() }),
}));
jest.mock('~/data-provider', () => ({
  ...jest.requireActual('~/data-provider'),
  useGetStartupConfig: () => ({ data: undefined }),
  useGetEndpointsQuery: (options?: { select?: (data: unknown) => unknown }) => {
    const data = { MindStone: { type: 'custom', order: 0, userProvide: false } };
    return { data: options?.select ? options.select(data) : data };
  },
  useDeleteFilesMutation: () => ({ mutateAsync: jest.fn() }),
  useListAgentsQuery: () => ({ data: null }),
}));
jest.mock('~/components/Input/SetKeyDialog', () => ({ SetKeyDialog: () => null }));
jest.mock('~/hooks/Input/useSelectMention', () => () => ({
  onSelectEndpoint: jest.fn(),
  onSelectSpec: jest.fn(),
}));
const mockShowToast = jest.fn();
jest.mock('@librechat/client', () => ({
  ...jest.requireActual('@librechat/client'),
  useToastContext: () => ({ showToast: mockShowToast }),
}));

const NAMES = '/api/mindstone-model-names';
const ADMIN = '/api/mindstone/admin/agents';
const NEW_ID = 'header-watch-bot';
const NEW_MODEL = `mindstone/${NEW_ID}`;
const NEW_NAME = 'Header Watch Bot';
const HELD_NAME = 'Held Bot';
const BEFORE = { 'mindstone/default': 'Juniper', 'mindstone/held-bot': HELD_NAME };

/** The open chat: a conversation on another agent. */
const OPEN = {
  conversationId: 'c1',
  endpoint: 'MindStone' as TConversation['endpoint'],
  endpointType: 'custom',
  model: 'mindstone/held-bot',
  title: 'Pump checks',
  createdAt: '2026-12-20T00:00:00.000Z',
  updatedAt: '2026-12-20T00:00:00.000Z',
} as TConversation;

/** What the names route answers now. */
let namesAnswer: Record<string, string> = BEFORE;
/** While set, each names read waits here until the test releases it. */
let holdNames = false;
let heldNames: Array<() => void> = [];

function names() {
  const answer = () => ({ names: { ...namesAnswer }, descriptions: {} });
  if (!holdNames) return answer();
  return new Promise((resolve) => {
    heldNames.push(() => resolve(answer()));
  });
}

/** Answers every names read held so far with the route's answer as it is now. */
async function releaseNames() {
  const waiting = heldNames;
  heldNames = [];
  await act(async () => {
    waiting.forEach((release) => release());
  });
}

function serve() {
  mockStub = stubRequests({
    [`GET ${NAMES}`]: names,
    [`GET ${ADMIN}/options`]: adminOptions(),
    [`GET ${ADMIN}`]: { ok: true, agents: [] },
    [`POST ${ADMIN}`]: () => {
      // The gateway lists the new agent from now on; the names route's cached answer doesn't yet.
      mockModels = { MindStone: [...(mockModels.MindStone ?? []), NEW_MODEL] };
      return { ok: true, agent: adminAgent({ id: NEW_ID, name: NEW_NAME, pairView: [] }) };
    },
  });
}

/** One commit of the page: what the header read and which chat was on screen. */
type Shot = { header: string | null; conversationId?: string | null; model?: string | null };
let shots: Shot[] = [];
let conversation: TConversation | null = null;

function ChatProbe() {
  conversation = useRecoilValue(store.conversationByIndex(0));
  return null;
}

function snap() {
  shots.push({
    header: document.querySelector('[data-testid="model-selector-name"]')?.textContent ?? null,
    conversationId: conversation?.conversationId,
    model: conversation?.model,
  });
}

function renderPage() {
  return renderWithQueryClient(
    <Profiler id="page" onRender={snap}>
      <RecoilRoot initializeState={({ set }) => set(store.conversationByIndex(0), OPEN)}>
        <MemoryRouter initialEntries={['/c/c1']}>
          <ChatProbe />
          <ModelSelector startupConfig={undefined} />
        </MemoryRouter>
      </RecoilRoot>
    </Profiler>,
  );
}

const header = () => screen.getByTestId('model-selector-name').textContent;
const pause = (ms: number) => act(() => new Promise<void>((resolve) => setTimeout(resolve, ms)));

/** Opens the model menu, then New agent, and types the new agent's name. */
async function openNewAgentForm() {
  await act(async () => {
    fireEvent.click(screen.getByTestId('model-selector-button'));
  });
  const row = await waitFor(() => {
    const found = document.getElementById('endpoint-MindStone-menu');
    expect(found).not.toBeNull();
    return found as HTMLElement;
  });
  await act(async () => {
    fireEvent.click(row);
  });
  const menu = await waitFor(() => {
    const found = screen
      .getAllByRole('listbox')
      .find((list) => within(list).queryByTestId('mindstone-new-agent'));
    expect(found).toBeDefined();
    return found as HTMLElement;
  });
  await userEvent.click(within(menu).getByTestId('mindstone-new-agent'));
  await screen.findByTestId('ms-agent-form');
  fireEvent.change(screen.getByTestId('ms-agent-name-input'), { target: { value: NEW_NAME } });
}

beforeEach(() => {
  jest.clearAllMocks();
  mockModels = { MindStone: ['mindstone/default', 'mindstone/held-bot'] };
  namesAnswer = BEFORE;
  holdNames = false;
  heldNames = [];
  shots = [];
  conversation = null;
  serve();
});

/** The headers of every commit from `from` on, starting at the first that shows the new chat. */
function headersOnceNewChat(from: number) {
  const after = shots.slice(from);
  const first = after.findIndex((shot) => shot.model === NEW_MODEL);
  expect(first).toBeGreaterThanOrEqual(0);
  return after.slice(first).map((shot) => shot.header);
}

/** Saves the form and waits for the new chat. */
async function saveAndOpenChat() {
  await act(async () => {
    fireEvent.click(screen.getByTestId('ms-agent-form-save'));
  });
  await waitFor(() => expect(conversation?.model).toBe(NEW_MODEL));
  expect(conversation?.conversationId).toBe('new');
}

describe("the new agent's chat header (#250)", () => {
  it('from the moment the new chat renders, the header never reads the previous agent', async () => {
    renderPage();
    await waitFor(() => expect(header()).toBe(HELD_NAME));
    await openNewAgentForm();
    // The names route already names the new agent: only the selection is in question here.
    namesAnswer = { ...BEFORE, [NEW_MODEL]: NEW_NAME };
    const fromSave = shots.length;
    await saveAndOpenChat();
    expect(header()).toBe(NEW_NAME);
    await pause(300);
    expect(header()).toBe(NEW_NAME);
    const headers = headersOnceNewChat(fromSave);
    expect(headers).not.toContain(HELD_NAME);
    expect(headers).toEqual(headers.map(() => NEW_NAME));
  });

  it("while the names route's kept answer lacks the new agent, the header names it from its chat's first render, never by its id", async () => {
    const { client } = renderPage();
    await waitFor(() => expect(header()).toBe(HELD_NAME));
    await openNewAgentForm();

    // The names read the create starts is held; the route's kept answer still lacks the agent.
    holdNames = true;
    await act(async () => {
      fireEvent.click(screen.getByTestId('ms-agent-form-save'));
    });
    await waitFor(() => expect(heldNames.length).toBeGreaterThan(0));
    await pause(300);
    // The create waits for that read: the chat doesn't open while it is held.
    expect(conversation?.conversationId).toBe('c1');
    expect(header()).toBe(HELD_NAME);

    const fromSave = shots.length;
    await releaseNames();
    await waitFor(() => expect(conversation?.model).toBe(NEW_MODEL));
    expect(conversation?.conversationId).toBe('new');
    expect(header()).toBe(NEW_NAME);
    // Past the selection effects' own wait: the header still names the new agent.
    await pause(300);
    expect(header()).toBe(NEW_NAME);

    // The next names read, held, then answering with the agent named.
    namesAnswer = { ...BEFORE, [NEW_MODEL]: NEW_NAME };
    const next = client.invalidateQueries(['mindstoneModelNames']);
    await waitFor(() => expect(heldNames.length).toBeGreaterThan(0));
    expect(header()).toBe(NEW_NAME);
    await releaseNames();
    await act(async () => {
      await next;
    });
    expect(header()).toBe(NEW_NAME);

    const headers = headersOnceNewChat(fromSave);
    expect(headers).toEqual(headers.map(() => NEW_NAME));
    expect(shots.map((shot) => shot.header)).not.toContain(NEW_MODEL);
  });

  it("a name the names route already gives the new agent is the one shown, not the create's", async () => {
    renderPage();
    await waitFor(() => expect(header()).toBe(HELD_NAME));
    await openNewAgentForm();
    // The route tells two agents of one name apart by adding the id: that is the name to show.
    const routeName = `${NEW_NAME} (${NEW_ID})`;
    namesAnswer = { ...BEFORE, [NEW_MODEL]: routeName };
    const fromSave = shots.length;
    await saveAndOpenChat();
    await pause(300);
    expect(header()).toBe(routeName);
    const headers = headersOnceNewChat(fromSave);
    expect(headers).toEqual(headers.map(() => routeName));
  });
});
