/**
 * Removing an agent (MindStone-Agent #534 §3.4): the dialog's words for each kind of agent, the
 * name typed before Remove, one DELETE with the agent's etag, each refusal's sentence, and a User
 * agent's unfinished removal. Stubs follow #683's API reference at 28a4ffbe (test/agentsFixtures).
 */
import { act, fireEvent, screen, waitFor } from '@testing-library/react';
import type { AnyAgentView } from '../types';
import {
  adminAgent,
  adminRemoved,
  adminRemovedLeft,
  refusalBody,
  RUNNING_TEXT,
  userAgent,
  userRemoved,
  userRemoveUnfinished,
} from 'test/agentsFixtures';
import { renderWithQueryClient } from 'test/queryClient';
import { refusal, stubRequests } from 'test/agentsSpec';
import RemoveAgentDialog from '../RemoveAgentDialog';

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
const USER = '/api/mindstone/agents';
const ifMatch = (etag: string) => `?ifMatch=${encodeURIComponent(etag)}`;
const AGENT = adminAgent();
const ADMIN_DELETE = `DELETE ${ADMIN}/research_bot${ifMatch(AGENT.etag)}`;
const OWN = userAgent();
const USER_DELETE = `DELETE ${USER}/${OWN.id}${ifMatch(OWN.etag)}`;

const CONFIGURED_TEXT =
  "Removing Research bot takes it out of the chat menu, the access list and every agent's delegation list. Its conversations stay in your chat history, and what it learned stays in this install's shared memory. Continuing an old conversation with it gets a note that it was removed.";
const USER_TEXT =
  "Removing Planner deletes its memory, its conversations' recall and its Documents permanently. Your chat history in the Console stays.";
const TYPE_REASON = "Type the agent's name exactly as shown to remove it.";

function serve(answers: Record<string, unknown>) {
  mockStub = stubRequests(answers);
}

function open(agent: AnyAgentView = AGENT, scope: 'admin' | 'user' = 'admin') {
  const onClose = jest.fn();
  const onRemoved = jest.fn();
  const onReload = jest.fn();
  const view = renderWithQueryClient(
    <RemoveAgentDialog
      scope={scope}
      agent={agent}
      onClose={onClose}
      onRemoved={onRemoved}
      onReload={onReload}
    />,
  );
  return { ...view, onClose, onRemoved, onReload };
}

const typeName = (value: string) =>
  fireEvent.change(screen.getByTestId('ms-agent-remove-name'), { target: { value } });
const deletes = () => mockStub.calls.filter((call) => call.method === 'DELETE');

function describedText(element: Element): string {
  return (element.getAttribute('aria-describedby') ?? '')
    .split(' ')
    .filter(Boolean)
    .map((id) => document.getElementById(id)?.textContent ?? '')
    .join(' ')
    .trim();
}

