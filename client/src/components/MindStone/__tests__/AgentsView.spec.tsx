/**
 * MindStone > Agents (console #203), read-only: the gateway's GET /admin/agents through the admin
 * proxy, against a stub of the response shape, with the English strings a reader sees.
 */
import { fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import type { AgentView } from '../AgentsView';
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
  return render(
    <MemoryRouter initialEntries={['/mindstone/agents']}>
      <MindStoneAgentsView />
      <Routes>
        <Route path="*" element={<Where />} />
      </Routes>
    </MemoryRouter>,
  );
}

const nameOf = (id: string) => screen.getByTestId(`ms-agent-name-${id}`);

beforeEach(() => {
  jest.clearAllMocks();
  serve([DEFAULT_AGENT, RESEARCH_BOT]);
});

describe('MindStone > Agents (console #203)', () => {
  it('shows a loading line while the list is on its way', () => {
    mockGet.mockImplementation(() => new Promise(() => {}));
    renderView();
    expect(screen.getByTestId('ms-agents-loading')).toHaveTextContent('Loading agents…');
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

  it('shows one card per agent, with the gateway name when it is not a placeholder', async () => {
    renderView();
    expect(await screen.findByTestId('ms-agents-list')).toBeInTheDocument();
    expect(nameOf('default')).toHaveTextContent('MindStone');
    expect(nameOf('research_bot')).toHaveTextContent('Research bot');
  });

  it('a placeholder name reads MindStone (<id>), never the raw title', async () => {
    serve([withAgent({ id: 'notes_bot', name: 'MindStone Agent', nameIsPlaceholder: true })]);
    renderView();
    await screen.findByTestId('ms-agent-notes_bot');
    expect(nameOf('notes_bot')).toHaveTextContent('MindStone (notes_bot)');
    expect(nameOf('notes_bot')).not.toHaveTextContent('MindStone Agent');
  });

  it('a placeholder name on the default agent reads MindStone, not MindStone (default)', async () => {
    serve([{ ...DEFAULT_AGENT, name: 'MindStone Agent', nameIsPlaceholder: true }]);
    renderView();
    await screen.findByTestId('ms-agent-default');
    expect(nameOf('default').textContent).toBe('MindStone');
    expect(nameOf('default')).not.toHaveTextContent('MindStone (default)');
  });

  it('shows the purpose', async () => {
    renderView();
    expect(await screen.findByTestId('ms-agent-purpose-research_bot')).toHaveTextContent(
      'Looks things up and sums them up.',
    );
  });

  it('shows the model chip provider · model, about N pages', async () => {
    renderView();
    expect(await screen.findByTestId('ms-agent-model-research_bot')).toHaveTextContent(
      'ollama · qwen3:14b, about 63 pages',
    );
    expect(screen.queryByTestId('ms-agent-model-removed-research_bot')).toBeNull();
  });

  it('shows the persona, or No persona when the agent has none', async () => {
    renderView();
    expect(await screen.findByTestId('ms-agent-persona-research_bot')).toHaveTextContent('Analyst');
    expect(screen.getByTestId('ms-agent-persona-default')).toHaveTextContent('No persona');
  });

  it('says Admins only for an agent only Admins can use', async () => {
    renderView();
    expect(await screen.findByTestId('ms-agent-access-research_bot')).toHaveTextContent(
      'Admins only',
    );
  });

  it('says Everyone for an agent everyone can use', async () => {
    serve([withAgent({ access: 'everyone' })]);
    renderView();
    expect(await screen.findByTestId('ms-agent-access-research_bot')).toHaveTextContent('Everyone');
  });

  it('says Everyone (always) for the default agent', async () => {
    renderView();
    expect(await screen.findByTestId('ms-agent-access-default')).toHaveTextContent(
      'Everyone (always)',
    );
  });

  it('lists the agents it talks with', async () => {
    renderView();
    expect(await screen.findByTestId('ms-agent-talk-research_bot-with')).toHaveTextContent(
      'Talks with: MindStone',
    );
  });

  it('says talks to other agents is off when the agent talks to none', async () => {
    serve([withAgent({ talks: { state: 'off' }, pairView: [], askSelf: false })]);
    renderView();
    expect(await screen.findByTestId('ms-agent-talk-research_bot-off')).toHaveTextContent(
      'Talks to other agents: off',
    );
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
    expect(await screen.findByTestId('ms-agent-talk-research_bot-config')).toHaveTextContent(
      'One-way, set in config',
    );
  });

  it('says one-way, set in config for a one-way pair beside the ones it talks with', async () => {
    serve([
      withAgent({
        pairView: [
          { id: 'default', name: 'MindStone', state: 'on' },
          { id: 'other', name: 'Other', state: 'one-way', reason: 'routing.delegation.agents' },
        ],
      }),
    ]);
    renderView();
    expect(await screen.findByTestId('ms-agent-talk-research_bot-with')).toHaveTextContent(
      'Talks with: MindStone',
    );
    expect(screen.getByTestId('ms-agent-talk-research_bot-one-way')).toHaveTextContent(
      'One-way, set in config',
    );
  });

  it('says the agent can ask itself', async () => {
    renderView();
    expect(await screen.findByTestId('ms-agent-talk-default-self')).toHaveTextContent(
      'Can ask itself',
    );
    expect(screen.queryByTestId('ms-agent-talk-research_bot-self')).toBeNull();
  });

  it('shows the default badge on the default agent only', async () => {
    renderView();
    expect(await screen.findByTestId('ms-agent-default-default')).toHaveTextContent(
      'Default · answers connectors',
    );
    expect(screen.getByTestId('ms-agent-default-default').textContent).toBe(
      'Default · answers connectors',
    );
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
    expect(screen.getByTestId('ms-agent-default-research_bot').textContent).toBe('Default');
  });

  it('shows Answers connectors when a different agent answers connectors', async () => {
    serve([withAgent({ isDefault: false, answersConnectors: true })]);
    renderView();
    await screen.findByTestId('ms-agents-list');
    expect(screen.queryByTestId('ms-agent-default-research_bot')).not.toBeNull();
    expect(screen.getByTestId('ms-agent-default-research_bot').textContent).toBe(
      'Answers connectors',
    );
  });

  it('shows an amber chip when the model was removed from the available list', async () => {
    serve([withAgent({ model: { ...RESEARCH_BOT.model, allowed: false } })]);
    renderView();
    await screen.findByTestId('ms-agents-list');
    expect(screen.queryByTestId('ms-agent-model-removed-research_bot')).not.toBeNull();
    const chip = screen.getByTestId('ms-agent-model-removed-research_bot');
    expect(chip).toHaveTextContent(
      'This model was removed from the available list. The agent keeps working until the model is unavailable; choose a replacement.',
    );
    expect(chip).toHaveClass('border-status-warning', 'text-text-warning');
  });

  it('shows an agent whose id is not addressable as a read-only card', async () => {
    serve([withAgent({ addressable: false })]);
    renderView();
    expect(await screen.findByTestId('ms-agent-readonly-research_bot')).toHaveTextContent(
      'Read-only',
    );
    expect(screen.getByTestId('ms-agent-chat-research_bot')).toBeDisabled();
    expect(screen.getByTestId('ms-agent-edit-research_bot')).toBeDisabled();
    expect(screen.getByTestId('ms-agent-remove-research_bot')).toBeDisabled();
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
    fireEvent.click(await screen.findByTestId('ms-agent-chat-research_bot'));
    expect(screen.getByTestId('where').textContent).toBe(
      '/c/new?endpoint=MindStone&model=mindstone%2Fresearch_bot',
    );
  });

  it('Edit and Remove are disabled with the editor tooltip and send no request', async () => {
    renderView();
    const edit = await screen.findByTestId('ms-agent-edit-research_bot');
    const remove = screen.getByTestId('ms-agent-remove-research_bot');
    expect(edit).toBeDisabled();
    expect(edit).toHaveAttribute('title', 'Arrives with the agent editor');
    expect(remove).toBeDisabled();
    expect(remove).toHaveAttribute('title', 'Arrives with the agent editor');
    fireEvent.click(edit);
    fireEvent.click(remove);
    expect(mockPost).not.toHaveBeenCalled();
    expect(mockPut).not.toHaveBeenCalled();
    expect(mockPatch).not.toHaveBeenCalled();
    expect(mockDelete).not.toHaveBeenCalled();
    expect(mockGet).toHaveBeenCalledTimes(1);
  });
});
