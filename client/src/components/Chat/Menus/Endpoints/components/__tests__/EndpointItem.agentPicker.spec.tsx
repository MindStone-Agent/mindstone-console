/**
 * The header agent picker for Admins (console #250): the real model selector, its real menus and the
 * real model list for MindStone, with the gateway's answers stubbed. An Admin's MindStone menu lists
 * the agents under "Your agents" and ends with New agent, which opens the agent form in a dialog that
 * outlives the menu. Saving there opens a new chat on the new agent. A User's menu is as before.
 * Stubs follow the agents API fixtures (test/agentsFixtures).
 */
import React from 'react';
import userEvent from '@testing-library/user-event';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import type { TConversation } from 'librechat-data-provider';
import { adminAgent, adminOptions } from 'test/agentsFixtures';
import { renderWithQueryClient } from 'test/queryClient';
import { refusal, stubRequests } from 'test/agentsSpec';
import ModelSelector from '../../ModelSelector';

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

let mockRole = 'ADMIN';
jest.mock('~/hooks', () => ({
  useLocalize: () => jest.requireActual('test/agentsSpec').localizeEnglish,
  useAuthContext: () => ({ user: { id: 'u1', role: mockRole } }),
  useFavorites: () => ({
    isFavoriteModel: () => false,
    toggleFavoriteModel: jest.fn(),
    isFavoriteAgent: () => false,
    toggleFavoriteAgent: jest.fn(),
  }),
  useHasAccess: () => true,
  useSelectorEffects: () => undefined,
  useKeyDialog: () => ({
    keyDialogOpen: false,
    keyDialogEndpoint: null,
    onOpenChange: jest.fn(),
    handleOpenKeyDialog: jest.fn(),
  }),
  useEndpoints: (...args: unknown[]) =>
    jest.requireActual('~/hooks/Endpoint/useEndpoints').useEndpoints(...args),
}));
jest.mock('~/hooks/useKeyboardShortcuts', () => ({
  useShortcutAriaKey: () => undefined,
  useShortcutHint: (_name: string, text: string) => text,
}));
jest.mock('~/Providers', () => ({
  useAgentsMapContext: () => undefined,
  useAssistantsMapContext: () => undefined,
  useLiveAnnouncer: () => ({ announcePolite: jest.fn() }),
}));
jest.mock('~/data-provider', () => ({
  useGetEndpointsQuery: (options?: { select?: (data: unknown) => unknown }) => {
    const data = { MindStone: { type: 'custom', order: 0, userProvide: false } };
    return { data: options?.select ? options.select(data) : data };
  },
  useListAgentsQuery: () => ({ data: null }),
}));
jest.mock('~/components/Input/SetKeyDialog', () => ({ SetKeyDialog: () => null }));

/** The chat the selector belongs to: an open conversation on the default agent. */
const mockNewConversation = jest.fn();
const mockNewConversationAfterRender = jest.fn();
jest.mock('../../ModelSelectorChatContext', () => ({
  ModelSelectorChatProvider: ({ children }: { children: React.ReactNode }) => children,
  useModelSelectorChatContext: () => ({
    endpoint: 'MindStone',
    model: 'mindstone/default',
    spec: null,
    agent_id: null,
    assistant_id: null,
    getConversation: () => ({ conversationId: 'c1' }) as TConversation,
    newConversation: mockNewConversation,
    newConversationAfterRender: mockNewConversationAfterRender,
  }),
}));
const mockShowToast = jest.fn();
jest.mock('@librechat/client', () => ({
  ...jest.requireActual('@librechat/client'),
  useToastContext: () => ({ showToast: mockShowToast }),
}));

/** What a row click does to the open conversation. */
const mockOnSelectEndpoint = jest.fn();
jest.mock('~/hooks/Input/useSelectMention', () => () => ({
  onSelectEndpoint: mockOnSelectEndpoint,
  onSelectSpec: jest.fn(),
}));