/** Every disabled control in the dialog names a reason that is on screen. */
function expectDisabledReasons() {
  const dialog = screen.getByTestId('ms-agent-remove-dialog');
  const disabled = Array.from(dialog.querySelectorAll('button:disabled, input:disabled'));
  expect(disabled.length).toBeGreaterThan(0);
  for (const control of disabled) {
    expect([control.getAttribute('data-testid'), describedText(control)]).toEqual([
      control.getAttribute('data-testid'),
      expect.stringMatching(/\S/),
    ]);
  }
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

beforeEach(() => serve({ [ADMIN_DELETE]: adminRemoved(), [USER_DELETE]: userRemoved() }));

describe('RemoveAgentDialog', () => {
  it('configured: the dialog says what stays, word for word', () => {
    open();
    expect(screen.getByRole('dialog')).toHaveAccessibleName('Remove Research bot?');
    expect(screen.getByTestId('ms-agent-remove-text').textContent).toBe(CONFIGURED_TEXT);
  });

  it('user: the dialog says removal is permanent, word for word', () => {
    open(OWN, 'user');
    expect(screen.getByTestId('ms-agent-remove-text').textContent).toBe(USER_TEXT);
  });

  it('Remove is disabled until the name is typed exactly (case and spaces), with the reason', () => {
    open();
    const remove = screen.getByTestId('ms-agent-remove-confirm');
    expect(screen.getByLabelText('Type Research bot to confirm.')).toBe(
      screen.getByTestId('ms-agent-remove-name'),
    );
    for (const wrong of ['', 'research bot', 'RESEARCH BOT', 'Research bot ', ' Research bot']) {
      typeName(wrong);
      expect([wrong, remove]).toEqual([wrong, expect.objectContaining({ disabled: true })]);
      expect(describedText(remove)).toBe(TYPE_REASON);
    }
    fireEvent.click(remove);
    expect(deletes()).toEqual([]);
    typeName('Research bot');
    expect(remove).not.toBeDisabled();
    expect(screen.queryByTestId('ms-agent-remove-blocked')).toBeNull();
  });

  it('Remove sends DELETE with ifMatch once (a double click included)', async () => {
    const answer = deferred<unknown>();
    serve({ [ADMIN_DELETE]: () => answer.promise });
    const { onRemoved } = open();
    typeName('Research bot');
    fireEvent.click(screen.getByTestId('ms-agent-remove-confirm'));
    // A second submit while the first is in flight (Enter in the field, a second click).
    fireEvent.submit(screen.getByTestId('ms-agent-remove-name').closest('form') as HTMLFormElement);
    fireEvent.click(screen.getByTestId('ms-agent-remove-confirm'));
    expect(deletes()).toEqual([{ method: 'DELETE', url: ADMIN_DELETE.slice('DELETE '.length) }]);
    expectDisabledReasons();
    expect(screen.getByTestId('ms-agent-remove-blocked').textContent).toBe('Removing…');
    await act(async () => answer.resolve(adminRemoved()));
    await waitFor(() => expect(onRemoved).toHaveBeenCalledTimes(1));
    expect(onRemoved).toHaveBeenCalledWith({ id: 'research_bot', name: 'Research bot' });
    expect(deletes()).toHaveLength(1);
  });

  it("hands the page the gateway's note as sent, and no note when none is sent", async () => {
    serve({ [ADMIN_DELETE]: adminRemovedLeft() });
    const first = open();
    typeName('Research bot');
    fireEvent.click(screen.getByTestId('ms-agent-remove-confirm'));
    await waitFor(() => expect(first.onRemoved).toHaveBeenCalledTimes(1));
    expect(first.onRemoved).toHaveBeenCalledWith({
      id: 'research_bot',
      name: 'Research bot',
      note: adminRemovedLeft().note,
    });
    first.unmount();
    serve({ [ADMIN_DELETE]: adminRemoved() });
    const second = open();
    typeName('Research bot');
    fireEvent.click(screen.getByTestId('ms-agent-remove-confirm'));
    await waitFor(() => expect(second.onRemoved).toHaveBeenCalledTimes(1));
    expect(second.onRemoved.mock.calls[0][0]).toEqual({ id: 'research_bot', name: 'Research bot' });
  });

  it("409 running shows the gateway's sentence as sent", async () => {
    serve({ [ADMIN_DELETE]: { throws: refusal(409, refusalBody('running', RUNNING_TEXT)) } });
    const { onRemoved } = open();
    typeName('Research bot');
    fireEvent.click(screen.getByTestId('ms-agent-remove-confirm'));
    expect((await screen.findByTestId('ms-agent-remove-error')).textContent).toBe(RUNNING_TEXT);
    expect(screen.queryByTestId('ms-agent-remove-reload')).toBeNull();
    expect(onRemoved).not.toHaveBeenCalled();
    // The dialog stays, so the Admin can try again when the reply finishes.
    expect(screen.getByTestId('ms-agent-remove-confirm')).not.toBeDisabled();
  });

  it.each([
    [
      '412 stale',
      refusal(
        412,
        refusalBody('stale', 'The agent changed since you read it. Reload and try again.'),
      ),
      'Someone changed this agent since you opened it. Reload to see the change.Reload',
    ],
    [
      '409 is_default',
      refusal(409, refusalBody('is_default', "The default agent can't be removed.")),
      "The default agent can't be removed.",
    ],
    [
      '404 not_found',
      refusal(404, refusalBody('not_found', 'There is no agent with that id here.')),
      'There is no agent with that id here.',
    ],
    [
      'a 502 from the proxy',
      refusal(502, { ok: false, error: "the MindStone gateway didn't answer" }),
      "The gateway couldn't remove this agent. Try again in a moment.",
    ],
    [
      'no answer at all',
      new Error('Network Error'),
      "The gateway couldn't remove this agent. Try again in a moment.",
    ],
  ])('%s shows its sentence', async (_label, thrown, text) => {
    serve({ [ADMIN_DELETE]: { throws: thrown } });
    open();
    typeName('Research bot');
    fireEvent.click(screen.getByTestId('ms-agent-remove-confirm'));
    expect((await screen.findByTestId('ms-agent-remove-error')).textContent).toBe(text);
  });

  it('a 412 offers Reload, which reads the agent again, and the next Remove sends its new etag', async () => {
    const fresh = adminAgent({ etag: '"99999999999999999999999999999999"' });
    serve({
      [ADMIN_DELETE]: { throws: refusal(412, refusalBody('stale', 'stale')) },
      [`DELETE ${ADMIN}/research_bot${ifMatch(fresh.etag)}`]: adminRemoved(),
    });
    const { onReload, onRemoved, rerender } = open();
    typeName('Research bot');
    fireEvent.click(screen.getByTestId('ms-agent-remove-confirm'));
    fireEvent.click(await screen.findByTestId('ms-agent-remove-reload'));
    expect(onReload).toHaveBeenCalledTimes(1);
    expect(screen.queryByTestId('ms-agent-remove-error')).toBeNull();
    rerender(
      <RemoveAgentDialog
        scope="admin"
        agent={fresh}
        onClose={jest.fn()}
        onRemoved={onRemoved}
        onReload={onReload}
      />,
    );
    fireEvent.click(screen.getByTestId('ms-agent-remove-confirm'));
    await waitFor(() => expect(onRemoved).toHaveBeenCalledTimes(1));
    expect(deletes().map((call) => call.url)).toEqual([
      `${ADMIN}/research_bot${ifMatch(AGENT.etag)}`,
      `${ADMIN}/research_bot${ifMatch(fresh.etag)}`,
    ]);
  });

  it("user 202 shows Finishing removal and the gateway's sentence; Retry sends DELETE again", async () => {
    let answers = 0;
    serve({
      [USER_DELETE]: () => {
        answers += 1;
        return answers === 1 ? userRemoveUnfinished() : userRemoved();
      },
    });
    const { onRemoved, onClose } = open(OWN, 'user');
    typeName('Planner');
    fireEvent.click(screen.getByTestId('ms-agent-remove-confirm'));
    await waitFor(() => expect(deletes()).toHaveLength(1));
    await waitFor(() =>
      expect(screen.queryByTestId('ms-agent-remove-finishing')?.textContent).toBe(
        'Finishing removal',
      ),
    );
    expect(screen.getByTestId('ms-agent-remove-finishing-text').textContent).toBe(
      userRemoveUnfinished().error,
    );
    expect(onRemoved).not.toHaveBeenCalled();
    expect(screen.queryByTestId('ms-agent-remove-confirm')).toBeNull();
    fireEvent.click(screen.getByTestId('ms-agent-remove-retry'));
    await waitFor(() => expect(onRemoved).toHaveBeenCalledTimes(1));
    expect(onRemoved).toHaveBeenCalledWith({ id: OWN.id, name: 'Planner' });
    expect(onClose).not.toHaveBeenCalled();
    expect(deletes()).toHaveLength(2);
  });

  it('Escape while the DELETE is in flight leaves the dialog open', async () => {
    const answer = deferred<unknown>();
    serve({ [ADMIN_DELETE]: () => answer.promise });
    const { onClose, onRemoved } = open();
    typeName('Research bot');
    fireEvent.click(screen.getByTestId('ms-agent-remove-confirm'));
    expect(deletes()).toHaveLength(1);
    fireEvent.keyDown(screen.getByTestId('ms-agent-remove-dialog'), { key: 'Escape' });
    expect(onClose).not.toHaveBeenCalled();
    expect(screen.getByTestId('ms-agent-remove-dialog')).toBeInTheDocument();
    await act(async () => answer.resolve(adminRemoved()));
    await waitFor(() => expect(onRemoved).toHaveBeenCalledTimes(1));
    expect(onClose).not.toHaveBeenCalled();
  });

  it('Cancel sends nothing', () => {
    const { onClose } = open();
    typeName('Research bot');
    fireEvent.click(screen.getByTestId('ms-agent-remove-cancel'));
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(mockStub.calls).toEqual([]);
  });

  it('a name with markup or hidden characters shows as plain text', () => {
    open(adminAgent({ name: '<b>Bold</b>​' }));
    const text = screen.getByTestId('ms-agent-remove-text');
    expect(text.textContent).toContain('Removing <b>Bold</b>\\u{200B} takes it out');
    expect(text.querySelector('b')).toBeNull();
    expect(screen.getByRole('dialog')).toHaveAccessibleName('Remove <b>Bold</b>\\u{200B}?');
    // What is shown is what is typed.
    typeName('<b>Bold</b>\\u{200B}');
    expect(screen.getByTestId('ms-agent-remove-confirm')).not.toBeDisabled();
  });

  it('every disabled control has a described-by reason that is shown', () => {
    open();
    expect(screen.getByTestId('ms-agent-remove-confirm')).toBeDisabled();
    expectDisabledReasons();
  });
});
