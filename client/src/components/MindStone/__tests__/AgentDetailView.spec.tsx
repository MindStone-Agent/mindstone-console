/**
 * MindStone > Agents > agent detail (console #203, #249): the gateway's GET /admin/agents through
 * the admin proxy, picking one agent by the id in the path, with GET /admin/agents/options saying
 * whether the model reads images, against stubs of the response shapes, and the English strings a
 * reader sees; then Edit, Change model and Remove, whose write answers follow MindStone-Agent #683's
 * API reference at 28a4ffbe (test/agentsFixtures). The page writes only through Save, Confirm and
 * Remove: a test that uses none of them sends no write.
 */
import { Component, type ReactNode } from 'react';
import { act, fireEvent, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation, useNavigate } from 'react-router-dom';
import MindStoneAgentsView, {
  agentDetailPath,
  agentIdFromPathSegment,
  agentPathSegment,
  lastPathSegment,
  type AgentView,
} from '../AgentsView';
import {
  adminOptions,
  adminRemoved,
  adminRemovedLeft,
  refusalBody,
  RUNNING_TEXT,
} from 'test/agentsFixtures';
import MindStoneAgentDetailView, { type ModelOptionView } from '../AgentDetailView';
import { renderWithQueryClient } from 'test/queryClient';
import english from '~/locales/en/translation.json';
import agentsFixture from './agents.fixture.json';

