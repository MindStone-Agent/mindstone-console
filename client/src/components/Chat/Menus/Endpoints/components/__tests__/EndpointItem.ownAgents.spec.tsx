/**
 * The caller's own agents in the header picker (console #268): the real model selector, its real menus and the
 * real model list for MindStone, with the gateway's answers stubbed. With Users' agents on, the gateway lists a
 * caller's own agents as `mindstone/ua-<id>`, and the names route names them, with each purpose as its
 * description. They are listed by name under "Your agents": for a User after the agents they may use that aren't
 * theirs, for an Admin after the configured agents. One whose name isn't known yet is never a row under its id.
 *
 *   P1  a User: the shared rows unheaded, then "Your agents" with each own agent's name and purpose
 *   P2  an Admin: their own agents in "Your agents", after the configured ones, by name and purpose
 *   P3  an own agent the names don't name is never a row, in the menu or its search, and is listed once named
 *   P5  a User who owns an agent gets the menu, not the one-agent shortcut
 *   P6  names and purposes with markup are text
 *   P7  each own row carries a "Yours" marker, so an own agent named like a configured one never reads the same
 *   P8  the header shows the caller's own agent as "Your agent" until its name is known, never as its id
 *   P9  a name holding bidi controls (U+202A to U+202E, U+2066 to U+2069) shows without them, in order, in the
 *       picker's rows and the header
 */
