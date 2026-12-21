/**
 * Try it, after a new agent is made (MindStone-Agent #534 §3.3, "Created"; Q3, Q5, Q7): Chat with
 * <Name> on the agent's own model, and Try delegation in the default agent's chat with the prompt in
 * the box and never sent, each giving way to its reason when it can't run. Stubs follow #683's API
 * reference at 28a4ffbe (test/agentsFixtures).
 */
import { fireEvent, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import type { AgentOptions, AgentView, AnyAgentView } from '../types';
import { adminAgent, adminOptions, userAgent } from 'test/agentsFixtures';
import { renderWithQueryClient } from 'test/queryClient';
import { stubRequests } from 'test/agentsSpec';
import TryIt from '../TryIt';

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
jest.mock('~/hooks', () => ({
  useLocalize: () => jest.requireActual('test/agentsSpec').localizeEnglish,
}));

const ADMIN = '/api/mindstone/admin/agents';
const DEFAULT = adminAgent({
  id: 'default',
  name: 'MindStone',
  access: 'always',
  isDefault: true,
  answersConnectors: true,
  pairView: [{ id: 'writer', name: 'Writer', state: 'on' }],
  removable: { ok: false, reason: 'default' },
});
/** The new agent: its id is not its name, and it talks with the default agent. */
const WRITER = adminAgent({
  id: 'writer',
  name: 'Writer',
  model: { ...adminAgent().model, id: 'openai/gpt-5-mini', provider: 'openai' },
  pairView: [{ id: 'default', name: 'MindStone', state: 'on' }],
});
const PROMPT =
  'Ask Writer to list three facts about tea, and at the same time ask Writer to list three facts about coffee, then combine them.';

function serve(agents: AgentView[], options: AgentOptions = adminOptions()) {
  mockStub = stubRequests({
    [`GET ${ADMIN}`]: { ok: true, agents },
    [`GET ${ADMIN}/options`]: options,
  });
}

function Where() {
  const location = useLocation();
  return <p data-testid="where">{`${location.pathname}${location.search}`}</p>;
}

function render(agent: AnyAgentView = WRITER, scope: 'admin' | 'user' = 'admin') {
  return renderWithQueryClient(
    <MemoryRouter initialEntries={['/mindstone/agents/new']}>
      <Routes>
        <Route path="mindstone/agents/new" element={<TryIt scope={scope} agent={agent} />} />
        <Route path="*" element={<Where />} />
      </Routes>
    </MemoryRouter>,
  );
}

/** The address a click opened, as its parameters in order. */
function opened(): [string, [string, string][]] {
  const where = screen.getByTestId('where').textContent ?? '';
  const url = new URL(where, 'http://console.test');
  return [url.pathname, [...url.searchParams.entries()]];
}

beforeEach(() => serve([DEFAULT, WRITER]));

describe('TryIt', () => {
  it('Chat with <Name> opens /c/new with endpoint MindStone and model mindstone/<id>', async () => {
    render();
    const chat = await screen.findByTestId('ms-agent-try-chat');
    expect(chat.textContent).toBe('Chat with Writer');
    fireEvent.click(chat);
    expect(opened()).toEqual([
      '/c/new',
      [
        ['endpoint', 'MindStone'],
        ['model', 'mindstone/writer'],
      ],
    ]);
  });

  it("Try delegation opens the default agent's chat with the prompt and no submit=true", async () => {
    render();
    const button = await screen.findByTestId('ms-agent-try-delegation');
    expect(button).toHaveAccessibleDescription(
      "Opens the default agent's chat with a prompt that asks Writer for help. Nothing is sent until you send it.",
    );
    fireEvent.click(button);
    expect(opened()).toEqual([
      '/c/new',
      [
        ['endpoint', 'MindStone'],
        ['model', 'mindstone/default'],
        ['prompt', PROMPT],
      ],
    ]);
    expect(mockStub.writes()).toEqual([]);
  });

  it('Chat with and Try delegation put only endpoint, model=mindstone/<id> and prompt in the URL', async () => {
    const first = render();
    fireEvent.click(await screen.findByTestId('ms-agent-try-chat'));
    const [, chatParams] = opened();
    expect(chatParams.map(([key]) => key)).toEqual(['endpoint', 'model']);
    expect(chatParams.filter(([key]) => key === 'model')).toEqual([['model', 'mindstone/writer']]);
    first.unmount();
    render();
    fireEvent.click(await screen.findByTestId('ms-agent-try-delegation'));
    const [, delegationParams] = opened();
    expect(delegationParams.map(([key]) => key)).toEqual(['endpoint', 'model', 'prompt']);
    expect(delegationParams.filter(([key]) => key === 'model')).toEqual([
      ['model', 'mindstone/default'],
    ]);
  });

  it('opens the agent marked default when there is no agent named default', async () => {
    const lead = adminAgent({ id: 'lead', name: 'Lead', isDefault: true, pairView: [] });
    serve([lead, { ...WRITER, pairView: [{ id: 'lead', name: 'Lead', state: 'on' }] }]);
    render({ ...WRITER, pairView: [{ id: 'lead', name: 'Lead', state: 'on' }] });
    fireEvent.click(await screen.findByTestId('ms-agent-try-delegation'));
    expect(opened()[1]).toEqual([
      ['endpoint', 'MindStone'],
      ['model', 'mindstone/lead'],
      ['prompt', PROMPT],
    ]);
  });

  it('opens default when both default and another agent marked default are listed', async () => {
    const lead = adminAgent({ id: 'lead', name: 'Lead', isDefault: true, pairView: [] });
    serve([lead, DEFAULT, WRITER]);
    render();
    fireEvent.click(await screen.findByTestId('ms-agent-try-delegation'));
    expect(opened()[1][1]).toEqual(['model', 'mindstone/default']);
  });

  it('hidden with its reason when delegation is unavailable', async () => {
    serve(
      [DEFAULT, WRITER],
      adminOptions({
        delegationAvailable: { ok: false, reason: 'Works only on the pi-session route.' },
      }),
    );
    render();
    await waitFor(() =>
      expect(screen.queryByTestId('ms-agent-try-delegation-blocked')?.textContent).toBe(
        'Works only on the pi-session route.',
      ),
    );
    expect(screen.queryByTestId('ms-agent-try-delegation')).toBeNull();
    expect(screen.getByTestId('ms-agent-try-chat')).toBeInTheDocument();
  });

  it("hidden with its reason when the pair with the default agent isn't on", async () => {
    for (const state of ['off', 'one-way'] as const) {
      const writer = { ...WRITER, pairView: [{ id: 'default', name: 'MindStone', state }] };
      serve([DEFAULT, writer]);
      const view = render(writer);
      await waitFor(() =>
        expect(screen.queryByTestId('ms-agent-try-delegation-blocked')?.textContent).toBe(
          "Writer and MindStone don't talk to each other yet, so delegation can't be tried from MindStone's chat.",
        ),
      );
      expect(screen.queryByTestId('ms-agent-try-delegation')).toBeNull();
      view.unmount();
    }
  });

  it('hidden with its reason when the install has no default agent', async () => {
    serve([WRITER]);
    render();
    expect((await screen.findByTestId('ms-agent-try-delegation-blocked')).textContent).toBe(
      'This install has no default agent to try delegation from.',
    );
  });

  it("hidden with its own reason when the default agent's id is one Chat can't open", async () => {
    const lead = adminAgent({ id: 'lead bot', name: 'Lead', isDefault: true, pairView: [] });
    const writer = {
      ...WRITER,
      pairView: [{ id: 'lead bot', name: 'Lead', state: 'on' as const }],
    };
    serve([lead, writer]);
    render(writer);
    expect((await screen.findByTestId('ms-agent-try-delegation-blocked')).textContent).toBe(
      "Try delegation needs a default agent the Console can open, and this install's default agent has an id the Console can't use.",
    );
    expect(screen.queryByTestId('ms-agent-try-delegation')).toBeNull();
  });

  it('user scope: hidden', async () => {
    mockStub = stubRequests({});
    render(userAgent({ id: 'ua-aaaaaaaaaaaa', name: 'Planner' }), 'user');
    expect(screen.getByTestId('ms-agent-try-chat').textContent).toBe('Chat with Planner');
    expect(screen.queryByTestId('ms-agent-try-delegation')).toBeNull();
    expect(screen.queryByTestId('ms-agent-try-delegation-blocked')).toBeNull();
    expect(mockStub.calls).toEqual([]);
  });

  it('a name with markup or hidden characters shows as plain text', async () => {
    const odd = { ...WRITER, name: '<b>Writer</b>​' };
    serve([DEFAULT, odd]);
    render(odd);
    const chat = await screen.findByTestId('ms-agent-try-chat');
    expect(chat.textContent).toBe('Chat with <b>Writer</b>\\u{200B}');
    expect(chat.querySelector('b')).toBeNull();
    fireEvent.click(await screen.findByTestId('ms-agent-try-chat'));
    expect(opened()[1]).toEqual([
      ['endpoint', 'MindStone'],
      ['model', 'mindstone/writer'],
    ]);
  });

  it('every disabled control has a described-by reason that is shown: Try it disables nothing', async () => {
    render();
    await screen.findByTestId('ms-agent-try-delegation');
    // What can't run gives way to its reason instead of a disabled button.
    expect(
      screen.getByTestId('ms-agent-try-it').querySelectorAll('button:disabled, input:disabled'),
    ).toHaveLength(0);
  });
});
