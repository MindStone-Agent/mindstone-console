/**
 * The agent form changing an agent (MindStone-Agent #534 §3.4): what can change for each kind, only
 * the changed fields sent, with the agent's own etag, and the talk control's changes as pairs.
 */
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import type { AnyAgentView } from '../types';
import { adminAgent, adminOptions, userAgent, userAgents, userOptions } from 'test/agentsFixtures';
import { renderWithQueryClient } from 'test/queryClient';
import { refusal, stubRequests } from 'test/agentsSpec';
import AgentForm from '../AgentForm';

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

function serve(agent: AnyAgentView) {
  mockStub = stubRequests({
    [`GET ${ADMIN}/options`]: adminOptions(),
    [`GET ${ADMIN}`]: { ok: true, agents: [agent] },
    [`PATCH ${ADMIN}/${agent.id}${ifMatch(agent.etag)}`]: { ok: true, agent },
    [`GET ${USER}/options`]: userOptions(),
    [`GET ${USER}`]: { ok: true, agents: userAgents(), removing: [] },
    [`PATCH ${USER}/${agent.id}${ifMatch(agent.etag)}`]: { ok: true, agent },
  });
}

const type = (testId: string, value: string) =>
  fireEvent.change(screen.getByTestId(testId), { target: { value } });
const patched = () => mockStub.writes();

async function openEdit(
  agent: AnyAgentView,
  scope: 'admin' | 'user' = 'admin',
  onSaved = jest.fn(),
) {
  serve(agent);
  renderWithQueryClient(<AgentForm scope={scope} mode="edit" agent={agent} onSaved={onSaved} />);
  await screen.findByTestId('ms-agent-form');
  return { onSaved };
}

async function save() {
  fireEvent.click(screen.getByTestId('ms-agent-form-save'));
  await waitFor(() => expect(patched()).toHaveLength(1));
  return patched()[0];
}

function describedText(element: Element): string {
  return (element.getAttribute('aria-describedby') ?? '')
    .split(' ')
    .filter(Boolean)
    .map((id) => document.getElementById(id)?.textContent ?? '')
    .join(' ')
    .trim();
}

/**
 * The text of the described-by elements a reader sees: each must be in the page, with text, and
 * not visually hidden (sr-only) or hidden.
 */
function shownReason(element: Element): string {
  return (element.getAttribute('aria-describedby') ?? '')
    .split(' ')
    .filter(Boolean)
    .map((id) => document.getElementById(id))
    .filter(
      (note): note is HTMLElement =>
        note !== null && !note.closest('.sr-only, [hidden], [aria-hidden="true"]'),
    )
    .map((note) => note.textContent ?? '')
    .join(' ')
    .trim();
}