const NAMES = '/api/mindstone-model-names';
const ADMIN = '/api/mindstone/admin/agents';
const DEFAULT = adminAgent({ id: 'default', name: 'Juniper', isDefault: true, pairView: [] });
const WRITER = adminAgent({ id: 'writer', name: 'Writer', pairView: [] });

const TWO_AGENTS = {
  names: { 'mindstone/default': 'Juniper', 'mindstone/analyst': 'Threat Analyst' },
  descriptions: {
    'mindstone/default': 'Answers plant questions.',
    'mindstone/analyst': 'Reads alerts.',
  },
};

function serve(over: Record<string, unknown> = {}) {
  mockStub = stubRequests({
    [`GET ${NAMES}`]: TWO_AGENTS,
    [`GET ${ADMIN}/options`]: adminOptions(),
    [`GET ${ADMIN}`]: { ok: true, agents: [DEFAULT] },
    [`POST ${ADMIN}`]: () => {
      // The gateway lists the new agent from now on.
      mockModels = {
        ...mockModels,
        MindStone: [...(mockModels.MindStone ?? []), 'mindstone/writer'],
      };
      return { ok: true, agent: WRITER };
    },
    ...over,
  });
}

function renderSelector() {
  return renderWithQueryClient(<ModelSelector startupConfig={undefined} />);
}

/** Opens the selector, then MindStone's own menu (or, for a single row, leaves it). */
async function openSelector() {
  await act(async () => {
    fireEvent.click(screen.getByTestId('model-selector-button'));
  });
  return (await waitFor(() => {
    const row = document.getElementById('endpoint-MindStone-menu');
    expect(row).not.toBeNull();
    return row;
  })) as HTMLElement;
}

async function openMindStoneMenu() {
  const row = await openSelector();
  await act(async () => {
    fireEvent.click(row);
  });
  return waitFor(() => {
    const menu = screen
      .getAllByRole('listbox')
      .find((list) => within(list).queryByTestId('mindstone-new-agent'));
    expect(menu).toBeDefined();
    return menu as HTMLElement;
  });
}

const optionNames = (list: HTMLElement) =>
  within(list)
    .getAllByRole('option')
    .map((option) => option.textContent ?? '');

beforeEach(() => {
  jest.clearAllMocks();
  mockRole = 'ADMIN';
  mockModels = { MindStone: ['mindstone/default', 'mindstone/analyst'] };
  serve();
});

