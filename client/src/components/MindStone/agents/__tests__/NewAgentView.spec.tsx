/**
 * The New agent page (MindStone-Agent #534 §3.3, console #249): the agent form in the Admin scope
 * with Back to agents, the ready line once the gateway makes the agent, then Try it, which waits
 * until the chat's agent names and models have been read again. Stubs follow #683's API reference
 * at 28a4ffbe (test/agentsFixtures): POST /admin/agents answers 201 `{ ok, agent }` (:839).
 */
import { useQuery } from '@tanstack/react-query';
import { QueryKeys } from 'librechat-data-provider';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { act, fireEvent, screen, waitFor } from '@testing-library/react';
import { adminAgent, adminOptions } from 'test/agentsFixtures';
import { renderWithQueryClient } from 'test/queryClient';
import { stubRequests } from 'test/agentsSpec';
import { NAMES_KEY } from '../useAgentsApi';
import NewAgentView from '../NewAgentView';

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
  isDefault: true,
  access: 'always',
  pairView: [],
  removable: { ok: false, reason: 'default' },
});
const WRITER = adminAgent({
  id: 'writer',
  name: 'Writer',
  purpose: 'Writes things.',
  pairView: [{ id: 'default', name: 'MindStone', state: 'on' }],
});

function serve() {
  let created = false;
  mockStub = stubRequests({
    [`GET ${ADMIN}/options`]: adminOptions(),
    [`GET ${ADMIN}`]: () => ({ ok: true, agents: created ? [DEFAULT, WRITER] : [DEFAULT] }),
    [`POST ${ADMIN}`]: () => {
      created = true;
      return { ok: true, agent: WRITER };
    },
  });
}

function deferred() {
  let resolve!: (value: unknown) => void;
  const promise = new Promise((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

/**
 * The chat's reads a create must refresh: the agent names (useMindStoneModelNames) and the models
 * list. Each answers at once the first time; the read again after the create waits on the test.
 */
const names = { calls: 0, again: deferred() };
const models = { calls: 0, again: deferred() };
function ChatReads() {
  useQuery(NAMES_KEY, () => {
    names.calls += 1;
    return names.calls === 1 ? {} : names.again.promise;
  });
  useQuery([QueryKeys.models], () => {
    models.calls += 1;
    return models.calls === 1 ? {} : models.again.promise;
  });
  return null;
}

function render(withChatReads = false) {
  return renderWithQueryClient(
    <MemoryRouter initialEntries={['/mindstone/agents/new']}>
      {withChatReads && <ChatReads />}
      <Routes>
        <Route path="mindstone/agents/new" element={<NewAgentView />} />
        <Route path="mindstone/agents" element={<p data-testid="agents-list-page" />} />
      </Routes>
    </MemoryRouter>,
  );
}

async function create() {
  await screen.findByTestId('ms-agent-form');
  fireEvent.change(screen.getByTestId('ms-agent-name-input'), { target: { value: 'Writer' } });
  fireEvent.change(screen.getByTestId('ms-agent-purpose-input'), {
    target: { value: 'Writes things.' },
  });
  fireEvent.click(screen.getByTestId('ms-agent-form-save'));
}

beforeEach(() => {
  serve();
  names.calls = 0;
  names.again = deferred();
  models.calls = 0;
  models.again = deferred();
});

describe('NewAgentView', () => {
  it('the page holds the Admin create form and Back to agents', async () => {
    render();
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('New agent');
    const form = await screen.findByTestId('ms-agent-form');
    expect(form).toHaveAttribute('data-scope', 'admin');
    expect(form).toHaveAttribute('data-mode', 'create');
    expect(screen.getByTestId('ms-agent-form-identity')).toBeInTheDocument();
    expect(screen.queryByTestId('ms-agent-try-it')).toBeNull();
    const back = screen.getByTestId('ms-agent-new-back');
    expect(back.textContent).toBe('Back to agents');
    fireEvent.click(back);
    expect(await screen.findByTestId('agents-list-page')).toBeInTheDocument();
    expect(mockStub.writes()).toEqual([]);
  });

  it('after 201 the ready line shows once, then Try it', async () => {
    render();
    await create();
    const tryIt = await screen.findByTestId('ms-agent-try-it');
    expect(screen.getAllByText('Writer is ready.')).toHaveLength(1);
    expect(screen.getByTestId('ms-agent-form-created-id').textContent).toBe('writer');
    expect(
      screen.getByTestId('ms-agent-form-created').compareDocumentPosition(tryIt) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(screen.getByTestId('ms-agent-try-chat').textContent).toBe('Chat with Writer');
    expect(screen.getByTestId('ms-agent-try-delegation')).toBeInTheDocument();
    expect(mockStub.writes()).toHaveLength(1);
  });

  it("after 201, who it was paired with shows from the answer's own pairView", async () => {
    render();
    await create();
    await screen.findByTestId('ms-agent-try-it');
    expect(screen.queryByTestId('ms-agent-new-talks')?.textContent).toBe('Talks with: MindStone.');
  });

  it('after 201 with no pair turned on, it says so', async () => {
    mockStub = stubRequests({
      [`GET ${ADMIN}/options`]: adminOptions(),
      [`GET ${ADMIN}`]: { ok: true, agents: [DEFAULT] },
      [`POST ${ADMIN}`]: {
        ok: true,
        agent: { ...WRITER, pairView: [{ id: 'default', name: 'MindStone', state: 'off' }] },
      },
    });
    render();
    await create();
    await screen.findByTestId('ms-agent-try-it');
    expect(screen.queryByTestId('ms-agent-new-talks')?.textContent).toBe(
      'Talks with no other agents yet.',
    );
  });

  it('after 201 with its talks switch off, it says talks are off, not "yet"', async () => {
    mockStub = stubRequests({
      [`GET ${ADMIN}/options`]: adminOptions(),
      [`GET ${ADMIN}`]: { ok: true, agents: [DEFAULT] },
      [`POST ${ADMIN}`]: {
        ok: true,
        agent: { ...WRITER, talks: { state: 'off' }, pairView: [] },
      },
    });
    render();
    await create();
    await screen.findByTestId('ms-agent-try-it');
    expect(screen.queryByTestId('ms-agent-new-talks')?.textContent).toBe(
      'Talks to other agents: off',
    );
  });

  it('Try it shows only after the names and models invalidations resolved', async () => {
    render(true);
    await waitFor(() => expect([names.calls, models.calls]).toEqual([1, 1]));
    await create();
    await waitFor(() => expect([names.calls, models.calls]).toEqual([2, 2]));
    expect(screen.queryByTestId('ms-agent-try-it')).toBeNull();
    expect(screen.queryByText('Writer is ready.')).toBeNull();
    await act(async () => names.again.resolve({}));
    expect(screen.queryByTestId('ms-agent-try-it')).toBeNull();
    await act(async () => models.again.resolve({}));
    expect(await screen.findByTestId('ms-agent-try-it')).toBeInTheDocument();
  });
});