const mockGet = jest.fn();
const mockPost = jest.fn();
const mockPut = jest.fn();
const mockPatch = jest.fn();
const mockDelete = jest.fn();
jest.mock('librechat-data-provider', () => ({
  ...jest.requireActual('librechat-data-provider'),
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
const OPTIONS_URL = '/api/mindstone/admin/agents/options';
const READONLY_NOTE = "This agent's id can't be opened from the Console; rename it in the config.";
const WRITE_BLOCKED =
  "This agent's id is reserved, too long, or starts with a dot, so you can't edit or remove it here. Change its id in the config file to manage it here.";
const UNSAVED_REASON = 'Save or cancel your other changes before changing the model.';

// What GET /api/mindstone/admin/agents/options lists: the models the agents may use.
const MODELS: ModelOptionView[] = [
  {
    id: 'ollama/qwen3:14b',
    provider: 'ollama',
    name: 'Qwen 3 14B',
    contextWindowTokens: 40960,
    pages: 63,
    readsImages: false,
  },
  {
    id: 'llava:13b',
    provider: 'ollama',
    name: 'LLaVA 13B',
    contextWindowTokens: 40960,
    pages: 63,
    readsImages: true,
  },
];

function withAgent(over: Partial<AgentView> = {}): AgentView {
  return { ...RESEARCH_BOT, ...over };
}

/** Serves the list and the options read; models null makes the options read fail. */
function serve(agents: AgentView[], models: ModelOptionView[] | null = MODELS) {
  mockGet.mockImplementation(async (url: string) => {
    if (url === AGENTS_URL) return { ok: true, agents };
    if (url === OPTIONS_URL) {
      if (models === null) throw new Error('options unavailable');
      return { ok: true, models };
    }
    throw new Error(`unexpected GET ${url}`);
  });
}

const listCalls = () => mockGet.mock.calls.filter(([url]) => url === AGENTS_URL).length;

function Where() {
  const location = useLocation();
  return <p data-testid="where">{`${location.pathname}${location.search}`}</p>;
}

/** The history entry's router state, and a Back button. */
function StateProbe() {
  const location = useLocation();
  const navigate = useNavigate();
  return (
    <>
      <p data-testid="state">{JSON.stringify(location.state ?? null)}</p>
      <button type="button" data-testid="back" onClick={() => navigate(-1)} />
    </>
  );
}

/** The text of every element aria-describedby names. */
function describedText(element: Element): string {
  return (element.getAttribute('aria-describedby') ?? '')
    .split(' ')
    .filter(Boolean)
    .map((id) => document.getElementById(id)?.textContent ?? '')
    .join(' ')
    .trim();
}

function PathProbe() {
  return <p data-testid="path">{useLocation().pathname}</p>;
}

/** The list and the detail page under one router, starting on the list. */
function renderApp() {
  return renderWithQueryClient(
    <MemoryRouter initialEntries={['/mindstone/agents']}>
      <PathProbe />
      <Routes>
        <Route path="mindstone/agents" element={<MindStoneAgentsView />} />
        <Route path="mindstone/agents/:agentId" element={<MindStoneAgentDetailView />} />
        <Route path="*" element={<Where />} />
      </Routes>
    </MemoryRouter>,
  );
}

/**
 * Ids a hand-edited config can hold, the path segment each card links to, and the id as the detail
 * page shows it (hidden characters such as a lone surrogate shown as \u{XXXX}).
 */
const ROUND_TRIP: { label: string; id: string; segment: string; shown: string }[] = [
  { label: 'a plain id', id: 'research_bot', segment: 'research_bot', shown: 'research_bot' },
  { label: 'three dots', id: '...', segment: '...', shown: '...' },
  { label: 'a dot', id: '.', segment: '~002e', shown: '.' },
  { label: 'two dots', id: '..', segment: '~002e002e', shown: '..' },
  { label: 'the empty id', id: '', segment: '~', shown: '' },
  { label: 'a slash', id: 'a/b', segment: '~0061002f0062', shown: 'a/b' },
  { label: 'an encoded slash', id: 'a%2Fb', segment: '~00610025003200460062', shown: 'a%2Fb' },
  { label: 'a percent sign alone', id: '%', segment: '~0025', shown: '%' },
  { label: 'an encoded dot', id: '%2e', segment: '~002500320065', shown: '%2e' },
  { label: 'a space', id: 'bad id', segment: '~006200610064002000690064', shown: 'bad id' },
  { label: 'a lone high surrogate', id: '\ud800', segment: '~d800', shown: '\\u{D800}' },
  {
    label: 'a lone low surrogate and a letter',
    id: '\udc00x',
    segment: '~dc000078',
    shown: '\\u{DC00}x',
  },
  { label: 'an emoji', id: '\u{1F600}', segment: '~d83dde00', shown: '\u{1F600}' },
  { label: 'a tilde', id: '~', segment: '~007e', shown: '~' },
  {
    label: 'an id shaped like an encoded one',
    id: '~0061',
    segment: '~007e0030003000360031',
    shown: '~0061',
  },
  { label: 'a question mark and a hash', id: '?x#y', segment: '~003f007800230079', shown: '?x#y' },
  { label: 'a backslash', id: 'a\\b', segment: '~0061005c0062', shown: 'a\\b' },
  // The New agent page's own segment, in any case, never names an agent.
  { label: 'new', id: 'new', segment: '~006e00650077', shown: 'new' },
  { label: 'New', id: 'New', segment: '~004e00650077', shown: 'New' },
  { label: 'NEW', id: 'NEW', segment: '~004e00450057', shown: 'NEW' },
];

function renderDetail(id: string) {
  return renderWithQueryClient(
    <MemoryRouter initialEntries={[agentDetailPath(id)]}>
      <Routes>
        <Route path="mindstone/agents/:agentId" element={<MindStoneAgentDetailView />} />
        <Route path="mindstone/agents" element={<p data-testid="agents-list-page" />} />
        <Route path="*" element={<Where />} />
      </Routes>
    </MemoryRouter>,
  );
}

const textOf = async (testId: string) => (await screen.findByTestId(testId)).textContent;

beforeEach(() => {
  jest.clearAllMocks();
  serve([DEFAULT_AGENT, RESEARCH_BOT]);
});

/** Set by a test that uses Save, Confirm or Remove; any other test must send no write. */
let wroteOnPurpose = false;
beforeEach(() => {
  wroteOnPurpose = false;
});
afterEach(() => {
  if (wroteOnPurpose) return;
  for (const mock of [mockPost, mockPut, mockPatch, mockDelete]) {
    // A check every test here must pass: no write unless the test used Save, Confirm or Remove.
    // eslint-disable-next-line jest/no-standalone-expect -- a check every test here must pass
    expect(mock).not.toHaveBeenCalled();
  }
});

describe('MindStone > Agent detail (console #203)', () => {
  it('shows a loading line while the list is on its way', async () => {
    mockGet.mockImplementation(() => new Promise(() => {}));
    renderDetail('research_bot');
    expect(await textOf('ms-agent-detail-loading')).toBe('Loading agents…');
    expect(screen.queryByTestId('ms-agent-detail-id')).toBeNull();
    expect(screen.queryByTestId('ms-agent-detail-not-found')).toBeNull();
  });

  it('says the gateway could not be reached, and Retry reads the list again', async () => {
    mockGet.mockRejectedValue({
      response: { status: 502, data: { ok: false, error: "the MindStone gateway didn't answer" } },
    });
    renderDetail('research_bot');
    expect(await textOf('ms-agent-detail-load-error-text')).toBe(
      "The agents could not be read: the MindStone gateway didn't answer",
    );
    expect(screen.getByRole('alert')).toBe(screen.getByTestId('ms-agent-detail-load-error'));
    expect(screen.getByTestId('ms-agent-detail-retry').textContent).toBe('Retry');
    expect(screen.queryByTestId('ms-agent-detail-id')).toBeNull();
    serve([DEFAULT_AGENT, RESEARCH_BOT]);
    fireEvent.click(screen.getByTestId('ms-agent-detail-retry'));
    expect(await textOf('ms-agent-detail-id')).toBe('research_bot');
    expect(listCalls()).toBe(2);
    expect(screen.queryByTestId('ms-agent-detail-load-error')).toBeNull();
  });

  it('says it could not reach the gateway when the read fails without an answer', async () => {
    mockGet.mockRejectedValue(new Error('Network Error'));
    renderDetail('research_bot');
    expect(await textOf('ms-agent-detail-load-error-text')).toBe(
      'The agents could not be read: Could not reach the MindStone gateway.',
    );
    expect(screen.getByTestId('ms-agent-detail-retry').textContent).toBe('Retry');
  });

  it("says the agent isn't in the install's config with a link back to the list", async () => {
    renderDetail('missing_bot');
    await waitFor(() => {
      expect(screen.queryByTestId('ms-agent-detail-loading')).toBeNull();
    });
    const message = screen.queryByTestId('ms-agent-detail-not-found');
    expect(message).not.toBeNull();
    expect(message?.textContent).toBe("This agent isn't in the install's config");
    expect(screen.queryByTestId('ms-agent-detail-id')).toBeNull();
    const back = screen.queryByTestId('ms-agent-detail-not-found-back');
    expect(back).not.toBeNull();
    expect(back).toHaveAttribute('href', '/mindstone/agents');
    if (back) fireEvent.click(back);
    expect(await screen.findByTestId('agents-list-page')).toBeInTheDocument();
  });

  it('shows Read-only and disables Chat for an id that cannot be opened', async () => {
    serve([withAgent({ id: 'bad id', addressable: false })]);
    renderDetail('bad id');
    await screen.findByTestId('ms-agent-detail-id');
    const readonly = screen.queryByTestId('ms-agent-detail-readonly');
    expect(readonly).not.toBeNull();
    expect(readonly?.textContent).toBe('Read-only');
    expect(readonly).toHaveAccessibleDescription(READONLY_NOTE);
    const chat = screen.queryByTestId('ms-agent-detail-chat');
    expect(chat).not.toBeNull();
    expect(chat).toBeDisabled();
    expect(chat).toHaveAccessibleName('Chat with Research bot');
    expect(chat).toHaveAccessibleDescription(READONLY_NOTE);
  });

  it('keeps Chat enabled for a non-addressable agent whose id can be opened', async () => {
    serve([withAgent({ addressable: false })]);
    renderDetail('research_bot');
    const chat = await screen.findByTestId('ms-agent-detail-chat');
    expect(chat).not.toBeDisabled();
    expect(screen.queryByTestId('ms-agent-detail-readonly')).toBeNull();
  });

  it('shows the back link to the list', async () => {
    renderDetail('research_bot');
    const back = await screen.findByTestId('ms-agent-detail-back');
    expect(back.textContent).toBe('Back to agents');
    expect(back).toHaveAttribute('href', '/mindstone/agents');
    fireEvent.click(back);
    expect(await screen.findByTestId('agents-list-page')).toBeInTheDocument();
  });

  it("shows the agent's name and id", async () => {
    renderDetail('research_bot');
    expect(await textOf('ms-agent-detail-id')).toBe('research_bot');
    expect(screen.getByTestId('ms-agent-detail-name').textContent).toBe('Research bot');
  });

  it.each(ROUND_TRIP)(
    'opens the detail page from the card for $label',
    async ({ id, segment, shown }) => {
      serve([DEFAULT_AGENT, withAgent({ id, name: 'Awkward bot', addressable: false })]);
      renderApp();
      const link = await screen.findByTestId(`ms-agent-open-${id}`);
      expect(link.getAttribute('href')).toBe(`/mindstone/agents/${segment}`);
      fireEvent.click(link);
      expect(screen.getByTestId('path').textContent).toBe(`/mindstone/agents/${segment}`);
      await waitFor(() => {
        expect(screen.queryByTestId('ms-agent-detail-loading')).toBeNull();
      });
      expect(screen.queryByTestId('ms-agent-detail-not-found')).toBeNull();
      expect(screen.queryByTestId('ms-agent-detail-name')?.textContent).toBe('Awkward bot');
      expect(screen.queryByTestId('ms-agent-detail-id')?.textContent).toBe(shown);
    },
  );

  it('reads the agent id from a path that ends with a slash', () => {
    expect(lastPathSegment('/mindstone/agents/research_bot/')).toBe('research_bot');
    expect(lastPathSegment('/mindstone/agents/research_bot//')).toBe('research_bot');
    expect(lastPathSegment('/mindstone/agents/research_bot')).toBe('research_bot');
    expect(lastPathSegment('/mindstone/agents/~002e/')).toBe('~002e');
  });

  it("says the agent isn't in the install's config for a path no card links to", async () => {
    serve([
      withAgent({ id: 'bad id' }),
      withAgent({ id: 'a/b' }),
      withAgent({ id: 'a+b' }),
      withAgent({ id: 'a', name: 'Plain A' }),
      RESEARCH_BOT,
    ]);
    for (const path of [
      '/mindstone/agents/bad%20id',
      '/mindstone/agents/a%2Fb',
      '/mindstone/agents/a+b',
      '/mindstone/agents/%61',
      '/mindstone/agents/%72esearch_bot',
      '/mindstone/agents/~0061',
      '/mindstone/agents/~abc',
      '/mindstone/agents/~0061002F0062',
    ]) {
      const view = renderWithQueryClient(
        <MemoryRouter initialEntries={[path]}>
          <Routes>
            <Route path="mindstone/agents/:agentId" element={<MindStoneAgentDetailView />} />
          </Routes>
        </MemoryRouter>,
      );
      await waitFor(() => {
        expect(screen.queryByTestId('ms-agent-detail-loading')).toBeNull();
      });
      expect(screen.queryByTestId('ms-agent-detail-not-found')?.textContent).toBe(
        "This agent isn't in the install's config",
      );
      expect(screen.queryByTestId('ms-agent-detail-id')).toBeNull();
      view.unmount();
    }
  });

  it('opens the agent whose id matches exactly, not one that differs only in case', async () => {
    serve([
      withAgent({ id: 'research_bot', name: 'Lower bot' }),
      withAgent({ id: 'Research_Bot', name: 'Upper bot' }),
    ]);
    const lower = renderDetail('research_bot');
    expect(await textOf('ms-agent-detail-id')).toBe('research_bot');
    expect(screen.getByTestId('ms-agent-detail-name').textContent).toBe('Lower bot');
    lower.unmount();
    renderDetail('Research_Bot');
    expect(await textOf('ms-agent-detail-id')).toBe('Research_Bot');
    expect(screen.getByTestId('ms-agent-detail-name').textContent).toBe('Upper bot');
  });

  it('shows a placeholder name from the gateway as it came, MindStone (research_bot)', async () => {
    serve([withAgent({ name: 'MindStone (research_bot)', nameIsPlaceholder: true })]);
    renderDetail('research_bot');
    expect(await textOf('ms-agent-detail-id')).toBe('research_bot');
    const name = screen.getByTestId('ms-agent-detail-name');
    expect(name.tagName).toBe('H1');
    expect(name.textContent).toBe('MindStone (research_bot)');
  });

  it('shows the purpose, or No purpose when it is empty', async () => {
    const first = renderDetail('research_bot');
    expect(await textOf('ms-agent-detail-purpose')).toBe('Looks things up and sums them up.');
    first.unmount();
    serve([withAgent({ purpose: '' })]);
    renderDetail('research_bot');
    expect(await textOf('ms-agent-detail-purpose')).toBe('No purpose');
  });

  it('shows the identity state as plain words: Formed, Pending and Missing', async () => {
    const formed = renderDetail('research_bot');
    expect(await textOf('ms-agent-detail-identity')).toBe('Formed');
    formed.unmount();
    serve([withAgent({ identity: 'pending' })]);
    const pending = renderDetail('research_bot');
    expect(await textOf('ms-agent-detail-identity')).toBe('Pending');
    pending.unmount();
    serve([withAgent({ identity: 'missing' })]);
    renderDetail('research_bot');
    expect(await textOf('ms-agent-detail-identity')).toBe('Missing');
  });

  it('shows the model with its provider, size and that it reads images', async () => {
    const first = renderDetail('research_bot');
    expect(await textOf('ms-agent-detail-model')).toBe(
      'ollama/qwen3:14b, holds about 63 pages, does not read images',
    );
    first.unmount();
    serve([withAgent({ model: { ...RESEARCH_BOT.model, id: 'llava:13b' } })]);
    renderDetail('research_bot');
    expect(await textOf('ms-agent-detail-model')).toBe(
      'ollama · llava:13b, holds about 63 pages, reads images',
    );
  });

  it('leaves out whether it reads images when the options list does not say', async () => {
    serve([withAgent({ model: { ...RESEARCH_BOT.model, allowed: false } })], []);
    const first = renderDetail('research_bot');
    expect(await textOf('ms-agent-detail-model')).toBe('ollama/qwen3:14b, holds about 63 pages');
    first.unmount();
    serve([RESEARCH_BOT], null);
    const second = renderDetail('research_bot');
    expect(await textOf('ms-agent-detail-model')).toBe('ollama/qwen3:14b, holds about 63 pages');
    second.unmount();
    serve(
      [RESEARCH_BOT],
      [{ id: 'ollama/qwen3:14b', provider: 'openrouter', pages: 63, readsImages: true }],
    );
    renderDetail('research_bot');
    expect(await textOf('ms-agent-detail-model')).toBe('ollama/qwen3:14b, holds about 63 pages');
  });

  it('leaves out whether it reads images when matching options disagree', async () => {
    serve(
      [RESEARCH_BOT],
      [
        { id: 'ollama/qwen3:14b', provider: 'ollama', pages: 63, readsImages: true },
        { id: 'ollama/qwen3:14b', provider: 'ollama', pages: 63, readsImages: false },
      ],
    );
    renderDetail('research_bot');
    expect(await textOf('ms-agent-detail-model')).toBe('ollama/qwen3:14b, holds about 63 pages');
  });

  it('takes reads images from the option whose provider and model both match', async () => {
    serve(
      [RESEARCH_BOT],
      [
        { id: 'ollama/qwen3:14b', provider: 'openrouter', pages: 63, readsImages: true },
        { id: 'ollama/qwen3:14b-vision', provider: 'ollama', pages: 63, readsImages: true },
        { id: 'ollama/qwen3:14b', provider: 'ollama', pages: 63, readsImages: false },
      ],
    );
    renderDetail('research_bot');
    expect(await textOf('ms-agent-detail-model')).toBe(
      'ollama/qwen3:14b, holds about 63 pages, does not read images',
    );
  });

  it('says nothing about images when the agent has no provider', async () => {
    const noProvider = withAgent({ model: { ...RESEARCH_BOT.model, provider: null } });
    serve(
      [noProvider],
      [{ id: 'ollama/qwen3:14b', provider: 'ollama', pages: 63, readsImages: true }],
    );
    const first = renderDetail('research_bot');
    expect(await textOf('ms-agent-detail-model')).toBe('ollama/qwen3:14b, holds about 63 pages');
    first.unmount();
    serve(
      [noProvider],
      [
        { id: 'ollama/qwen3:14b', provider: 'ollama', pages: 63, readsImages: false },
        { id: 'ollama/qwen3:14b', provider: 'openrouter', pages: 63, readsImages: true },
      ],
    );
    renderDetail('research_bot');
    expect(await textOf('ms-agent-detail-model')).toBe('ollama/qwen3:14b, holds about 63 pages');
  });

  it('does not repeat a provider the model id already names', async () => {
    serve(
      [withAgent({ model: { ...RESEARCH_BOT.model, id: 'ollama/glm-5.3-flash:cloud' } })],
      [{ id: 'ollama/glm-5.3-flash:cloud', provider: 'ollama', pages: 63, readsImages: false }],
    );
    const first = renderDetail('research_bot');
    expect(await textOf('ms-agent-detail-model')).toBe(
      'ollama/glm-5.3-flash:cloud, holds about 63 pages, does not read images',
    );
    first.unmount();
    serve([withAgent({ model: { ...RESEARCH_BOT.model, id: 'ollama-mirror/qwen3:14b' } })], []);
    const second = renderDetail('research_bot');
    expect(await textOf('ms-agent-detail-model')).toBe(
      'ollama · ollama-mirror/qwen3:14b, holds about 63 pages',
    );
    second.unmount();
    // A model Pi doesn't list: the gateway sets its provider to the id itself.
    serve(
      [withAgent({ model: { ...RESEARCH_BOT.model, id: 'qwen3:14b', provider: 'qwen3:14b' } })],
      [],
    );
    renderDetail('research_bot');
    expect(await textOf('ms-agent-detail-model')).toBe('qwen3:14b, holds about 63 pages');
  });

  it('shows the model without a provider or a size', async () => {
    serve([withAgent({ model: { ...RESEARCH_BOT.model, provider: null } })]);
    const first = renderDetail('research_bot');
    expect(await textOf('ms-agent-detail-model')).toBe('ollama/qwen3:14b, holds about 63 pages');
    first.unmount();
    serve([withAgent({ model: { ...RESEARCH_BOT.model, provider: null, pages: null } })]);
    const second = renderDetail('research_bot');
    expect(await textOf('ms-agent-detail-model')).toBe('ollama/qwen3:14b');
    second.unmount();
    serve([withAgent({ model: { ...RESEARCH_BOT.model, pages: null } })]);
    renderDetail('research_bot');
    expect(await textOf('ms-agent-detail-model')).toBe('ollama/qwen3:14b, does not read images');
  });

  it('says No model set when the model id is null', async () => {
    serve([withAgent({ model: { ...RESEARCH_BOT.model, id: null } })]);
    renderDetail('research_bot');
    expect(await textOf('ms-agent-detail-model')).toBe('No model set');
  });

  it('shows an amber note when the model was removed from the available list', async () => {
    serve([withAgent({ model: { ...RESEARCH_BOT.model, allowed: false } })]);
    renderDetail('research_bot');
    await screen.findByTestId('ms-agent-detail-id');
    const note = screen.queryByTestId('ms-agent-detail-model-removed');
    expect(note).not.toBeNull();
    expect(note?.tagName).toBe('DD');
    expect(note).not.toHaveAttribute('role');
    expect(note?.textContent).toBe(
      'This model was removed from the available list. The agent keeps working until the model is unavailable; choose a replacement.',
    );
    expect(note?.querySelector('[role="status"]')?.textContent).toBe(
      'This model was removed from the available list. The agent keeps working until the model is unavailable; choose a replacement.',
    );
    expect(note).toHaveClass('border-status-warning', 'text-text-warning');
  });

  it('wraps a long name, id and reason inside the card instead of cutting them off', async () => {
    serve([
      withAgent({
        id: 'x'.repeat(64),
        name: 'n'.repeat(80),
        purpose: 'p'.repeat(120),
        talks: { state: 'config', reason: 'routing.delegation.agents' },
        pairView: [
          { id: 'other_bot', name: 'o'.repeat(80), state: 'one-way', reason: 'r'.repeat(80) },
        ],
      }),
    ]);
    renderDetail('x'.repeat(64));
    await screen.findByTestId('ms-agent-detail-id');
    const name = screen.getByTestId('ms-agent-detail-name');
    expect(name).toHaveClass('min-w-0', '[overflow-wrap:anywhere]');
    const details = screen.getByTestId('ms-agent-detail-id').closest('dl');
    expect(details).toHaveClass('[&_dd]:[overflow-wrap:anywhere]');
    expect(screen.getByTestId('ms-agent-detail-id')).toHaveClass('break-all');
    expect(screen.getByTestId('ms-agent-detail-id').textContent).toBe('x'.repeat(64));
    expect(screen.getByTestId('ms-agent-detail-talks-reason')).toHaveClass(
      '[overflow-wrap:anywhere]',
    );
    expect(screen.getByTestId('ms-agent-detail-pair-name-other_bot')).toHaveClass(
      'min-w-0',
      '[overflow-wrap:anywhere]',
    );
    expect(screen.getByTestId('ms-agent-detail-pair-reason-other_bot')).toHaveClass(
      'min-w-0',
      '[overflow-wrap:anywhere]',
    );
  });

  it('shows no amber note when the model is still available', async () => {
    renderDetail('research_bot');
    await screen.findByTestId('ms-agent-detail-id');
    expect(screen.queryByTestId('ms-agent-detail-model-removed')).toBeNull();
  });

  it('shows the persona, or No persona when the agent has none', async () => {
    const first = renderDetail('research_bot');
    expect(await textOf('ms-agent-detail-persona')).toBe('Analyst');
    first.unmount();
    serve([DEFAULT_AGENT]);
    renderDetail('default');
    expect(await textOf('ms-agent-detail-persona')).toBe('No persona');
  });

  it('says who can use the agent: Admins only, Everyone or Everyone (always)', async () => {
    const admins = renderDetail('research_bot');
    expect(await textOf('ms-agent-detail-access')).toBe('Admins only');
    admins.unmount();
    serve([withAgent({ access: 'everyone' })]);
    const everyone = renderDetail('research_bot');
    expect(await textOf('ms-agent-detail-access')).toBe('Everyone');
    everyone.unmount();
    serve([DEFAULT_AGENT]);
    renderDetail('default');
    expect(await textOf('ms-agent-detail-access')).toBe('Everyone (always)');
  });

  it("says Ranked Recall follows the install's setting", async () => {
    renderDetail('research_bot');
    expect(await textOf('ms-agent-detail-recall')).toBe("Follows the install's setting");
  });

  it('shows the default badge on the default agent only', async () => {
    const first = renderDetail('default');
    expect(await textOf('ms-agent-detail-default')).toBe('Default · answers connectors');
    first.unmount();
    const research = renderDetail('research_bot');
    await screen.findByTestId('ms-agent-detail-id');
    expect(screen.queryByTestId('ms-agent-detail-default')).toBeNull();
    research.unmount();
    serve([withAgent({ isDefault: true, answersConnectors: false })]);
    renderDetail('research_bot');
    expect(await textOf('ms-agent-detail-default')).toBe('Default');
  });

  it('shows the talk switch state and its reason', async () => {
    const on = renderDetail('research_bot');
    expect(await textOf('ms-agent-detail-talks-state')).toBe('Talks to other agents: on');
    expect(screen.queryByTestId('ms-agent-detail-talks-reason')).toBeNull();
    on.unmount();
    serve([withAgent({ talks: { state: 'off' }, pairView: [] })]);
    const off = renderDetail('research_bot');
    expect(await textOf('ms-agent-detail-talks-state')).toBe('Talks to other agents: off');
    off.unmount();
    serve([
      withAgent({
        talks: { state: 'config', reason: 'routing.delegation.agents' },
        pairView: [],
      }),
    ]);
    renderDetail('research_bot');
    expect(await textOf('ms-agent-detail-talks-state')).toBe('One-way, set in config');
    expect(screen.queryByTestId('ms-agent-detail-talks-reason')?.textContent).toBe(
      'routing.delegation.agents',
    );
  });

  it('lists every pair with its state, and a one-way pair with its reason', async () => {
    serve([NETWORK_BOT]);
    const first = renderDetail('network_bot');
    await screen.findByTestId('ms-agent-detail-pairs');
    expect(await textOf('ms-agent-detail-pair-name-default')).toBe('MindStone');
    expect(await textOf('ms-agent-detail-pair-state-default')).toBe('On');
    expect(await textOf('ms-agent-detail-pair-name-research_bot')).toBe('Research bot');
    expect(await textOf('ms-agent-detail-pair-state-research_bot')).toBe('On');
    expect(await textOf('ms-agent-detail-pair-name-other_bot')).toBe('Other bot');
    expect(await textOf('ms-agent-detail-pair-state-other_bot')).toBe('One-way');
    expect(screen.queryByTestId('ms-agent-detail-pair-reason-other_bot')?.textContent).toBe(
      'routing.delegation.agents',
    );
    expect(screen.queryByTestId('ms-agent-detail-pair-reason-default')).toBeNull();
    first.unmount();
    serve([
      withAgent({
        pairView: [
          { id: 'default', name: 'MindStone', state: 'on' },
          { id: 'quiet_bot', name: 'Quiet bot', state: 'off' },
        ],
      }),
    ]);
    renderDetail('research_bot');
    expect(await textOf('ms-agent-detail-pair-state-quiet_bot')).toBe('Off');
    expect(screen.queryByTestId('ms-agent-detail-pair-reason-quiet_bot')).toBeNull();
  });

  it('says the agent can ask itself only when it is set', async () => {
    const first = renderDetail('default');
    expect(await textOf('ms-agent-detail-ask-self')).toBe('Can ask itself');
    first.unmount();
    renderDetail('research_bot');
    await screen.findByTestId('ms-agent-detail-id');
    expect(screen.queryByTestId('ms-agent-detail-ask-self')).toBeNull();
  });

  it('puts the headings in order', async () => {
    renderDetail('research_bot');
    await screen.findByTestId('ms-agent-detail-id');
    const headings = screen.getAllByRole('heading');
    expect(headings.map((heading) => heading.tagName)).toEqual(['H1', 'H2', 'H2']);
    expect(headings.map((heading) => heading.textContent)).toEqual([
      'Research bot',
      'Details',
      'Talking to other agents',
    ]);
  });

  it('Chat opens a new chat on the agent model', async () => {
    renderDetail('research_bot');
    const chat = await screen.findByTestId('ms-agent-detail-chat');
    expect(chat).toHaveAccessibleName('Chat with Research bot');
    expect(chat).not.toBeDisabled();
    fireEvent.click(chat);
    expect(screen.getByTestId('where').textContent).toBe(
      '/c/new?endpoint=MindStone&model=mindstone%2Fresearch_bot',
    );
  });

  it('the page sends no write until Save, Confirm or Remove', async () => {
    renderDetail('research_bot');
    await screen.findByTestId('ms-agent-detail-chat');
    expect(screen.getByTestId('ms-agent-detail-edit')).toHaveAccessibleName('Edit Research bot');
    expect(screen.getByTestId('ms-agent-detail-remove')).toHaveAccessibleName(
      'Remove Research bot',
    );
    // Edit opens the form and Cancel closes it; Remove opens the dialog and Cancel closes it.
    fireEvent.click(screen.getByTestId('ms-agent-detail-edit'));
    fireEvent.click(await screen.findByTestId('ms-agent-form-cancel'));
    fireEvent.click(screen.getByTestId('ms-agent-detail-remove'));
    const dialog = await screen.findByTestId('ms-agent-remove-dialog');
    for (const button of Array.from(dialog.querySelectorAll('button'))) fireEvent.click(button);
    await waitFor(() => expect(screen.queryByTestId('ms-agent-remove-dialog')).toBeNull());
    expect(mockPost).not.toHaveBeenCalled();
    expect(mockPut).not.toHaveBeenCalled();
    expect(mockPatch).not.toHaveBeenCalled();
    expect(mockDelete).not.toHaveBeenCalled();
    expect([...new Set(mockGet.mock.calls.map(([url]) => url))]).toEqual([AGENTS_URL, OPTIONS_URL]);
  });
});

/** The list page and the agent's page under one router, starting at `path` with router `state`. */
function renderAt(path: string, state?: unknown) {
  return renderWithQueryClient(
    <MemoryRouter initialEntries={[{ pathname: path, state }]}>
      <PathProbe />
      <Routes>
        <Route path="mindstone/agents" element={<MindStoneAgentsView />} />
        <Route path="mindstone/agents/:agentId" element={<MindStoneAgentDetailView />} />
        <Route path="*" element={<Where />} />
      </Routes>
    </MemoryRouter>,
  );
}

/** The gateway's list as the page reads it; a test changes `agents` to stand for a write. */
function gateway(start: AgentView[]) {
  const state = { agents: [...start] };
  mockGet.mockImplementation(async (url: string) => {
    if (url === AGENTS_URL) return { ok: true, agents: state.agents };
    if (url === OPTIONS_URL) return adminOptions();
    throw new Error(`unexpected GET ${url}`);
  });
  return state;
}

const ETAG_2 = '"22222222222222222222222222222222"';
const ETAG_3 = '"33333333333333333333333333333333"';
const patchUrl = (etag: string) => `${AGENTS_URL}/research_bot?ifMatch=${encodeURIComponent(etag)}`;
const typeInto = (testId: string, value: string) =>
  fireEvent.change(screen.getByTestId(testId), { target: { value } });

async function removeThroughDialog(name: string) {
  fireEvent.click(await screen.findByTestId('ms-agent-detail-remove'));
  fireEvent.change(await screen.findByTestId('ms-agent-remove-name'), { target: { value: name } });
  fireEvent.click(screen.getByTestId('ms-agent-remove-confirm'));
}

describe('MindStone > Agent detail, Edit, Change model and Remove (console #249)', () => {
  it('Edit opens the form in edit mode on the same route; Cancel returns to the read view', async () => {
    gateway([DEFAULT_AGENT, RESEARCH_BOT]);
    renderAt('/mindstone/agents/research_bot');
    fireEvent.click(await screen.findByTestId('ms-agent-detail-edit'));
    const form = await screen.findByTestId('ms-agent-form');
    expect(form).toHaveAttribute('data-mode', 'edit');
    expect(form).toHaveAttribute('data-scope', 'admin');
    // Opening the form sends nothing.
    expect(mockPatch).not.toHaveBeenCalled();
    expect(screen.getByTestId('path').textContent).toBe('/mindstone/agents/research_bot');
    expect(screen.queryByTestId('ms-agent-detail-purpose')).toBeNull();
    expect(screen.queryByTestId('ms-agent-detail-edit')).toBeNull();
    expect((screen.getByTestId('ms-agent-purpose-input') as HTMLInputElement).value).toBe(
      'Looks things up and sums them up.',
    );
    fireEvent.click(screen.getByTestId('ms-agent-form-cancel'));
    expect(screen.queryByTestId('ms-agent-form')).toBeNull();
    expect(screen.getByTestId('ms-agent-detail-purpose').textContent).toBe(
      'Looks things up and sums them up.',
    );
    expect(screen.getByTestId('path').textContent).toBe('/mindstone/agents/research_bot');
  });

  it('a saved change shows on the page, and a second change sends the new etag', async () => {
    wroteOnPurpose = true;
    const gw = gateway([DEFAULT_AGENT, RESEARCH_BOT]);
    mockPatch.mockImplementation(async (url: string, body: { purpose: string }) => {
      const etag = url === patchUrl(RESEARCH_BOT.etag) ? ETAG_2 : ETAG_3;
      const agent = { ...RESEARCH_BOT, purpose: body.purpose, etag };
      gw.agents = [DEFAULT_AGENT, agent];
      return { ok: true, agent };
    });
    renderAt('/mindstone/agents/research_bot');
    fireEvent.click(await screen.findByTestId('ms-agent-detail-edit'));
    await screen.findByTestId('ms-agent-form');
    typeInto('ms-agent-purpose-input', 'Finds sources.');
    fireEvent.click(screen.getByTestId('ms-agent-form-save'));
    expect((await screen.findByTestId('ms-agent-detail-purpose')).textContent).toBe(
      'Finds sources.',
    );
    expect(screen.getByTestId('ms-agent-detail-saved').textContent).toBe('Saved.');
    fireEvent.click(screen.getByTestId('ms-agent-detail-edit'));
    await screen.findByTestId('ms-agent-form');
    expect((screen.getByTestId('ms-agent-purpose-input') as HTMLInputElement).value).toBe(
      'Finds sources.',
    );
    typeInto('ms-agent-purpose-input', 'Finds and checks sources.');
    fireEvent.click(screen.getByTestId('ms-agent-form-save'));
    await waitFor(() => expect(mockPatch).toHaveBeenCalledTimes(2));
    expect(mockPatch.mock.calls).toEqual([
      [patchUrl(RESEARCH_BOT.etag), { purpose: 'Finds sources.' }],
      [patchUrl(ETAG_2), { purpose: 'Finds and checks sources.' }],
    ]);
    expect((await screen.findByTestId('ms-agent-detail-purpose')).textContent).toBe(
      'Finds and checks sources.',
    );
  });

  it('after a 412, Reload shows the agent as the gateway has it now, and the next save sends its etag', async () => {
    wroteOnPurpose = true;
    const gw = gateway([DEFAULT_AGENT, RESEARCH_BOT]);
    const renamed = { ...RESEARCH_BOT, name: 'Renamed bot', etag: ETAG_2 };
    mockPatch.mockImplementation(async (url: string, body: { purpose: string }) => {
      if (url === patchUrl(RESEARCH_BOT.etag)) {
        throw { response: { status: 412, data: refusalBody('stale', 'stale') } };
      }
      const agent = { ...renamed, purpose: body.purpose, etag: ETAG_3 };
      gw.agents = [DEFAULT_AGENT, agent];
      return { ok: true, agent };
    });
    renderAt('/mindstone/agents/research_bot');
    fireEvent.click(await screen.findByTestId('ms-agent-detail-edit'));
    await screen.findByTestId('ms-agent-form');
    typeInto('ms-agent-purpose-input', 'Finds sources.');
    fireEvent.click(screen.getByTestId('ms-agent-form-save'));
    expect((await screen.findByTestId('ms-agent-form-error')).textContent).toContain(
      'Someone changed this agent since you opened it.',
    );
    // Someone else renamed the agent meanwhile.
    gw.agents = [DEFAULT_AGENT, renamed];
    fireEvent.click(screen.getByTestId('ms-agent-form-reload'));
    await waitFor(() =>
      expect((screen.getByTestId('ms-agent-name-input') as HTMLInputElement).value).toBe(
        'Renamed bot',
      ),
    );
    expect((screen.getByTestId('ms-agent-purpose-input') as HTMLInputElement).value).toBe(
      'Looks things up and sums them up.',
    );
    expect(screen.queryByTestId('ms-agent-form-error')).toBeNull();
    typeInto('ms-agent-purpose-input', 'Finds sources.');
    fireEvent.click(screen.getByTestId('ms-agent-form-save'));
    await waitFor(() => expect(mockPatch).toHaveBeenCalledTimes(2));
    expect(mockPatch.mock.calls[1]).toEqual([patchUrl(ETAG_2), { purpose: 'Finds sources.' }]);
  });

  it('an agent whose model is not allowed shows the note and Change model in edit mode', async () => {
    wroteOnPurpose = true;
    const gone = { ...RESEARCH_BOT, model: { ...RESEARCH_BOT.model, allowed: false } };
    const gw = gateway([DEFAULT_AGENT, gone]);
    mockPatch.mockImplementation(async () => {
      const agent = {
        ...gone,
        etag: ETAG_2,
        model: {
          ...gone.model,
          id: 'openai/gpt-5-mini',
          provider: 'openai',
          pages: 615,
          allowed: true,
        },
      };
      gw.agents = [DEFAULT_AGENT, agent];
      return { ok: true, agent };
    });
    renderAt('/mindstone/agents/research_bot');
    fireEvent.click(await screen.findByTestId('ms-agent-detail-edit'));
    expect((await screen.findByTestId('ms-agent-model-locked-removed')).textContent).toBe(
      'This model was removed from the available list. The agent keeps working until the model is unavailable; choose a replacement.',
    );
    fireEvent.click(screen.getByTestId('ms-agent-change-model'));
    const option = await screen.findByTestId('ms-agent-change-model-option-openai/gpt-5-mini');
    fireEvent.click(option.querySelector('input') as HTMLElement);
    fireEvent.click(screen.getByTestId('ms-agent-change-model-confirm'));
    await waitFor(() => expect(screen.queryByTestId('ms-agent-change-model-dialog')).toBeNull());
    expect(mockPatch.mock.calls).toEqual([
      [patchUrl(RESEARCH_BOT.etag), { model: 'openai/gpt-5-mini', confirmModelChange: true }],
    ]);
    expect((await screen.findByTestId('ms-agent-model-locked-model')).textContent).toBe(
      'openai/gpt-5-mini, about 615 pages',
    );
    expect(screen.queryByTestId('ms-agent-model-locked-removed')).toBeNull();
  });

  it("Remove is replaced by its reason for default and the connectors' agent", async () => {
    gateway([
      DEFAULT_AGENT,
      withAgent({
        id: 'lead',
        name: 'Lead',
        answersConnectors: true,
        removable: { ok: false, reason: 'connectors' },
      }),
    ]);
    const first = renderDetail('default');
    expect((await screen.findByTestId('ms-agent-detail-remove-blocked')).textContent).toBe(
      "The default agent can't be removed.",
    );
    expect(screen.queryByTestId('ms-agent-detail-remove')).toBeNull();
    expect(screen.getByTestId('ms-agent-detail-edit')).toBeInTheDocument();
    first.unmount();
    renderDetail('lead');
    expect((await screen.findByTestId('ms-agent-detail-remove-blocked')).textContent).toBe(
      "Connectors answer as this agent, so it can't be removed. Make another agent the default first.",
    );
    expect(screen.queryByTestId('ms-agent-detail-remove')).toBeNull();
  });

  it("Remove stays offered while the agent is running, and the dialog shows the gateway's sentence", async () => {
    wroteOnPurpose = true;
    gateway([DEFAULT_AGENT, withAgent({ removable: { ok: false, reason: 'running' } })]);
    mockDelete.mockRejectedValue({
      response: { status: 409, data: refusalBody('running', RUNNING_TEXT) },
    });
    renderAt('/mindstone/agents/research_bot');
    await removeThroughDialog('Research bot');
    expect((await screen.findByTestId('ms-agent-remove-error')).textContent).toBe(RUNNING_TEXT);
    expect(screen.getByTestId('path').textContent).toBe('/mindstone/agents/research_bot');
  });

  it('removing from the agent page returns to the list, where it is gone', async () => {
    wroteOnPurpose = true;
    const gw = gateway([DEFAULT_AGENT, RESEARCH_BOT]);
    mockDelete.mockImplementation(async () => {
      gw.agents = [DEFAULT_AGENT];
      return adminRemovedLeft();
    });
    renderAt('/mindstone/agents/research_bot');
    await removeThroughDialog('Research bot');
    await waitFor(() => expect(screen.getByTestId('path').textContent).toBe('/mindstone/agents'));
    expect(mockDelete).toHaveBeenCalledTimes(1);
    expect(mockDelete).toHaveBeenCalledWith(patchUrl(RESEARCH_BOT.etag));
    expect((await screen.findByTestId('ms-agents-removed-text')).textContent).toBe(
      'Research bot was removed.',
    );
    expect(screen.queryByTestId('ms-agents-removed-note')?.textContent).toBe(
      adminRemovedLeft().note,
    );
    expect(screen.queryByTestId('ms-agent-research_bot')).toBeNull();
    expect(screen.getByTestId('ms-agent-default')).toBeInTheDocument();
  });

  it('removing with no note from the gateway shows none on the list', async () => {
    wroteOnPurpose = true;
    const gw = gateway([DEFAULT_AGENT, RESEARCH_BOT]);
    mockDelete.mockImplementation(async () => {
      gw.agents = [DEFAULT_AGENT];
      return adminRemoved();
    });
    renderAt('/mindstone/agents/research_bot');
    await removeThroughDialog('Research bot');
    expect((await screen.findByTestId('ms-agents-removed-text')).textContent).toBe(
      'Research bot was removed.',
    );
    expect(screen.queryByTestId('ms-agents-removed-note')).toBeNull();
  });

  it("a read-only agent's page has no Edit or Remove, even when opened in edit mode", async () => {
    gateway([
      withAgent({ id: 'bad id', addressable: false }),
      withAgent({ id: 'notes_bot', addressable: false }),
      withAgent({ id: 'options', addressable: false }),
      withAgent({ id: '.notes', addressable: false }),
    ]);
    for (const id of ['bad id', 'notes_bot', 'options', '.notes']) {
      const view = renderAt(agentDetailPath(id), { edit: true });
      await screen.findByTestId('ms-agent-detail-chat');
      expect([id, screen.queryByTestId('ms-agent-detail-edit')]).toEqual([id, null]);
      expect([id, screen.queryByTestId('ms-agent-detail-remove')]).toEqual([id, null]);
      expect([id, screen.queryByTestId('ms-agent-form')]).toEqual([id, null]);
      expect(screen.getByTestId('ms-agent-detail-id').textContent).toBe(id);
      // Chat opens notes_bot, options and .notes, so the page says why Edit and Remove aren't offered;
      // bad id has Read-only with its own note instead.
      expect([id, screen.queryByTestId('ms-agent-detail-write-blocked')?.textContent]).toEqual([
        id,
        id === 'bad id' ? undefined : WRITE_BLOCKED,
      ]);
      view.unmount();
    }
  });

  it('Change model waits, with its reason, while the form has unsaved changes', async () => {
    wroteOnPurpose = true;
    const gw = gateway([DEFAULT_AGENT, RESEARCH_BOT]);
    mockPatch.mockImplementation(async (_url: string, body: { purpose: string }) => {
      const agent = { ...RESEARCH_BOT, purpose: body.purpose, etag: ETAG_2 };
      gw.agents = [DEFAULT_AGENT, agent];
      return { ok: true, agent };
    });
    renderAt('/mindstone/agents/research_bot');
    fireEvent.click(await screen.findByTestId('ms-agent-detail-edit'));
    await screen.findByTestId('ms-agent-form');
    expect(screen.getByTestId('ms-agent-change-model')).not.toBeDisabled();
    typeInto('ms-agent-purpose-input', 'Finds sources.');
    const change = screen.getByTestId('ms-agent-change-model');
    expect(change).toBeDisabled();
    expect(describedText(change)).toBe(UNSAVED_REASON);
    expect(screen.getByTestId('ms-agent-change-model-reason').textContent).toBe(UNSAVED_REASON);
    fireEvent.click(change);
    expect(screen.queryByTestId('ms-agent-change-model-dialog')).toBeNull();
    // Back as it was: nothing unsaved, so Change model is offered again.
    typeInto('ms-agent-purpose-input', 'Looks things up and sums them up.');
    expect(screen.getByTestId('ms-agent-change-model')).not.toBeDisabled();
    typeInto('ms-agent-purpose-input', 'Finds sources.');
    fireEvent.click(screen.getByTestId('ms-agent-form-save'));
    expect((await screen.findByTestId('ms-agent-detail-purpose')).textContent).toBe(
      'Finds sources.',
    );
    fireEvent.click(screen.getByTestId('ms-agent-detail-edit'));
    await screen.findByTestId('ms-agent-form');
    expect(screen.getByTestId('ms-agent-change-model')).not.toBeDisabled();
    expect(screen.queryByTestId('ms-agent-change-model-reason')).toBeNull();
  });

  it('after a model change, focus moves to the Edit agent heading', async () => {
    wroteOnPurpose = true;
    const gw = gateway([DEFAULT_AGENT, RESEARCH_BOT]);
    mockPatch.mockImplementation(async () => {
      const agent = {
        ...RESEARCH_BOT,
        etag: ETAG_2,
        model: { ...RESEARCH_BOT.model, id: 'openai/gpt-5-mini', provider: 'openai', pages: 615 },
      };
      gw.agents = [DEFAULT_AGENT, agent];
      return { ok: true, agent };
    });
    renderAt('/mindstone/agents/research_bot');
    fireEvent.click(await screen.findByTestId('ms-agent-detail-edit'));
    await screen.findByTestId('ms-agent-form');
    const change = screen.getByTestId('ms-agent-change-model');
    change.focus();
    fireEvent.click(change);
    const option = await screen.findByTestId('ms-agent-change-model-option-openai/gpt-5-mini');
    fireEvent.click(option.querySelector('input') as HTMLElement);
    fireEvent.click(screen.getByTestId('ms-agent-change-model-confirm'));
    await waitFor(() => expect(screen.queryByTestId('ms-agent-change-model-dialog')).toBeNull());
    await waitFor(() =>
      expect(screen.getByTestId('ms-agent-model-locked-model').textContent).toBe(
        'openai/gpt-5-mini, about 615 pages',
      ),
    );
    // Past any focus a closing dialog hands back.
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    const heading = screen.getByTestId('ms-agent-detail-edit-heading');
    expect(heading.textContent).toBe('Edit agent');
    expect(document.activeElement).toBe(heading);
  });

  it("Reload after a stale Remove sends the agent's new etag", async () => {
    wroteOnPurpose = true;
    const gw = gateway([DEFAULT_AGENT, RESEARCH_BOT]);
    mockDelete.mockImplementation(async (url: string) => {
      if (url === patchUrl(ETAG_2)) {
        gw.agents = [DEFAULT_AGENT];
        return adminRemoved();
      }
      throw { response: { status: 412, data: refusalBody('stale', 'stale') } };
    });
    renderAt('/mindstone/agents/research_bot');
    await removeThroughDialog('Research bot');
    // Someone changed the agent meanwhile: the list now has its new etag.
    gw.agents = [DEFAULT_AGENT, { ...RESEARCH_BOT, etag: ETAG_2, purpose: 'Changed meanwhile.' }];
    fireEvent.click(await screen.findByTestId('ms-agent-remove-reload'));
    // The refreshed agent has reached the page (the dialog reads the same list), not just been asked for.
    await waitFor(() =>
      expect(screen.getByTestId('ms-agent-detail-purpose').textContent).toBe('Changed meanwhile.'),
    );
    fireEvent.click(screen.getByTestId('ms-agent-remove-confirm'));
    await waitFor(() => expect(mockDelete).toHaveBeenCalledTimes(2));
    expect(mockDelete.mock.calls.map(([url]) => url)).toEqual([
      patchUrl(RESEARCH_BOT.etag),
      patchUrl(ETAG_2),
    ]);
    await waitFor(() => expect(screen.getByTestId('path').textContent).toBe('/mindstone/agents'));
  });

  it('edit mode from a card is read once: Back to the page opens the read view', async () => {
    gateway([DEFAULT_AGENT, RESEARCH_BOT]);
    renderWithQueryClient(
      <MemoryRouter
        initialEntries={[{ pathname: '/mindstone/agents/research_bot', state: { edit: true } }]}
      >
        <StateProbe />
        <Routes>
          <Route path="mindstone/agents/:agentId" element={<MindStoneAgentDetailView />} />
          <Route path="*" element={<Where />} />
        </Routes>
      </MemoryRouter>,
    );
    expect(await screen.findByTestId('ms-agent-form')).toHaveAttribute('data-mode', 'edit');
    // The state is cleared from the history entry, so a reload of this entry opens the read view.
    await waitFor(() => expect(screen.getByTestId('state').textContent).toBe('null'));
    fireEvent.click(screen.getByTestId('ms-agent-detail-back'));
    expect(screen.getByTestId('where').textContent).toBe('/mindstone/agents');
    fireEvent.click(screen.getByTestId('back'));
    expect(await screen.findByTestId('ms-agent-detail-purpose')).toBeInTheDocument();
    expect(screen.queryByTestId('ms-agent-form')).toBeNull();
  });
});

/** Shows "crashed" in place of a page that threw while rendering. */
class Crashes extends Component<{ children: ReactNode }, { crashed: boolean }> {
  state = { crashed: false };

  static getDerivedStateFromError() {
    return { crashed: true };
  }

  render() {
    return this.state.crashed ? <p data-testid="crashed" /> : this.props.children;
  }
}

/** A small seeded generator, so the random ids are the same on every run. */
function seeded(seed: number) {
  let state = seed;
  return () => {
    state = (state * 1103515245 + 12345) % 2147483648;
    return state;
  };
}

describe('MindStone > Agent detail path (console #203)', () => {
  it('turns every UTF-16 code unit into a segment that reads back as the same id', () => {
    const wrong: string[] = [];
    for (let code = 0; code <= 0xffff; code += 1) {
      const id = String.fromCharCode(code);
      const segment = agentPathSegment(id);
      const plainOrEncoded = /^[A-Za-z0-9_.~-]+$/.test(segment);
      const dotSegment = segment === '.' || segment === '..';
      if (agentIdFromPathSegment(segment) !== id || !plainOrEncoded || dotSegment) {
        wrong.push(code.toString(16));
      }
    }
    expect(wrong).toEqual([]);
  });

  it('turns random strings of code units into segments that read back as the same id', () => {
    const next = seeded(203);
    const wrong: string[] = [];
    for (let round = 0; round < 5000; round += 1) {
      const length = next() % 9;
      let id = '';
      for (let index = 0; index < length; index += 1) {
        // Half the time a character a plain id may hold, so mixed ids come up often.
        id += next() % 2 ? 'a.-_~%/ '.charAt(next() % 8) : String.fromCharCode(next() % 0x10000);
      }
      const segment = agentPathSegment(id);
      if (agentIdFromPathSegment(segment) !== id || /^\.{1,2}$/.test(segment) || segment === '') {
        wrong.push(JSON.stringify(id));
      }
    }
    expect(wrong).toEqual([]);
  });

  it('keeps an ordinary id readable and encodes the rest with a leading ~', () => {
    expect(agentPathSegment('research_bot')).toBe('research_bot');
    expect(agentPathSegment('Notes-Bot.v2')).toBe('Notes-Bot.v2');
    expect(agentPathSegment('.')).toBe('~002e');
    expect(agentPathSegment('..')).toBe('~002e002e');
    expect(agentPathSegment('')).toBe('~');
    expect(agentPathSegment('\ud800')).toBe('~d800');
    // Only the whole word new, in any case, is the New agent page's.
    expect(['news', 'renew', 'new-bot', 'new_', 'nEw'].map(agentPathSegment)).toEqual([
      'news',
      'renew',
      'new-bot',
      'new_',
      '~006e00450077',
    ]);
    expect(['new', 'New', 'NEW', 'nEw'].map(agentIdFromPathSegment)).toEqual([
      null,
      null,
      null,
      null,
    ]);
  });

  it('reads a segment no card writes as no agent', () => {
    expect(
      [
        '',
        '.',
        '..',
        'bad id',
        'a%2Fb',
        '%',
        '~abc',
        '~0061002F0062',
        '~006g',
        'a~b',
        '~0061',
        '~00720065007300650061007200630068005f0062006f0074',
      ].map(agentIdFromPathSegment),
    ).toEqual([null, null, null, null, null, null, null, null, null, null, null, null]);
  });

  it('shows the list when an agent id holds a lone surrogate', async () => {
    serve([DEFAULT_AGENT, withAgent({ id: '\ud800', name: 'Surrogate bot', addressable: false })]);
    renderWithQueryClient(
      <Crashes>
        <MemoryRouter initialEntries={['/mindstone/agents']}>
          <MindStoneAgentsView />
        </MemoryRouter>
      </Crashes>,
    );
    await waitFor(() => {
      expect(screen.queryByTestId('ms-agents-loading')).toBeNull();
    });
    expect(screen.queryByTestId('crashed')).toBeNull();
    expect(screen.queryByTestId('ms-agent-open-\ud800')?.textContent).toBe('Surrogate bot');
    expect(screen.queryByTestId('ms-agent-open-\ud800')?.getAttribute('href')).toBe(
      '/mindstone/agents/~d800',
    );
    expect(screen.getByTestId('ms-agent-chat-\ud800')).toBeDisabled();
    expect(screen.queryByTestId('ms-agent-readonly-\ud800')?.textContent).toBe('Read-only');
  });
});