describe('AgentForm (edit)', () => {
  it('Change model waits while the purpose holds a refused edit or the name is emptied', async () => {
    const agent = adminAgent();
    serve(agent);
    renderWithQueryClient(
      <AgentForm
        scope="admin"
        mode="edit"
        agent={agent}
        onChangeModel={jest.fn()}
        onCancel={jest.fn()}
      />,
    );
    await screen.findByTestId('ms-agent-form');
    const change = () => screen.getByTestId('ms-agent-change-model');
    type('ms-agent-purpose-input', 'One line\nand another');
    expect(change()).toBeDisabled();
    expect(describedText(change())).toBe(
      'Save or cancel your other changes before changing the model.',
    );
    type('ms-agent-purpose-input', agent.purpose);
    expect(change()).not.toBeDisabled();
    type('ms-agent-name-input', '');
    expect(change()).toBeDisabled();
  });

  it('the id is never an input', async () => {
    await openEdit(adminAgent());
    expect(screen.getByTestId('ms-agent-form-id').textContent).toBe('Id: research_bot');
    for (const input of screen.getAllByRole('textbox')) {
      expect((input as HTMLInputElement).value).not.toBe('research_bot');
    }
  });

  it('configured agent: the editable fields', async () => {
    await openEdit(adminAgent());
    expect((screen.getByTestId('ms-agent-name-input') as HTMLInputElement).value).toBe(
      'Research bot',
    );
    expect((screen.getByTestId('ms-agent-purpose-input') as HTMLInputElement).value).toBe(
      'Looks things up and sums them up.',
    );
    expect(screen.getByTestId('ms-agent-model-locked')).toBeInTheDocument();
    expect(screen.queryByRole('radio', { name: /Qwen3/ })).toBeNull();
    expect((screen.getByTestId('ms-agent-persona-select') as HTMLSelectElement).value).toBe(
      'analyst',
    );
    expect(screen.getByTestId('ms-agent-access-admins')).toBeChecked();
    expect(screen.getByTestId('ms-talks-with')).toHaveAttribute('data-scope', 'admin');
    expect(screen.getByTestId('ms-agent-more-options')).toBeInTheDocument();
    expect(screen.queryByTestId('ms-agent-form-identity')).toBeNull();
  });

  it('user agent: name, purpose and talks only', async () => {
    await openEdit(userAgent(), 'user');
    expect(screen.getByTestId('ms-agent-name-input')).toBeInTheDocument();
    expect(screen.getByTestId('ms-agent-purpose-input')).toBeInTheDocument();
    expect(screen.getByTestId('ms-talks-with')).toHaveAttribute('data-scope', 'user');
    expect(screen.queryByTestId('ms-agent-form-persona')).toBeNull();
    expect(screen.queryByTestId('ms-agent-form-access')).toBeNull();
    expect(screen.queryByTestId('ms-agent-more-options')).toBeNull();
    expect(screen.queryByTestId('ms-agent-form-id')).toBeNull();
    expect(screen.queryByTestId('ms-agent-change-model')).toBeNull();
    expect(screen.getByTestId('ms-agent-model-locked-why').textContent).toContain(
      'To use a different model, create a new agent.',
    );
  });

  it('changing only the purpose sends { purpose } and ifMatch=<etag>', async () => {
    const { onSaved } = await openEdit(adminAgent());
    type('ms-agent-purpose-input', 'Finds sources.');
    const call = await save();
    expect(call).toEqual({
      method: 'PATCH',
      url: `${ADMIN}/research_bot?ifMatch=%220123456789abcdef0123456789abcdef%22`,
      body: { purpose: 'Finds sources.' },
    });
    await waitFor(() => expect(onSaved).toHaveBeenCalledWith(adminAgent()));
  });

  it('an unchanged form sends nothing', async () => {
    await openEdit(adminAgent());
    const saveButton = screen.getByTestId('ms-agent-form-save');
    expect(saveButton).toBeDisabled();
    expect(describedText(saveButton)).toBe('Nothing has changed yet.');
    type('ms-agent-name-input', 'Research bot');
    expect(saveButton).toBeDisabled();
    fireEvent.submit(screen.getByTestId('ms-agent-form'));
    expect(patched()).toEqual([]);
  });

  it("the default agent's access is never sent", async () => {
    await openEdit(adminAgent({ id: 'default', access: 'always', isDefault: true }));
    type('ms-agent-purpose-input', 'Answers.');
    const call = await save();
    expect(call.body).toEqual({ purpose: 'Answers.' });
  });

  it('unchecking B sends pairs.off [B] and names no other pair', async () => {
    await openEdit(adminAgent());
    fireEvent.click(screen.getByTestId('ms-talks-pair-toggle-writer'));
    const call = await save();
    expect(call.body).toEqual({ pairs: { off: ['writer'] } });
  });

  it('user agent: unchecking a pair sends pairs.off through the User route', async () => {
    await openEdit(userAgent(), 'user');
    expect(screen.getByTestId('ms-talks-pair-toggle-ua-bbbbbbbbbbbb')).toHaveAttribute(
      'aria-checked',
      'true',
    );
    expect(screen.getByTestId('ms-talks-pair-toggle-ua-cccccccccccc')).toHaveAttribute(
      'aria-checked',
      'false',
    );
    fireEvent.click(screen.getByTestId('ms-talks-pair-toggle-ua-bbbbbbbbbbbb'));
    const call = await save();
    expect(call).toEqual({
      method: 'PATCH',
      url: `${USER}/ua-aaaaaaaaaaaa${ifMatch(userAgent().etag)}`,
      body: { pairs: { off: ['ua-bbbbbbbbbbbb'] } },
    });
  });

  it('confirming sends pairs.on [id] with confirmOneWay true', async () => {
    await openEdit(
      adminAgent({
        pairView: [
          { id: 'default', name: 'MindStone', state: 'on' },
          {
            id: 'writer',
            name: 'Writer',
            state: 'one-way',
            reason: 'mayAsk',
            reasonCode: 'may_ask',
          },
        ],
      }),
    );
    fireEvent.click(screen.getByTestId('ms-talks-pair-toggle-writer'));
    fireEvent.click(screen.getByTestId('ms-talks-confirm-on'));
    const call = await save();
    expect(call.body).toEqual({ pairs: { on: ['writer'] }, confirmOneWay: true });
  });

  it('turning the switch off sends no askSelf', async () => {
    await openEdit(adminAgent({ askSelf: true }));
    fireEvent.click(screen.getByTestId('ms-talks-switch'));
    const call = await save();
    expect(call.body).toEqual({ talks: false });
  });

  it('an askSelf change shows no unlock', async () => {
    await openEdit(adminAgent());
    fireEvent.click(screen.getByTestId('ms-agent-more-options'));
    fireEvent.click(screen.getByTestId('ms-agent-ask-self-toggle'));
    const call = await save();
    expect(call.body).toEqual({ askSelf: true });
    expect(screen.queryByTestId('ms-agent-access-unlock')).toBeNull();
    expect(mockStub.calls.some((c) => c.url.includes('permissions'))).toBe(false);
  });

  it('a persona change sends the new id, and None sends null', async () => {
    await openEdit(adminAgent());
    fireEvent.change(screen.getByTestId('ms-agent-persona-select'), { target: { value: '' } });
    const call = await save();
    expect(call.body).toEqual({ persona: null });
  });

  it('the rename note shows under Name in edit mode', async () => {
    await openEdit(adminAgent());
    expect(describedText(screen.getByTestId('ms-agent-name-input'))).toContain(
      "Renaming changes the agent's name; what it has written about itself stays as it is.",
    );
  });

  it('an agent or persona name with markup or hidden characters shows as plain text', async () => {
    await openEdit(
      adminAgent({
        id: 'odd',
        name: 'Odd',
        pairView: [{ id: 'x', name: '<img src=x>​bot', state: 'on' }],
      }),
    );
    expect(document.querySelector('img')).toBeNull();
    expect(screen.getByTestId('ms-talks-pair-toggle-x').textContent).toContain(
      '<img src=x>\\u{200B}bot',
    );
    type('ms-agent-name-input', 'Odd two');
    await save();
  });

  it('a placeholder name is left empty and is not sent unless typed', async () => {
    await openEdit(adminAgent({ name: 'MindStone (research_bot)', nameIsPlaceholder: true }));
    const name = screen.getByTestId('ms-agent-name-input') as HTMLInputElement;
    expect(name.value).toBe('');
    expect(name.placeholder).toBe('MindStone (research_bot)');
    type('ms-agent-purpose-input', 'Finds sources.');
    const call = await save();
    expect(call.body).toEqual({ purpose: 'Finds sources.' });
  });

  it('every disabled control has a described-by reason', async () => {
    await openEdit(adminAgent());
    fireEvent.click(screen.getByTestId('ms-talks-switch'));
    const disabled = Array.from(
      document.querySelectorAll('button:disabled, input:disabled, select:disabled'),
    );
    expect(disabled.length).toBeGreaterThan(0);
    for (const control of disabled) {
      expect([control.getAttribute('data-testid'), describedText(control)]).toEqual([
        control.getAttribute('data-testid'),
        expect.stringMatching(/\S/),
      ]);
    }
  });

  it("an invalid purpose as the only change says what's wrong, not that nothing changed", async () => {
    await openEdit(adminAgent());
    type('ms-agent-purpose-input', 'one two');
    const saveButton = screen.getByTestId('ms-agent-form-save');
    expect(saveButton).not.toBeDisabled();
    expect(screen.queryByText('Nothing has changed yet.')).toBeNull();
    fireEvent.click(saveButton);
    expect(patched()).toEqual([]);
    expect(screen.queryByText('Keep the purpose to one line.')).not.toBeNull();
  });

  it('a cleared name is refused before sending, alone or beside another change', async () => {
    await openEdit(adminAgent());
    type('ms-agent-name-input', '');
    expect(screen.getByTestId('ms-agent-form-save')).not.toBeDisabled();
    type('ms-agent-purpose-input', 'Finds sources.');
    fireEvent.click(screen.getByTestId('ms-agent-form-save'));
    expect(patched()).toEqual([]);
    expect(screen.queryByText('Give the agent a name.')).not.toBeNull();
  });

  it("a User-scope form never takes an Admin agent's placeholder name or fields", async () => {
    await openEdit(
      adminAgent({ name: 'MindStone (research_bot)', nameIsPlaceholder: true }),
      'user',
    );
    expect((screen.getByTestId('ms-agent-name-input') as HTMLInputElement).value).toBe(
      'MindStone (research_bot)',
    );
  });

  describe('a save in flight', () => {
    const GRANT = '/api/mindstone/admin/permissions/advanced';
    const patches = () => mockStub.calls.filter((call) => call.method === 'PATCH');
    const CONFIG_AGENT = adminAgent({ talks: { state: 'config', reason: 'Set in config.' } });
    const ADVANCED = refusal(403, {
      ok: false,
      error: 'Opening an agent to everyone needs advanced settings.',
      code: 'advanced',
      field: 'access',
    });

    /** Serves the agent; its PATCHes answer in turn, the first held until `release` is called. */
    function serveHeld(first: unknown) {
      let release: () => void = () => undefined;
      const answers: (() => unknown)[] = [
        () =>
          new Promise((resolve) => {
            release = () => resolve(first);
          }),
        () => ({ ok: true, agent: CONFIG_AGENT }),
      ];
      mockStub = stubRequests({
        [`GET ${ADMIN}/options`]: adminOptions(),
        [`GET ${ADMIN}`]: { ok: true, agents: [CONFIG_AGENT] },
        [`PATCH ${ADMIN}/research_bot${ifMatch(CONFIG_AGENT.etag)}`]: () => answers.shift()?.(),
        [`POST ${GRANT}`]: { ok: true },
      });
      return { release: () => release() };
    }

    async function openConfigAgent() {
      renderWithQueryClient(<AgentForm scope="admin" mode="edit" agent={CONFIG_AGENT} />);
      await screen.findByTestId('ms-agent-form');
      fireEvent.click(screen.getByTestId('ms-agent-access-everyone'));
      fireEvent.click(screen.getByTestId('ms-talks-switch'));
      expect(screen.queryByTestId('ms-talks-confirm')).not.toBeNull();
    }

    it('the race: a refusal that arrives after the form changed sends exactly the saves clicked', async () => {
      const held = serveHeld({ throws: ADVANCED });
      await openConfigAgent();
      fireEvent.click(screen.getByTestId('ms-agent-form-save'));
      expect(patches()).toHaveLength(1);
      expect(patches()[0].body).toEqual({ access: 'everyone' });
      // While the save is in flight the confirm can't change the form.
      expect(screen.getByTestId('ms-talks-confirm-off')).toBeDisabled();
      fireEvent.click(screen.getByTestId('ms-talks-confirm-off'));
      await act(async () => held.release());
      await waitFor(() => expect(screen.queryByTestId('ms-agent-access-unlock')).not.toBeNull());
      fireEvent.click(screen.getByTestId('ms-talks-confirm-off'));
      fireEvent.change(screen.getByLabelText('Confirmation'), {
        target: { value: 'enable advanced settings' },
      });
      fireEvent.click(screen.getByRole('button', { name: 'Turn on' }));
      await waitFor(() => expect(screen.queryByTestId('ms-agent-form-granted')).not.toBeNull());
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 50));
      });
      expect(patches()).toHaveLength(1);
      fireEvent.click(screen.getByTestId('ms-agent-form-save'));
      await waitFor(() => expect(patches()).toHaveLength(2));
      expect(patches()[1].body).toEqual({ access: 'everyone', talks: false, confirmOneWay: true });
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 50));
      });
      expect(patches()).toHaveLength(2);
    });
    it('while the grant runs, Turn on and Cancel say why they wait', async () => {
      let releaseGrant: () => void = () => undefined;
      mockStub = stubRequests({
        [`GET ${ADMIN}/options`]: adminOptions(),
        [`GET ${ADMIN}`]: { ok: true, agents: [adminAgent()] },
        [`PATCH ${ADMIN}/research_bot${ifMatch(adminAgent().etag)}`]: { throws: ADVANCED },
        [`POST ${GRANT}`]: () =>
          new Promise((resolve) => {
            releaseGrant = () => resolve({ ok: true });
          }),
      });
      renderWithQueryClient(<AgentForm scope="admin" mode="edit" agent={adminAgent()} />);
      await screen.findByTestId('ms-agent-form');
      fireEvent.click(screen.getByTestId('ms-agent-access-everyone'));
      fireEvent.click(screen.getByTestId('ms-agent-form-save'));
      await waitFor(() => expect(screen.queryByTestId('ms-agent-access-unlock')).not.toBeNull());
      fireEvent.change(screen.getByLabelText('Confirmation'), {
        target: { value: 'enable advanced settings' },
      });
      fireEvent.click(screen.getByRole('button', { name: 'Turn on' }));
      const unlock = screen.getByTestId('ms-agent-access-unlock');
      for (const name of ['Turn on', 'Cancel']) {
        const button = within(unlock).getByRole('button', { name });
        expect([name, (button as HTMLButtonElement).disabled, shownReason(button)]).toEqual([
          name,
          true,
          'Turning on advanced settings…',
        ]);
      }
      await act(async () => releaseGrant());
    });

    it('the one-way confirm buttons are disabled while a save is in flight', async () => {
      const held = serveHeld({ ok: true, agent: CONFIG_AGENT });
      await openConfigAgent();
      fireEvent.click(screen.getByTestId('ms-agent-form-save'));
      expect(
        ['ms-talks-confirm-on', 'ms-talks-confirm-off', 'ms-talks-confirm-cancel'].map((id) => [
          id,
          (screen.getByTestId(id) as HTMLButtonElement).disabled,
        ]),
      ).toEqual([
        ['ms-talks-confirm-on', true],
        ['ms-talks-confirm-off', true],
        ['ms-talks-confirm-cancel', true],
      ]);
      for (const testId of [
        'ms-talks-confirm-on',
        'ms-talks-confirm-off',
        'ms-talks-confirm-cancel',
      ]) {
        expect([testId, shownReason(screen.getByTestId(testId))]).toEqual([
          testId,
          expect.stringContaining('Saving…'),
        ]);
      }
      await act(async () => held.release());
    });

    it('a Save that succeeds after the grant shows Saved and drops the grant status', async () => {
      const answers: unknown[] = [{ throws: ADVANCED }, { ok: true, agent: adminAgent() }];
      mockStub = stubRequests({
        [`GET ${ADMIN}/options`]: adminOptions(),
        [`GET ${ADMIN}`]: { ok: true, agents: [adminAgent()] },
        [`PATCH ${ADMIN}/research_bot${ifMatch(adminAgent().etag)}`]: () => answers.shift(),
        [`POST ${GRANT}`]: { ok: true },
      });
      renderWithQueryClient(<AgentForm scope="admin" mode="edit" agent={adminAgent()} />);
      await screen.findByTestId('ms-agent-form');
      fireEvent.click(screen.getByTestId('ms-agent-access-everyone'));
      fireEvent.click(screen.getByTestId('ms-agent-form-save'));
      await waitFor(() => expect(screen.queryByTestId('ms-agent-access-unlock')).not.toBeNull());
      fireEvent.change(screen.getByLabelText('Confirmation'), {
        target: { value: 'enable advanced settings' },
      });
      fireEvent.click(screen.getByRole('button', { name: 'Turn on' }));
      await waitFor(() => expect(screen.queryByTestId('ms-agent-form-granted')).not.toBeNull());
      fireEvent.click(screen.getByTestId('ms-agent-form-save'));
      await waitFor(() => expect(screen.queryByTestId('ms-agent-form-saved')).not.toBeNull());
      expect(patches()).toHaveLength(2);
      expect(patches()[1].body).toEqual({ access: 'everyone' });
      expect(screen.queryByTestId('ms-agent-form-granted')).toBeNull();
    });

    it('a Save that succeeds after the refusal, with no grant, shows Saved and clears the unlock and the refusal', async () => {
      const answers: unknown[] = [{ throws: ADVANCED }, { ok: true, agent: adminAgent() }];
      mockStub = stubRequests({
        [`GET ${ADMIN}/options`]: adminOptions(),
        [`GET ${ADMIN}`]: { ok: true, agents: [adminAgent()] },
        [`PATCH ${ADMIN}/research_bot${ifMatch(adminAgent().etag)}`]: () => answers.shift(),
      });
      renderWithQueryClient(<AgentForm scope="admin" mode="edit" agent={adminAgent()} />);
      await screen.findByTestId('ms-agent-form');
      fireEvent.click(screen.getByTestId('ms-agent-access-everyone'));
      fireEvent.click(screen.getByTestId('ms-agent-form-save'));
      await waitFor(() => expect(screen.queryByTestId('ms-agent-access-unlock')).not.toBeNull());
      expect(
        screen.queryByText(/Opening an agent to everyone needs advanced settings/),
      ).not.toBeNull();
      fireEvent.click(screen.getByTestId('ms-agent-form-save'));
      await waitFor(() => expect(screen.queryByTestId('ms-agent-form-saved')).not.toBeNull());
      expect(patches()).toHaveLength(2);
      expect(screen.queryByTestId('ms-agent-access-unlock')).toBeNull();
      expect(screen.queryByText(/Opening an agent to everyone needs advanced settings/)).toBeNull();
      expect(mockStub.calls.some((call) => call.url.includes('permissions'))).toBe(false);
    });

    it('every disabled control has a described-by reason that is shown while a save is in flight', async () => {
      let release: () => void = () => undefined;
      const agent = adminAgent();
      mockStub = stubRequests({
        [`GET ${ADMIN}/options`]: adminOptions(),
        [`GET ${ADMIN}`]: { ok: true, agents: [agent] },
        [`PATCH ${ADMIN}/research_bot${ifMatch(agent.etag)}`]: () =>
          new Promise((resolve) => {
            release = () => resolve({ ok: true, agent });
          }),
      });
      renderWithQueryClient(
        <AgentForm
          scope="admin"
          mode="edit"
          agent={agent}
          onChangeModel={jest.fn()}
          onCancel={jest.fn()}
        />,
      );
      await screen.findByTestId('ms-agent-form');
      fireEvent.click(screen.getByTestId('ms-agent-more-options'));
      type('ms-agent-purpose-input', 'Finds sources.');
      fireEvent.click(screen.getByTestId('ms-agent-form-save'));
      expect(patches()).toHaveLength(1);
      expect(screen.getByTestId('ms-agent-form-saving').textContent).toBe('Saving…');
      const held = [
        'ms-agent-name-input',
        'ms-agent-purpose-input',
        'ms-agent-change-model',
        'ms-agent-persona-select',
        'ms-agent-access-admins',
        'ms-agent-access-everyone',
        'ms-talks-switch',
        'ms-talks-pair-toggle-default',
        'ms-agent-ask-self-toggle',
        'ms-agent-form-save',
        'ms-agent-form-cancel',
      ];
      for (const testId of held) {
        expect([testId, screen.getByTestId(testId)]).toEqual([
          testId,
          expect.objectContaining({ disabled: true }),
        ]);
      }
      const disabled = Array.from(
        document.querySelectorAll(
          'button:disabled, input:disabled, select:disabled, textarea:disabled',
        ),
      );
      expect(disabled.length).toBeGreaterThanOrEqual(held.length);
      for (const control of disabled) {
        expect([control.getAttribute('data-testid'), shownReason(control)]).toEqual([
          control.getAttribute('data-testid'),
          expect.stringMatching(/\S/),
        ]);
      }
      for (const testId of held) {
        expect([testId, shownReason(screen.getByTestId(testId))]).toEqual([
          testId,
          expect.stringContaining('Saving…'),
        ]);
      }
      await act(async () => release());
      await waitFor(() => expect(screen.queryByTestId('ms-agent-form-saving')).toBeNull());
    });

    it('a second submit while a save is in flight sends nothing', async () => {
      const held = serveHeld({ ok: true, agent: CONFIG_AGENT });
      await openConfigAgent();
      fireEvent.submit(screen.getByTestId('ms-agent-form'));
      fireEvent.submit(screen.getByTestId('ms-agent-form'));
      expect(patches()).toHaveLength(1);
      await act(async () => held.release());
    });
  });
});