describe('the header agent picker for Admins', () => {
  it("an Admin's MindStone row opens the agent menu", async () => {
    renderSelector();
    const menu = await openMindStoneMenu();
    expect(within(menu).getByTestId('mindstone-new-agent')).toBeInTheDocument();
    expect(mockOnSelectEndpoint).not.toHaveBeenCalled();
  });

  it('Admin, two agents: the menu is headed Your agents and lists each agent by name with its description', async () => {
    renderSelector();
    const menu = await openMindStoneMenu();
    await waitFor(() => expect(within(menu).getByText('Threat Analyst')).toBeInTheDocument());
    const group = within(menu).queryByRole('group', { name: 'Your agents' });
    expect(group).not.toBeNull();
    const rows = within(group as HTMLElement).getAllByRole('option');
    expect(rows.map((row) => row.textContent)).toEqual([
      expect.stringContaining('Juniper'),
      expect.stringContaining('Threat Analyst'),
    ]);
    expect(rows[0]).toHaveTextContent('Answers plant questions.');
    expect(rows[1]).toHaveTextContent('Reads alerts.');
    // The heading is not a row: nothing to select.
    expect(within(menu).getByText('Your agents')).not.toHaveAttribute('role', 'option');
    // New agent is not one of the agents.
    expect(within(group as HTMLElement).queryByTestId('mindstone-new-agent')).toBeNull();
  });

  it('Admin: New agent is the last row', async () => {
    renderSelector();
    const menu = await openMindStoneMenu();
    await waitFor(() => expect(within(menu).getByText('Threat Analyst')).toBeInTheDocument());
    const names = optionNames(menu);
    expect(names).toHaveLength(3);
    expect(names[2]).toBe('New agent');
  });

  it('Admin: New agent stays last while searching, and the search never hides it', async () => {
    renderSelector();
    const menu = await openMindStoneMenu();
    await waitFor(() => expect(within(menu).getByText('Threat Analyst')).toBeInTheDocument());
    const search = within(menu.parentElement as HTMLElement).queryByRole('combobox') as HTMLElement;
    expect(search).not.toBeNull();
    for (const text of ['Threat', 'zzz no agent']) {
      await act(async () => {
        fireEvent.change(search, { target: { value: text } });
      });
      const names = optionNames(menu);
      expect(names[names.length - 1]).toBe('New agent');
    }
    expect(optionNames(menu)).toEqual(['New agent']);
  });

  it('Admin, only the default agent: the row opens the menu with that agent and New agent', async () => {
    mockModels = { MindStone: ['mindstone/default'] };
    serve({ [`GET ${NAMES}`]: { names: { 'mindstone/default': 'Juniper' }, descriptions: {} } });
    renderSelector();
    const menu = await openMindStoneMenu();
    await waitFor(() => expect(within(menu).getByText('Juniper')).toBeInTheDocument());
    expect(optionNames(menu)).toEqual([expect.stringContaining('Juniper'), 'New agent']);
  });

  it('Admin: a provider model the gateway lists is not a row', async () => {
    mockModels = { MindStone: ['mindstone/default', 'mindstone/analyst', 'provider/model-x'] };
    renderSelector();
    const menu = await openMindStoneMenu();
    await waitFor(() => expect(within(menu).getByText('Threat Analyst')).toBeInTheDocument());
    expect(within(menu).queryByText('provider/model-x')).toBeNull();
    expect(optionNames(menu)).toHaveLength(3);
  });

  it('Admin, names not read yet: rows show ids, New agent is there and opens the dialog', async () => {
    serve({ [`GET ${NAMES}`]: () => new Promise(() => undefined) });
    renderSelector();
    const menu = await openMindStoneMenu();
    expect(within(menu).getByText('mindstone/default')).toBeInTheDocument();
    expect(within(menu).getByText('mindstone/analyst')).toBeInTheDocument();
    await userEvent.click(within(menu).getByTestId('mindstone-new-agent'));
    expect(await screen.findByTestId('ms-new-agent-dialog')).toBeInTheDocument();
  });

  it('choosing New agent closes the menu and leaves the dialog open', async () => {
    renderSelector();
    const menu = await openMindStoneMenu();
    await userEvent.click(within(menu).getByTestId('mindstone-new-agent'));
    await waitFor(() => expect(screen.queryByTestId('mindstone-new-agent')).toBeNull());
    expect(screen.queryAllByRole('listbox')).toHaveLength(0);
    const dialog = screen.queryByTestId('ms-new-agent-dialog');
    expect(dialog).not.toBeNull();
    expect(within(dialog as HTMLElement).getByRole('heading', { name: 'New agent' })).toBeTruthy();
    const form = await within(dialog as HTMLElement).findByTestId('ms-agent-form');
    expect(form).toHaveAttribute('data-scope', 'admin');
    expect(form).toHaveAttribute('data-mode', 'create');
    expect(mockOnSelectEndpoint).not.toHaveBeenCalled();
  });

  it('Save: one POST to /api/mindstone/admin/agents, then the dialog closes and a new chat opens on mindstone/<id>', async () => {
    renderSelector();
    const menu = await openMindStoneMenu();
    await userEvent.click(within(menu).getByTestId('mindstone-new-agent'));
    await screen.findByTestId('ms-agent-form');
    fireEvent.change(screen.getByTestId('ms-agent-name-input'), { target: { value: 'Writer' } });
    await act(async () => {
      fireEvent.click(screen.getByTestId('ms-agent-form-save'));
    });
    await waitFor(() => expect(screen.queryByTestId('ms-new-agent-dialog')).toBeNull());
    expect(mockStub.writes()).toEqual([expect.objectContaining({ method: 'POST', url: ADMIN })]);
    // A new chat, as Try it's Chat with opens: never the open conversation switched in place.
    await waitFor(() => expect(mockNewConversationAfterRender).toHaveBeenCalledTimes(1));
    expect(mockNewConversationAfterRender).toHaveBeenCalledWith({
      preset: { endpoint: 'MindStone', model: 'mindstone/writer' },
    });
    expect(mockNewConversation).not.toHaveBeenCalled();
    expect(mockOnSelectEndpoint).not.toHaveBeenCalled();
  });

  it('a 409 name_taken shows under Name and the dialog stays open', async () => {
    const text = 'Another agent is already called Writer.';
    serve({
      [`POST ${ADMIN}`]: {
        throws: refusal(409, { ok: false, error: text, code: 'name_taken', field: 'name' }),
      },
    });
    renderSelector();
    const menu = await openMindStoneMenu();
    await userEvent.click(within(menu).getByTestId('mindstone-new-agent'));
    await screen.findByTestId('ms-agent-form');
    fireEvent.change(screen.getByTestId('ms-agent-name-input'), { target: { value: 'Writer' } });
    await act(async () => {
      fireEvent.click(screen.getByTestId('ms-agent-form-save'));
    });
    expect(screen.queryByTestId('ms-new-agent-dialog')).not.toBeNull();
    const nameField = screen.getByTestId('ms-agent-name-input').parentElement as HTMLElement;
    await waitFor(() => expect(within(nameField).getByRole('alert')).toHaveTextContent(text));
    expect(screen.getByTestId('ms-new-agent-dialog')).toBeInTheDocument();
    expect(mockNewConversation).not.toHaveBeenCalled();
    expect(mockNewConversationAfterRender).not.toHaveBeenCalled();
  });

  it('Cancel and Escape send no request and leave the selected model as it was', async () => {
    for (const close of ['cancel', 'escape'] as const) {
      const view = renderSelector();
      const menu = await openMindStoneMenu();
      await userEvent.click(within(menu).getByTestId('mindstone-new-agent'));
      const dialog = await screen.findByTestId('ms-new-agent-dialog');
      await within(dialog).findByTestId('ms-agent-form');
      await act(async () => {
        if (close === 'cancel') {
          fireEvent.click(within(dialog).getByTestId('ms-agent-form-cancel'));
        } else {
          fireEvent.keyDown(dialog, { key: 'Escape' });
        }
      });
      await waitFor(() => expect(screen.queryByTestId('ms-new-agent-dialog')).toBeNull());
      expect([close, mockStub.writes()]).toEqual([close, []]);
      expect(mockNewConversation).not.toHaveBeenCalled();
      expect(mockNewConversationAfterRender).not.toHaveBeenCalled();
      expect(mockOnSelectEndpoint).not.toHaveBeenCalled();
      expect(screen.getByTestId('model-selector-button')).toHaveTextContent('Juniper');
      view.unmount();
    }
  });

  it('Escape and outside click while saving do nothing; when the save answers, the chat opens on the new agent', async () => {
    let answer: () => void = () => undefined;
    const answered = new Promise<void>((resolve) => {
      answer = resolve;
    });
    serve({
      [`POST ${ADMIN}`]: async () => {
        await answered;
        mockModels = {
          ...mockModels,
          MindStone: [...(mockModels.MindStone ?? []), 'mindstone/writer'],
        };
        return { ok: true, agent: WRITER };
      },
    });
    renderSelector();
    const menu = await openMindStoneMenu();
    await userEvent.click(within(menu).getByTestId('mindstone-new-agent'));
    await screen.findByTestId('ms-agent-form');
    fireEvent.change(screen.getByTestId('ms-agent-name-input'), { target: { value: 'Writer' } });
    await act(async () => {
      fireEvent.click(screen.getByTestId('ms-agent-form-save'));
    });
    await act(async () => {
      fireEvent.keyDown(screen.getByTestId('ms-new-agent-dialog'), { key: 'Escape' });
    });
    expect(screen.queryByTestId('ms-new-agent-dialog')).not.toBeNull();
    await act(async () => {
      fireEvent.pointerDown(document.body);
    });
    expect(screen.queryByTestId('ms-new-agent-dialog')).not.toBeNull();
    expect(screen.getByTestId('ms-agent-form-cancel')).toBeDisabled();
    await act(async () => {
      answer();
    });
    await waitFor(() => expect(mockNewConversationAfterRender).toHaveBeenCalledTimes(1));
    expect(mockNewConversationAfterRender).toHaveBeenCalledWith({
      preset: { endpoint: 'MindStone', model: 'mindstone/writer' },
    });
    expect(screen.queryByTestId('ms-new-agent-dialog')).toBeNull();
    expect(mockStub.writes()).toHaveLength(1);
    expect(mockShowToast).not.toHaveBeenCalled();
  });

  it('focus moves into the dialog when it opens, and back to the model button when it closes', async () => {
    renderSelector();
    const menu = await openMindStoneMenu();
    await userEvent.click(within(menu).getByTestId('mindstone-new-agent'));
    const dialog = await screen.findByTestId('ms-new-agent-dialog');
    await within(dialog).findByTestId('ms-agent-form');
    await waitFor(() => expect(dialog.contains(document.activeElement)).toBe(true));
    await act(async () => {
      fireEvent.click(within(dialog).getByTestId('ms-agent-form-cancel'));
    });
    await waitFor(() => expect(screen.queryByTestId('ms-new-agent-dialog')).toBeNull());
    // The row that opened it went with the menu.
    expect(document.activeElement).toBe(screen.getByTestId('model-selector-button'));
  });

  it("with canCreate false, New agent still opens the dialog, which shows the gateway's reason", async () => {
    const reason = 'There is no model to choose for a new agent.';
    serve({
      [`GET ${ADMIN}/options`]: adminOptions({
        models: [],
        canCreate: false,
        reason,
        code: 'no_models',
      }),
    });
    renderSelector();
    const menu = await openMindStoneMenu();
    const row = within(menu).getByTestId('mindstone-new-agent');
    expect(row).not.toHaveAttribute('aria-disabled');
    await userEvent.click(row);
    const dialog = await screen.findByTestId('ms-new-agent-dialog');
    expect((await within(dialog).findByTestId('ms-agent-form-save-blocked')).textContent).toBe(
      reason,
    );
  });
});