import React from 'react';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import type { TConversation } from 'librechat-data-provider';
import { renderWithQueryClient } from 'test/queryClient';
import { adminOptions } from 'test/agentsFixtures';
import ModelSelector from '../../ModelSelector';
import { stubRequests } from 'test/agentsSpec';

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
let mockChatModel = 'mindstone/default';
const mockNewConversationAfterRender = jest.fn();
jest.mock('../../ModelSelectorChatContext', () => ({
  ModelSelectorChatProvider: ({ children }: { children: React.ReactNode }) => children,
  useModelSelectorChatContext: () => ({
    endpoint: 'MindStone',
    model: mockChatModel,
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

const RESEARCH = 'mindstone/ua-a1research0001';
const DRAFTS = 'mindstone/ua-a1drafts00002';
const REVIEW = 'mindstone/ua-a1review00003';
const OWN_NAMES = {
  'mindstone/default': 'Juniper',
  'mindstone/analyst': 'Threat Analyst',
  [RESEARCH]: 'Research',
  [DRAFTS]: 'Drafts',
  [REVIEW]: 'Review',
};
const OWN_DESCRIPTIONS = {
  'mindstone/default': 'Answers plant questions.',
  'mindstone/analyst': 'Reads alerts.',
  [RESEARCH]: 'Finds and cites sources.',
  [DRAFTS]: 'Writes first drafts.',
};

function serve(names: unknown = { names: OWN_NAMES, descriptions: OWN_DESCRIPTIONS }) {
  mockStub = stubRequests({
    [`GET ${NAMES}`]: names,
    [`GET ${ADMIN}/options`]: adminOptions(),
    [`GET ${ADMIN}`]: { ok: true, agents: [] },
  });
}

function renderSelector() {
  return renderWithQueryClient(<ModelSelector startupConfig={undefined} />);
}

/** Opens the selector, then MindStone's own menu. */
async function openMindStoneMenu(waitForText: string) {
  // The names answer first, as on a page that has been open a moment: until then an own agent isn't listed.
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 50));
  });
  await act(async () => {
    fireEvent.click(screen.getByTestId('model-selector-button'));
  });
  const row = (await waitFor(() => {
    const found = document.getElementById('endpoint-MindStone-menu');
    expect(found).not.toBeNull();
    return found;
  })) as HTMLElement;
  await act(async () => {
    fireEvent.click(row);
  });
  return waitFor(() => {
    const menu = screen
      .getAllByRole('listbox')
      .find((list) => within(list).queryByText(waitForText));
    expect(menu).toBeDefined();
    return menu as HTMLElement;
  });
}

/** Each row's name and description, in order, without the selected row's hidden "selected". */
const rowsOf = (list: HTMLElement) =>
  within(list)
    .getAllByRole('option')
    .map((option) => (option.textContent ?? '').replace(/selected$/, ''));

beforeEach(() => {
  jest.clearAllMocks();
  mockRole = 'USER';
  mockChatModel = 'mindstone/default';
  mockModels = {
    MindStone: ['mindstone/default', 'mindstone/analyst', 'stub/chat', RESEARCH, DRAFTS, REVIEW],
  };
  serve();
});

describe("the caller's own agents in the picker (#268)", () => {
  it('P1 a User: the agents they may use first, unheaded, then "Your agents" with each name and purpose', async () => {
    renderSelector();
    const menu = await openMindStoneMenu('Research');
    // Asserted, not thrown: a menu with no such group fails here on the matcher.
    expect(within(menu).queryByRole('group', { name: 'Your agents' })).not.toBeNull();
    const group = within(menu).getByRole('group', { name: 'Your agents' });
    const own = within(group).getAllByRole('option');
    expect(own.map((row) => row.textContent?.replace(/selected$/, ''))).toEqual([
      'ResearchYoursFinds and cites sources.',
      'DraftsYoursWrites first drafts.',
      'ReviewYours',
    ]);
    // Each own row's purpose is its description line, as a configured agent's.
    expect(within(own[0]).getByTestId('model-description')).toHaveTextContent(
      'Finds and cites sources.',
    );
    // The agents that aren't theirs come first, outside the group, by name.
    expect(rowsOf(menu)).toEqual([
      'JuniperAnswers plant questions.',
      'Threat AnalystReads alerts.',
      'ResearchYoursFinds and cites sources.',
      'DraftsYoursWrites first drafts.',
      'ReviewYours',
    ]);
    expect(within(group).queryByText('Juniper')).toBeNull();
    // No raw id anywhere in the menu.
    expect(menu.textContent).not.toMatch(/ua-|mindstone\//);
    // A User has no New agent row in this slice: the menu is the agents only.
    expect(within(menu).queryByTestId('mindstone-new-agent')).toBeNull();
  });

  it('P1 a User with no agent of their own gets the menu as before, with no "Your agents" heading', async () => {
    mockModels = { MindStone: ['mindstone/default', 'mindstone/analyst'] };
    renderSelector();
    const menu = await openMindStoneMenu('Threat Analyst');
    expect(within(menu).queryByRole('group', { name: 'Your agents' })).toBeNull();
    expect(rowsOf(menu)).toEqual([
      'JuniperAnswers plant questions.',
      'Threat AnalystReads alerts.',
    ]);
  });

  it('P2 an Admin: their own agents in "Your agents", after the configured agents, by name and purpose', async () => {
    mockRole = 'ADMIN';
    renderSelector();
    const menu = await openMindStoneMenu('Research');
    const group = within(menu).getByRole('group', { name: 'Your agents' });
    expect(rowsOf(group)).toEqual([
      'JuniperAnswers plant questions.',
      'Threat AnalystReads alerts.',
      'ResearchYoursFinds and cites sources.',
      'DraftsYoursWrites first drafts.',
      'ReviewYours',
    ]);
    // New agent stays the last row, outside the group.
    const names = rowsOf(menu);
    expect(names[names.length - 1]).toBe('New agent');
    expect(menu.textContent).not.toMatch(/ua-/);
  });

  it("P2 an Admin's own agent listed before a configured one by the gateway still follows the configured agents", async () => {
    mockRole = 'ADMIN';
    mockModels = { MindStone: [RESEARCH, 'mindstone/default', 'mindstone/analyst'] };
    renderSelector();
    const menu = await openMindStoneMenu('Research');
    const group = within(menu).getByRole('group', { name: 'Your agents' });
    expect(rowsOf(group)).toEqual([
      'JuniperAnswers plant questions.',
      'Threat AnalystReads alerts.',
      'ResearchYoursFinds and cites sources.',
    ]);
  });

  it('P3 an own agent the names do not name is never a row, in the menu or its search, and is listed once named', async () => {
    const LATER = 'mindstone/ua-a1later000004';
    mockModels = { MindStone: [...mockModels.MindStone, LATER] };
    for (const role of ['USER', 'ADMIN']) {
      mockRole = role;
      serve();
      const { unmount, client } = renderSelector();
      const menu = await openMindStoneMenu('Research');
      expect([role, menu.textContent?.includes('ua-')]).toEqual([role, false]);
      expect(rowsOf(menu).filter((row) => /Research|Drafts|Review/.test(row))).toHaveLength(3);
      const search = within(menu.parentElement as HTMLElement).getByRole('combobox');
      for (const text of ['ua-', 'later', 'mindstone/ua']) {
        await act(async () => {
          fireEvent.change(search, { target: { value: text } });
        });
        expect([role, text, menu.textContent?.includes('ua-')]).toEqual([role, text, false]);
      }
      await act(async () => {
        fireEvent.change(search, { target: { value: '' } });
      });
      // Named on the next read: now it is a row, by its name.
      serve({ names: { ...OWN_NAMES, [LATER]: 'Later' }, descriptions: OWN_DESCRIPTIONS });
      await act(async () => {
        await client.refetchQueries(['mindstoneModelNames']);
      });
      await waitFor(() => expect(within(menu).getByText('Later')).toBeInTheDocument());
      expect(menu.textContent).not.toMatch(/ua-/);
      unmount();
    }
  });

  it('P3 while the names are not read yet, no own agent is a row; the configured agents show as before', async () => {
    serve(() => new Promise(() => undefined));
    renderSelector();
    const menu = await openMindStoneMenu('mindstone/default');
    expect(menu.textContent).not.toMatch(/ua-/);
    expect(rowsOf(menu)).toEqual(['mindstone/default', 'mindstone/analyst']);
  });

  it('P5 a User who owns an agent gets the menu, not the one-agent shortcut', async () => {
    mockModels = { MindStone: ['mindstone/default', RESEARCH] };
    renderSelector();
    const menu = await openMindStoneMenu('Research');
    expect(rowsOf(menu)).toEqual([
      'JuniperAnswers plant questions.',
      'ResearchYoursFinds and cites sources.',
    ]);
    expect(mockOnSelectEndpoint).not.toHaveBeenCalled();
  });

  it(`P5 a list that holds only the caller's own agent opens as the menu, with it under "Your agents"`, async () => {
    mockModels = { MindStone: [RESEARCH] };
    renderSelector();
    const menu = await openMindStoneMenu('Research');
    const group = within(menu).queryByRole('group', { name: 'Your agents' });
    expect(group).not.toBeNull();
    expect(rowsOf(group as HTMLElement)).toEqual(['ResearchYoursFinds and cites sources.']);
  });

  it('P5 before the first names answer, an owner gets the menu, never the one-agent shortcut', async () => {
    serve(() => new Promise(() => undefined));
    mockModels = { MindStone: ['mindstone/default', RESEARCH] };
    renderSelector();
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
    // The shortcut would have moved the chat to the shared agent at once.
    expect(mockOnSelectEndpoint).not.toHaveBeenCalled();
    await waitFor(() =>
      expect(
        screen.getAllByRole('listbox').some((list) => within(list).queryByRole('option')),
      ).toBe(true),
    );
    expect(document.body.textContent).not.toMatch(/ua-/);
  });

  it('P5 a User with one agent and none of their own keeps the one-agent shortcut', async () => {
    mockModels = { MindStone: ['mindstone/default'] };
    renderSelector();
    await act(async () => {
      fireEvent.click(screen.getByTestId('model-selector-button'));
    });
    const row = await waitFor(() => {
      const found = document.getElementById('endpoint-MindStone-menu');
      expect(found).not.toBeNull();
      return found as HTMLElement;
    });
    await waitFor(() => expect(row).toHaveTextContent('Juniper'));
    expect(row).toHaveTextContent('Answers plant questions.');
  });

  it('P7 an own agent named like a configured one, neither with a purpose: the two rows differ by the "Yours" marker', async () => {
    for (const role of ['ADMIN', 'USER']) {
      mockRole = role;
      serve({ names: { ...OWN_NAMES, [RESEARCH]: 'Juniper' }, descriptions: {} });
      mockModels = { MindStone: ['mindstone/default', 'mindstone/analyst', RESEARCH] };
      const { unmount } = renderSelector();
      const menu = await openMindStoneMenu('Threat Analyst');
      const rows = within(menu)
        .getAllByRole('option')
        .filter((option) => within(option).queryByText('Juniper'));
      expect([role, rows.length]).toEqual([role, 2]);
      const markers = within(menu).queryAllByTestId('own-agent-marker');
      expect([role, markers.length]).toEqual([role, 1]);
      // The marker is in the own agent's row, the second one, and reads "Yours".
      expect([role, rows[1].contains(markers[0]), rows[0].contains(markers[0])]).toEqual([
        role,
        true,
        false,
      ]);
      expect(markers[0]).toHaveTextContent('Yours');
      unmount();
    }
  });

  describe("P8 the header with the caller's own agent selected and its name not known", () => {
    const header = () => screen.getByTestId('model-selector-name');
    const cases: Array<[string, unknown]> = [
      ['while the names answer is slow', () => new Promise(() => undefined)],
      ['when the names read fails', { throws: new Error('502') }],
      ['when the names come back empty (the server could not read the list)', { names: {} }],
    ];
    it.each(cases)('reads "Your agent", never its id, %s', async (_label, names) => {
      mockChatModel = RESEARCH;
      serve(names);
      renderSelector();
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 50));
      });
      expect(header()).toHaveTextContent('Your agent');
      expect(screen.getByTestId('model-selector-button').textContent).not.toMatch(
        /ua-|mindstone\//,
      );
    });

    it('reads the name once it is known (control)', async () => {
      mockChatModel = RESEARCH;
      renderSelector();
      await waitFor(() => expect(header()).toHaveTextContent('Research'));
    });
  });

  it('P9 a name holding bidi controls shows without them, in order, in the picker rows and the header', async () => {
    const controls = (name: string) =>
      `\u202E${name}\u202C\u2067\u2069\u202A\u202B\u202D\u2066\u2068`;
    serve({
      names: {
        ...OWN_NAMES,
        'mindstone/analyst': `Threat\u2066 Analyst\u2069`,
        [RESEARCH]: controls('Research'),
      },
      descriptions: OWN_DESCRIPTIONS,
    });
    mockChatModel = RESEARCH;
    renderSelector();
    const menu = await openMindStoneMenu('Drafts');
    expect(rowsOf(menu)).toEqual([
      'JuniperAnswers plant questions.',
      'Threat AnalystReads alerts.',
      'ResearchYoursFinds and cites sources.',
      'DraftsYoursWrites first drafts.',
      'ReviewYours',
    ]);
    expect(menu.textContent).not.toMatch(/[\u202A-\u202E\u2066-\u2069]/);
    const header = screen.getByTestId('model-selector-name');
    expect(header.textContent).toBe('Research');
  });

  it('P6 names and purposes with markup are text, never elements', async () => {
    const markup = '<img src=x onerror=window.__p6=1>';
    const script = '"><script>window.__p6b=1</script>';
    serve({
      names: { ...OWN_NAMES, [RESEARCH]: markup },
      descriptions: { ...OWN_DESCRIPTIONS, [RESEARCH]: script },
    });
    renderSelector();
    const menu = await openMindStoneMenu(markup);
    const group = within(menu).getByRole('group', { name: 'Your agents' });
    expect(within(group).getAllByRole('option')[0].textContent).toBe(`${markup}Yours${script}`);
    expect(document.querySelector('img[src="x"], [onerror], script')).toBeNull();
  });
});
