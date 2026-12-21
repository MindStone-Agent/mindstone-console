/**
 * MindStone > Agents (console #203), read-only: the gateway's GET /admin/agents through the admin
 * proxy, against a stub of the response shape, with the English strings a reader sees.
 */
import { fireEvent, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import type { AgentView } from '../AgentsView';
import { renderWithQueryClient } from 'test/queryClient';
import english from '~/locales/en/translation.json';
import agentsFixture from './agents.fixture.json';
import MindStoneAgentsView from '../AgentsView';

const mockGet = jest.fn();
const mockPost = jest.fn();
const mockPut = jest.fn();
const mockPatch = jest.fn();
const mockDelete = jest.fn();
jest.mock('librechat-data-provider', () => ({
  request: {
    get: (...args: unknown[]) => mockGet(...args),
    post: (...args: unknown[]) => mockPost(...args),
    put: (...args: unknown[]) => mockPut(...args),
    patch: (...args: unknown[]) => mockPatch(...args),
    delete: (...args: unknown[]) => mockDelete(...args),
    deleteWithOptions: (...args: unknown[]) => mockDelete(...args),
  },
}));

const en = english as Record<string, string>;
const mockLocalize = (key: string, values?: Record<string, string>) => {
  let text = en[key] ?? key;
  for (const [name, value] of Object.entries(values ?? {})) {
    text = text.split(`{{${name}}}`).join(value);
  }
  return text;
};
jest.mock('~/hooks', () => ({ useLocalize: () => mockLocalize }));

const AGENTS = (agentsFixture as { ok: boolean; agents: AgentView[] }).agents;
const DEFAULT_AGENT = AGENTS[0];
const RESEARCH_BOT = AGENTS[1];
const NETWORK_BOT = AGENTS[2];

const AGENTS_URL = '/api/mindstone/admin/agents';

function withAgent(over: Partial<AgentView> = {}): AgentView {
  return { ...RESEARCH_BOT, ...over };
}

function serve(agents: AgentView[]) {
  mockGet.mockImplementation(async (url: string) => {
    if (url === AGENTS_URL) return { ok: true, agents };
    throw new Error(`unexpected GET ${url}`);
  });
}

function Where() {
  const location = useLocation();
  return <p data-testid="where">{`${location.pathname}${location.search}`}</p>;
}

function renderView() {
  return renderWithQueryClient(
    <MemoryRouter initialEntries={['/mindstone/agents']}>
      <MindStoneAgentsView />
      <Routes>
        <Route path="*" element={<Where />} />
      </Routes>
    </MemoryRouter>,
  );
}

const nameOf = (id: string) => screen.getByTestId(`ms-agent-name-${id}`);
const textOf = async (testId: string) => (await screen.findByTestId(testId)).textContent;

/** The text of the note aria-describedby names, not the title tooltip; the attribute must resolve. */
function describedBy(el: HTMLElement): string {
  const id = el.getAttribute('aria-describedby');
  expect(id).toBeTruthy();
  const note = id ? document.getElementById(id) : null;
  expect(note).not.toBeNull();
  return note?.textContent ?? '';
}

/** A non-addressable agent whose id can be opened keeps an active Chat that opens on mindstone/<id>. */
async function expectChatOpenable(id: string, name: string) {
  const chat = await screen.findByTestId(`ms-agent-chat-${id}`);
  expect(screen.queryByTestId(`ms-agent-readonly-${id}`)).toBeNull();
  expect(chat).not.toBeDisabled();
  expect(chat).toHaveAccessibleName(`Chat with ${name}`);
  fireEvent.click(chat);
  expect(screen.getByTestId('where').textContent).toBe(
    `/c/new?endpoint=MindStone&model=${encodeURIComponent(`mindstone/${id}`)}`,
  );
}

beforeEach(() => {
  jest.clearAllMocks();
  serve([DEFAULT_AGENT, RESEARCH_BOT]);
});

describe('MindStone > Agents (console #203)', () => {
  it('shows a loading line while the list is on its way', async () => {
    mockGet.mockImplementation(() => new Promise(() => {}));
    renderView();
    expect(await textOf('ms-agents-loading')).toBe('Loading agents…');
    expect(screen.queryByTestId('ms-agents-list')).toBeNull();
  });

  it('says the gateway could not be reached, and Retry reads the list again', async () => {
    mockGet.mockRejectedValue({
      response: { status: 502, data: { ok: false, error: "the MindStone gateway didn't answer" } },
    });
    renderView();
    expect(await screen.findByTestId('ms-agents-load-error')).toHaveTextContent(
      "the MindStone gateway didn't answer",
    );
    serve([DEFAULT_AGENT, RESEARCH_BOT]);
    fireEvent.click(screen.getByTestId('ms-agents-retry'));
    expect(await screen.findByTestId('ms-agent-default')).toBeInTheDocument();
    expect(mockGet).toHaveBeenCalledTimes(2);
    expect(screen.queryByTestId('ms-agents-load-error')).toBeNull();
  });

  it('shows one card per agent with its exact name', async () => {
    renderView();
    expect(await screen.findByTestId('ms-agents-list')).toBeInTheDocument();
    expect(nameOf('default').textContent).toBe('MindStone');
    expect(nameOf('research_bot').textContent).toBe('Research bot');
  });

  it('shows a placeholder name from the gateway as it came, MindStone (<id>)', async () => {
    serve([
      withAgent({
        id: 'notes_bot',
        name: 'MindStone (notes_bot)',
        nameIsPlaceholder: true,
      }),
    ]);
    renderView();
    await screen.findByTestId('ms-agent-notes_bot');
    expect(nameOf('notes_bot').textContent).toBe('MindStone (notes_bot)');
  });

  it('shows a placeholder name on the default agent from the gateway as it came, MindStone', async () => {
    serve([{ ...DEFAULT_AGENT, name: 'MindStone', nameIsPlaceholder: true }]);
    renderView();
    await screen.findByTestId('ms-agent-default');
    expect(nameOf('default').textContent).toBe('MindStone');
  });

  it('shows the purpose', async () => {
    renderView();
    expect(await textOf('ms-agent-purpose-research_bot')).toBe('Looks things up and sums them up.');
  });

  it('shows the model chip provider · model, about N pages', async () => {
    serve([withAgent({ model: { ...RESEARCH_BOT.model, id: 'qwen3:14b' } })]);
    renderView();
    expect(await textOf('ms-agent-model-research_bot')).toBe('ollama · qwen3:14b, about 63 pages');
    expect(screen.queryByTestId('ms-agent-model-removed-research_bot')).toBeNull();
  });

  it('does not repeat a provider the model id already names', async () => {
    serve([
      withAgent({ model: { ...RESEARCH_BOT.model, id: 'ollama/glm-5.3-flash:cloud' } }),
      withAgent({
        id: 'mirror_bot',
        name: 'Mirror bot',
        model: { ...RESEARCH_BOT.model, id: 'ollama-mirror/qwen3:14b' },
      }),
      // A model Pi doesn't list: the gateway sets its provider to the id itself.
      withAgent({
        id: 'unlisted_bot',
        name: 'Unlisted bot',
        model: { ...RESEARCH_BOT.model, id: 'qwen3:14b', provider: 'qwen3:14b' },
      }),
    ]);
    renderView();
    expect(await textOf('ms-agent-model-research_bot')).toBe(
      'ollama/glm-5.3-flash:cloud, about 63 pages',
    );
    expect(await textOf('ms-agent-model-unlisted_bot')).toBe('qwen3:14b, about 63 pages');
    expect(await textOf('ms-agent-model-mirror_bot')).toBe(
      'ollama · ollama-mirror/qwen3:14b, about 63 pages',
    );
  });

  it('keeps the model chip on one line, cut with an ellipsis, with the full text as its tooltip', async () => {
    renderView();
    const chip = await screen.findByTestId('ms-agent-model-research_bot');
    expect(chip.className.split(/\s+/)).toEqual(
      expect.arrayContaining(['truncate', 'max-w-full', 'min-w-0']),
    );
    expect(chip).toHaveAttribute('title', 'ollama/qwen3:14b, about 63 pages');
  });

  it('shows the model chip without a provider', async () => {
    serve([withAgent({ model: { ...RESEARCH_BOT.model, provider: null } })]);
    renderView();
    expect(await textOf('ms-agent-model-research_bot')).toBe('ollama/qwen3:14b, about 63 pages');
  });

  it('shows the model chip without a size', async () => {
    serve([withAgent({ model: { ...RESEARCH_BOT.model, id: 'qwen3:14b', pages: null } })]);
    renderView();
    expect(await textOf('ms-agent-model-research_bot')).toBe('ollama · qwen3:14b');
  });

  it('shows the model chip with neither a provider nor a size as the model alone', async () => {
    serve([withAgent({ model: { ...RESEARCH_BOT.model, provider: null, pages: null } })]);
    renderView();
    expect(await textOf('ms-agent-model-research_bot')).toBe('ollama/qwen3:14b');
  });

  it('says No model set when the model id is null', async () => {
    serve([withAgent({ model: { ...RESEARCH_BOT.model, id: null } })]);
    renderView();
    expect(await textOf('ms-agent-model-research_bot')).toBe('No model set');
  });

  it('shows the persona, or No persona when the agent has none', async () => {
    renderView();
    expect(await textOf('ms-agent-persona-research_bot')).toBe('Analyst');
    expect(await textOf('ms-agent-persona-default')).toBe('No persona');
  });

  it('says Admins only for an agent only Admins can use', async () => {
    renderView();
    expect(await textOf('ms-agent-access-research_bot')).toBe('Admins only');
  });

  it('says Everyone for an agent everyone can use', async () => {
    serve([withAgent({ access: 'everyone' })]);
    renderView();
    expect(await textOf('ms-agent-access-research_bot')).toBe('Everyone');
  });

  it('says Everyone (always) for the default agent', async () => {
    renderView();
    expect(await textOf('ms-agent-access-default')).toBe('Everyone (always)');
  });

  it('lists the agents it talks with', async () => {
    renderView();
    expect(await textOf('ms-agent-talk-research_bot-with')).toBe('Talks with: MindStone');
  });

  it('lists the on pairs it talks with, separated by commas, and not its one-way pair', async () => {
    serve([NETWORK_BOT]);
    renderView();
    expect(await textOf('ms-agent-talk-network_bot-with')).toBe(
      'Talks with: MindStone, Research bot',
    );
    const oneWay = await screen.findByTestId('ms-agent-talk-network_bot-one-way');
    expect(oneWay.textContent).toBe('One-way with: Other bot, set in config');
    expect(describedBy(oneWay)).toBe('routing.delegation.agents');
    expect(oneWay).toHaveAccessibleDescription('routing.delegation.agents');
  });

  it('says talks to other agents is off when the agent talks to none', async () => {
    serve([withAgent({ talks: { state: 'off' }, pairView: [], askSelf: false })]);
    renderView();
    expect(await textOf('ms-agent-talk-research_bot-off')).toBe('Talks to other agents: off');
  });

  it('says one-way, set in config when the config limits talking', async () => {
    serve([
      withAgent({
        talks: { state: 'config', reason: 'routing.delegation.agents' },
        pairView: [],
        askSelf: false,
      }),
    ]);
    renderView();
    const chip = await screen.findByTestId('ms-agent-talk-research_bot-config');
    expect(chip.textContent).toBe('One-way, set in config');
    expect(describedBy(chip)).toBe('routing.delegation.agents');
    expect(chip).toHaveAccessibleDescription('routing.delegation.agents');
  });

  it('names a one-way pair and its reason beside the agents it talks with', async () => {
    serve([
      withAgent({
        pairView: [
          { id: 'default', name: 'MindStone', state: 'on' },
          { id: 'other', name: 'Other', state: 'one-way', reason: 'routing.delegation.agents' },
        ],
      }),
    ]);
    renderView();
    expect(await textOf('ms-agent-talk-research_bot-with')).toBe('Talks with: MindStone');
    const oneWay = await screen.findByTestId('ms-agent-talk-research_bot-one-way');
    expect(oneWay.textContent).toBe('One-way with: Other, set in config');
    expect(describedBy(oneWay)).toBe('routing.delegation.agents');
    expect(oneWay).toHaveAccessibleDescription('routing.delegation.agents');
  });

  it('leaves out the talk row when the agent has no talk chips', async () => {
    serve([withAgent({ talks: { state: 'on' }, pairView: [], askSelf: false })]);
    renderView();
    await screen.findByTestId('ms-agent-research_bot');
    expect(screen.queryByTestId('ms-agent-talks-research_bot')).toBeNull();
  });

  it('says the agent can ask itself', async () => {
    renderView();
    expect(await textOf('ms-agent-talk-default-self')).toBe('Can ask itself');
    expect(screen.queryByTestId('ms-agent-talk-research_bot-self')).toBeNull();
  });

  it('shows the default badge on the default agent only', async () => {
    renderView();
    expect(await textOf('ms-agent-default-default')).toBe('Default · answers connectors');
    expect(screen.queryByTestId('ms-agent-default-research_bot')).toBeNull();
  });

  it('shows just Default when the default agent does not answer connectors', async () => {
    serve([
      withAgent({
        isDefault: true,
        answersConnectors: false,
        access: 'always',
        persona: null,
      }),
    ]);
    renderView();
    await screen.findByTestId('ms-agents-list');
    expect(screen.queryByTestId('ms-agent-default-research_bot')).not.toBeNull();
    expect(await textOf('ms-agent-default-research_bot')).toBe('Default');
  });

  it('shows Answers connectors when a different agent answers connectors', async () => {
    serve([withAgent({ isDefault: false, answersConnectors: true })]);
    renderView();
    await screen.findByTestId('ms-agents-list');
    expect(screen.queryByTestId('ms-agent-default-research_bot')).not.toBeNull();
    expect(await textOf('ms-agent-default-research_bot')).toBe('Answers connectors');
  });

  it('shows an amber chip when the model was removed from the available list', async () => {
    serve([withAgent({ model: { ...RESEARCH_BOT.model, allowed: false } })]);
    renderView();
    await screen.findByTestId('ms-agents-list');
    expect(screen.queryByTestId('ms-agent-model-removed-research_bot')).not.toBeNull();
    const chip = screen.getByTestId('ms-agent-model-removed-research_bot');
    expect(chip.textContent).toBe(
      'This model was removed from the available list. The agent keeps working until the model is unavailable; choose a replacement.',
    );
    expect(chip).toHaveClass('border-status-warning', 'text-text-warning');
  });

  it('disables Chat and shows a read-only note for an agent whose id cannot be opened', async () => {
    serve([withAgent({ id: 'bad id', addressable: false })]);
    renderView();
    await screen.findByTestId('ms-agents-list');
    expect(screen.queryByTestId('ms-agent-readonly-bad id')).not.toBeNull();
    const readonly = await screen.findByTestId('ms-agent-readonly-bad id');
    expect(readonly.textContent).toBe('Read-only');
    expect(describedBy(readonly)).toBe(
      "This agent's id can't be opened from the Console; rename it in the config.",
    );
    expect(readonly).toHaveAccessibleDescription(
      "This agent's id can't be opened from the Console; rename it in the config.",
    );
    expect(screen.queryByTestId('ms-agent-chat-bad id')).not.toBeNull();
    const chat = screen.getByTestId('ms-agent-chat-bad id');
    expect(chat).toBeDisabled();
    expect(chat).toHaveAccessibleName('Chat with Research bot');
    expect(describedBy(chat)).toBe(
      "This agent's id can't be opened from the Console; rename it in the config.",
    );
    expect(chat).toHaveAccessibleDescription(
      "This agent's id can't be opened from the Console; rename it in the config.",
    );
  });

  it('disables Chat for an id that cannot be opened even when the gateway marks it addressable', async () => {
    serve([withAgent({ id: 'bad id', addressable: true })]);
    renderView();
    await screen.findByTestId('ms-agents-list');
    expect(screen.queryByTestId('ms-agent-readonly-bad id')).not.toBeNull();
    const readonly = await screen.findByTestId('ms-agent-readonly-bad id');
    expect(readonly.textContent).toBe('Read-only');
    expect(describedBy(readonly)).toBe(
      "This agent's id can't be opened from the Console; rename it in the config.",
    );
    expect(screen.queryByTestId('ms-agent-chat-bad id')).not.toBeNull();
    expect(screen.getByTestId('ms-agent-chat-bad id')).toBeDisabled();
  });

  it('keeps Chat enabled for a non-addressable agent whose id can be opened', async () => {
    serve([withAgent({ addressable: false })]);
    renderView();
    await screen.findByTestId('ms-agents-list');
    const chat = await screen.findByTestId('ms-agent-chat-research_bot');
    expect(chat).not.toBeDisabled();
    expect(screen.queryByTestId('ms-agent-readonly-research_bot')).toBeNull();
    fireEvent.click(chat);
    expect(screen.getByTestId('where').textContent).toBe(
      '/c/new?endpoint=MindStone&model=mindstone%2Fresearch_bot',
    );
  });

  it('keeps Chat enabled for a non-addressable agent whose id starts with a dot', async () => {
    serve([withAgent({ id: '.archive', name: 'Archive bot', addressable: false })]);
    renderView();
    await screen.findByTestId('ms-agents-list');
    expect(screen.queryByTestId('ms-agent-readonly-.archive')).toBeNull();
    await expectChatOpenable('.archive', 'Archive bot');
  });

  it('keeps Chat enabled for a non-addressable agent whose id is lowercase letters', async () => {
    serve([withAgent({ id: 'options', name: 'Options bot', addressable: false })]);
    renderView();
    await screen.findByTestId('ms-agents-list');
    expect(screen.queryByTestId('ms-agent-readonly-options')).toBeNull();
    await expectChatOpenable('options', 'Options bot');
  });

  it('keeps Chat enabled for a non-addressable agent whose id has a dash and upper case', async () => {
    serve([withAgent({ id: 'Notes-Bot.v2', name: 'Notes bot', addressable: false })]);
    renderView();
    await screen.findByTestId('ms-agents-list');
    expect(screen.queryByTestId('ms-agent-readonly-Notes-Bot.v2')).toBeNull();
    await expectChatOpenable('Notes-Bot.v2', 'Notes bot');
  });

  it('shows a callout on a one-agent install and not with two agents', async () => {
    serve([DEFAULT_AGENT]);
    const single = renderView();
    expect(await screen.findByTestId('ms-agents-one-callout')).toHaveTextContent(
      'Add a second agent to hand work between agents.',
    );
    single.unmount();
    serve([DEFAULT_AGENT, RESEARCH_BOT]);
    renderView();
    await screen.findByTestId('ms-agents-list');
    expect(screen.queryByTestId('ms-agents-one-callout')).toBeNull();
  });

  it('Chat opens a new chat on the agent model', async () => {
    renderView();
    const chat = await screen.findByTestId('ms-agent-chat-research_bot');
    expect(chat).toHaveAccessibleName('Chat with Research bot');
    fireEvent.click(chat);
    expect(screen.getByTestId('where').textContent).toBe(
      '/c/new?endpoint=MindStone&model=mindstone%2Fresearch_bot',
    );
  });

  it('shows no Edit or Remove until the agent editor arrives, and sends no request', async () => {
    serve([...AGENTS, withAgent({ id: 'bad id' })]);
    renderView();
    const list = await screen.findByTestId('ms-agents-list');
    const cards = list.querySelectorAll('li');
    expect(cards).toHaveLength(AGENTS.length + 1);
    for (const card of Array.from(cards)) {
      const labels = Array.from(card.querySelectorAll('button')).map((b) => b.textContent);
      expect(labels).toEqual(['Chat']);
    }
    expect(screen.queryByRole('button', { name: /edit|remove/i })).toBeNull();
    for (const button of screen.getAllByRole('button')) fireEvent.click(button);
    expect(mockPost).not.toHaveBeenCalled();
    expect(mockPut).not.toHaveBeenCalled();
    expect(mockPatch).not.toHaveBeenCalled();
    expect(mockDelete).not.toHaveBeenCalled();
    expect(mockGet).toHaveBeenCalledTimes(1);
  });
});

describe('MindStone > Agents card links (console #203)', () => {
  it("links each card's name to the agent's detail page", async () => {
    serve([
      DEFAULT_AGENT,
      RESEARCH_BOT,
      withAgent({ id: 'bad id', addressable: false }),
      withAgent({ id: 'a%2Fb', name: 'Percent bot' }),
      withAgent({ id: '.', name: 'Dot bot', addressable: false }),
      withAgent({ id: '..', name: 'Dot dot bot', addressable: false }),
      withAgent({ id: '', name: 'Empty bot', addressable: false }),
    ]);
    renderView();
    await screen.findByTestId('ms-agents-list');
    expect(screen.getByTestId('ms-agent-open-default')).toHaveAttribute(
      'href',
      '/mindstone/agents/default',
    );
    expect(screen.getByTestId('ms-agent-open-research_bot')).toHaveAttribute(
      'href',
      '/mindstone/agents/research_bot',
    );
    const hrefOf = (id: string) => screen.getByTestId(`ms-agent-open-${id}`).getAttribute('href');
    expect(hrefOf('bad id')).toBe('/mindstone/agents/~006200610064002000690064');
    expect(hrefOf('a%2Fb')).toBe('/mindstone/agents/~00610025003200460062');
    expect(hrefOf('.')).toBe('/mindstone/agents/~002e');
    expect(hrefOf('..')).toBe('/mindstone/agents/~002e002e');
    expect(hrefOf('')).toBe('/mindstone/agents/~');
    fireEvent.click(screen.getByTestId('ms-agent-open-.'));
    expect(screen.getByTestId('where').textContent).toBe('/mindstone/agents/~002e');
    fireEvent.click(screen.getByTestId('ms-agent-open-..'));
    expect(screen.getByTestId('where').textContent).toBe('/mindstone/agents/~002e002e');
    fireEvent.click(screen.getByTestId('ms-agent-open-'));
    expect(screen.getByTestId('where').textContent).toBe('/mindstone/agents/~');
  });
});