describe('the header picker for Users', () => {
  beforeEach(() => {
    mockRole = 'USER';
  });

  it('User, one agent: one row that selects it, no menu, no New agent', async () => {
    mockModels = { MindStone: ['mindstone/default'] };
    serve({ [`GET ${NAMES}`]: { names: { 'mindstone/default': 'Juniper' }, descriptions: {} } });
    renderSelector();
    const row = await openSelector();
    expect(row).not.toHaveAttribute('aria-haspopup');
    await act(async () => {
      fireEvent.click(row);
    });
    expect(mockOnSelectEndpoint).toHaveBeenCalledWith('MindStone', { model: 'mindstone/default' });
    expect(screen.queryByTestId('mindstone-new-agent')).toBeNull();
    expect(screen.queryByText('Your agents')).toBeNull();
  });

  it('User, two agents: the menu as today, no heading, no New agent', async () => {
    renderSelector();
    const row = await openSelector();
    await act(async () => {
      fireEvent.click(row);
    });
    const menu = await waitFor(() => {
      const list = screen
        .getAllByRole('listbox')
        .find((candidate) => within(candidate).queryByText('Threat Analyst'));
      expect(list).toBeDefined();
      return list as HTMLElement;
    });
    expect(optionNames(menu)).toEqual([
      expect.stringContaining('Juniper'),
      expect.stringContaining('Threat Analyst'),
    ]);
    expect(screen.queryByTestId('mindstone-new-agent')).toBeNull();
    expect(screen.queryByText('Your agents')).toBeNull();
    expect(screen.queryByRole('group', { name: 'Your agents' })).toBeNull();
  });
});
