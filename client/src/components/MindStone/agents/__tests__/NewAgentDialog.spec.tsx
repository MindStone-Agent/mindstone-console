/**
 * The New agent dialog of the chat's agent picker (console #250): the agent form in the Admin scope,
 * create mode, in a dialog. Only a 201 hands the agent on; a refusal keeps the dialog open with its
 * sentence under the field; Cancel and Escape close it and send nothing. Stubs follow the agents API
 * fixtures (test/agentsFixtures): POST /admin/agents answers 201 `{ ok, agent }`.
 */
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { adminAgent, adminOptions } from 'test/agentsFixtures';
import { renderWithQueryClient } from 'test/queryClient';
import { refusal, stubRequests } from 'test/agentsSpec';
import NewAgentDialog from '../NewAgentDialog';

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
const DEFAULT = adminAgent({ id: 'default', name: 'MindStone', isDefault: true, pairView: [] });
const WRITER = adminAgent({ id: 'writer', name: 'Writer', pairView: [] });

function serve(over: Record<string, unknown> = {}) {
  mockStub = stubRequests({
    [`GET ${ADMIN}/options`]: adminOptions(),
    [`GET ${ADMIN}`]: { ok: true, agents: [DEFAULT] },
    [`POST ${ADMIN}`]: { ok: true, agent: WRITER },
    ...over,
  });
}

const onClose = jest.fn();
const onCreated = jest.fn();

function render() {
  return renderWithQueryClient(<NewAgentDialog onClose={onClose} onCreated={onCreated} />);
}

async function fillAndSave() {
  await screen.findByTestId('ms-agent-form');
  fireEvent.change(screen.getByTestId('ms-agent-name-input'), { target: { value: 'Writer' } });
  fireEvent.click(screen.getByTestId('ms-agent-form-save'));
}

beforeEach(() => {
  jest.clearAllMocks();
  serve();
});

describe('NewAgentDialog', () => {
  it('the dialog holds AgentForm in the Admin scope, create mode: it reads /api/mindstone/admin/agents/options', async () => {
    render();
    const dialog = screen.getByRole('dialog', { name: 'New agent' });
    await waitFor(() =>
      expect(mockStub.calls.map((call) => `${call.method} ${call.url}`)).toContain(
        `GET ${ADMIN}/options`,
      ),
    );
    expect(mockStub.calls.every((call) => call.url.startsWith(ADMIN))).toBe(true);
    const form = await within(dialog).findByTestId('ms-agent-form');
    expect(form).toHaveAttribute('data-scope', 'admin');
    expect(form).toHaveAttribute('data-mode', 'create');
    // The Admin's own fields: who can use it and how its identity starts.
    expect(within(dialog).getByTestId('ms-agent-form-identity')).toBeInTheDocument();
  });

  it('a 201 hands the agent to onCreated, once, after one POST', async () => {
    render();
    await fillAndSave();
    await waitFor(() => expect(onCreated).toHaveBeenCalledTimes(1));
    expect(onCreated).toHaveBeenCalledWith(expect.objectContaining({ id: 'writer' }));
    expect(mockStub.writes()).toEqual([expect.objectContaining({ method: 'POST', url: ADMIN })]);
    expect(onClose).not.toHaveBeenCalled();
  });

  it('a 409 name_taken shows under Name and the dialog stays open', async () => {
    const text = 'Another agent is already called Writer.';
    serve({
      [`POST ${ADMIN}`]: {
        throws: refusal(409, { ok: false, error: text, code: 'name_taken', field: 'name' }),
      },
    });
    render();
    await fillAndSave();
    const nameField = screen.getByTestId('ms-agent-name-input').parentElement as HTMLElement;
    await waitFor(() => expect(within(nameField).getByRole('alert')).toHaveTextContent(text));
    expect(screen.getByTestId('ms-new-agent-dialog')).toBeInTheDocument();
    expect(onClose).not.toHaveBeenCalled();
    expect(onCreated).not.toHaveBeenCalled();
  });

  it('Cancel and Escape send no request and close the dialog', async () => {
    const view = render();
    fireEvent.click(await screen.findByTestId('ms-agent-form-cancel'));
    expect(onClose).toHaveBeenCalledTimes(1);
    view.unmount();

    render();
    await screen.findByTestId('ms-agent-form');
    fireEvent.keyDown(screen.getByTestId('ms-new-agent-dialog'), { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(2);
    expect(mockStub.writes()).toEqual([]);
    expect(onCreated).not.toHaveBeenCalled();
  });

  it('a refused save ends the save: Escape closes the dialog again', async () => {
    const text = 'Another agent is already called Writer.';
    serve({
      [`POST ${ADMIN}`]: {
        throws: refusal(409, { ok: false, error: text, code: 'name_taken', field: 'name' }),
      },
    });
    render();
    await fillAndSave();
    await waitFor(() => expect(screen.queryByText(text)).not.toBeNull());
    fireEvent.keyDown(screen.getByTestId('ms-new-agent-dialog'), { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(onCreated).not.toHaveBeenCalled();
  });

  it("with canCreate false, the dialog shows the gateway's reason beside Save", async () => {
    const reason = 'There is no model to choose for a new agent.';
    serve({
      [`GET ${ADMIN}/options`]: adminOptions({
        models: [],
        canCreate: false,
        reason,
        code: 'no_models',
      }),
    });
    render();
    expect((await screen.findByTestId('ms-agent-form-save-blocked')).textContent).toBe(reason);
    expect(screen.getByTestId('ms-agent-form-save')).toBeDisabled();
  });

  it('options unreadable: the dialog shows the error and Retry', async () => {
    let reads = 0;
    serve({
      [`GET ${ADMIN}/options`]: () => {
        reads += 1;
        return reads === 1 ? { throws: refusal(502, { ok: false }) } : adminOptions();
      },
    });
    render();
    const error = await screen.findByTestId('ms-agent-form-options-error');
    expect(within(screen.getByTestId('ms-new-agent-dialog')).getByRole('alert')).toBe(error);
    fireEvent.click(screen.getByTestId('ms-agent-form-options-retry'));
    expect(await screen.findByTestId('ms-agent-form')).toBeInTheDocument();
  });
});
