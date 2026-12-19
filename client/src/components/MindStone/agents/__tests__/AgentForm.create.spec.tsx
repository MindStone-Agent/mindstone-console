/**
 * The agent form making a new agent (MindStone-Agent #534 §3.3): what it shows for each scope, what
 * it checks before sending, and the exact body it sends to the agents write route.
 */
import { act, fireEvent, screen, waitFor } from '@testing-library/react';
import { adminAgent, adminOptions, userAgent, userOptions } from 'test/agentsFixtures';
import { renderWithQueryClient } from 'test/queryClient';
import { refusal, stubRequests } from 'test/agentsSpec';
import AgentForm, { sentenceTail } from '../AgentForm';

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
const CREATED = adminAgent({ id: 'writer', name: 'Writer', purpose: 'Writes things.' });

function serve(options = adminOptions(), userOpts = userOptions()) {
  mockStub = stubRequests({
    [`GET ${ADMIN}/options`]: options,
    [`POST ${ADMIN}`]: { ok: true, agent: CREATED },
    [`GET ${ADMIN}`]: { ok: true, agents: [CREATED] },
    [`GET ${USER}/options`]: userOpts,
    [`POST ${USER}`]: { ok: true, agent: userAgent({ name: 'Writer' }) },
    [`GET ${USER}`]: { ok: true, agents: [userAgent()] },
  });
}

beforeEach(() => serve());

const type = (testId: string, value: string) =>
  fireEvent.change(screen.getByTestId(testId), { target: { value } });

async function openForm(scope: 'admin' | 'user' = 'admin', onCreated = jest.fn()) {
  const view = renderWithQueryClient(
    <section data-testid="host">
      <AgentForm scope={scope} mode="create" onCreated={onCreated} />
    </section>,
  );
  await screen.findByTestId('ms-agent-form');
  return { ...view, onCreated };
}

const posted = () => mockStub.writes().filter((call) => call.method === 'POST');

describe('AgentForm (create)', () => {
  it('while a create is in flight, every control it holds back says Saving…', async () => {
    let release: () => void = () => undefined;
    mockStub = stubRequests({
      [`GET ${ADMIN}/options`]: adminOptions(),
      [`GET ${ADMIN}`]: { ok: true, agents: [CREATED] },
      [`POST ${ADMIN}`]: () =>
        new Promise((resolve) => {
          release = () => resolve({ ok: true, agent: CREATED });
        }),
    });
    await openForm();
    type('ms-agent-name-input', 'Writer');
    fireEvent.click(screen.getByTestId('ms-agent-form-save'));
    expect(screen.getByTestId('ms-agent-form-saving').textContent).toBe('Saving…');
    const said = (element: Element) =>
      (element.getAttribute('aria-describedby') ?? '')
        .split(' ')
        .filter(Boolean)
        .map((id) => document.getElementById(id)?.textContent ?? '')
        .join(' ');
    const held = [
      ...screen.getByTestId('ms-agent-form-model').querySelectorAll('input[type="radio"]'),
      screen.getByTestId('ms-agent-identity-starter'),
      screen.getByTestId('ms-agent-identity-text'),
      screen.getByTestId('ms-agent-identity-formation'),
    ];
    for (const control of held) {
      expect([
        control.outerHTML.slice(0, 60),
        (control as HTMLInputElement).disabled,
        said(control),
      ]).toEqual([control.outerHTML.slice(0, 60), true, expect.stringContaining('Saving…')]);
    }
    await act(async () => release());
  });

  it('AgentForm renders inside any container and hands the created agent to onCreated', async () => {
    const { onCreated } = await openForm();
    expect(screen.getByTestId('host').querySelector('form')).not.toBeNull();
    expect(screen.queryByRole('heading', { level: 1 })).toBeNull();
    type('ms-agent-name-input', 'Writer');
    fireEvent.click(screen.getByTestId('ms-agent-form-save'));
    await waitFor(() => expect(onCreated).toHaveBeenCalledWith(CREATED));
  });

  it('before saving, the id rule (options.idRule) shows under Name; after 201 the id is shown read-only and has no input', async () => {
    await openForm();
    expect(screen.getByTestId('ms-agent-id-rule').textContent).toBe(
      'Its id is made from the name: lower-case letters, digits and hyphens.',
    );
    type('ms-agent-name-input', 'Writer');
    fireEvent.click(screen.getByTestId('ms-agent-form-save'));
    expect((await screen.findByTestId('ms-agent-form-created-id')).textContent).toBe('writer');
    expect(screen.getByTestId('ms-agent-form-created').textContent).toContain('Writer is ready.');
    expect(screen.queryByRole('textbox')).toBeNull();
  });

  it('purpose shows its counter and the hint, and a line break or 161st character is refused before sending', async () => {
    await openForm();
    expect(screen.getByText('What is this agent for?')).toBeInTheDocument();
    expect(
      screen.getByText('Other agents see this when deciding whether to ask it for help.'),
    ).toBeInTheDocument();
    type('ms-agent-name-input', 'Writer');
    type('ms-agent-purpose-input', 'Writes.');
    expect(screen.getByTestId('ms-agent-purpose-count').textContent).toBe('7 of 160');
    type('ms-agent-purpose-input', 'a'.repeat(160));
    expect(screen.getByTestId('ms-agent-purpose-count').textContent).toBe('160 of 160');
    type('ms-agent-purpose-input', 'a'.repeat(161));
    fireEvent.click(screen.getByTestId('ms-agent-form-save'));
    expect(posted()).toEqual([]);
    expect(screen.queryByText('Keep the purpose to 160 characters of plain text.')).not.toBeNull();
    // A text box drops a typed newline; a pasted line separator stays, and is refused.
    type('ms-agent-purpose-input', 'one\u2028two');
    fireEvent.click(screen.getByTestId('ms-agent-form-save'));
    expect(posted()).toEqual([]);
    expect(screen.queryByText('Keep the purpose to one line.')).not.toBeNull();
  });

  it("with canCreate false, Save is disabled and the options' reason is shown and linked with aria-describedby", async () => {
    const reason = 'There is no model to choose for a new agent.';
    serve(adminOptions({ models: [], canCreate: false, reason, code: 'no_models' }));
    await openForm();
    const save = screen.getByTestId('ms-agent-form-save');
    expect(save).toBeDisabled();
    const blocked = screen.queryByTestId('ms-agent-form-save-blocked');
    expect(blocked?.textContent).toBe(reason);
    expect(save.getAttribute('aria-describedby')).toBe(blocked?.id);
  });

  it('More options is collapsed; askSelf is off and sent only when changed', async () => {
    await openForm();
    const more = screen.getByTestId('ms-agent-more-options');
    expect(more).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByTestId('ms-agent-ask-self-toggle')).toBeNull();
    type('ms-agent-name-input', 'Writer');
    fireEvent.click(screen.getByTestId('ms-agent-form-save'));
    await waitFor(() => expect(posted()).toHaveLength(1));
    expect(posted()[0].body).not.toHaveProperty('askSelf');
  });

  it('More options turns askSelf on, and it is sent', async () => {
    await openForm();
    fireEvent.click(screen.getByTestId('ms-agent-more-options'));
    expect(screen.getByTestId('ms-agent-more-options')).toHaveAttribute('aria-expanded', 'true');
    const toggle = screen.getByTestId('ms-agent-ask-self-toggle');
    expect(toggle).not.toBeChecked();
    fireEvent.click(toggle);
    type('ms-agent-name-input', 'Writer');
    fireEvent.click(screen.getByTestId('ms-agent-form-save'));
    await waitFor(() => expect(posted()).toHaveLength(1));
    expect(posted()[0].body).toHaveProperty('askSelf', true);
  });

  it('starter is the default, prefilled from name and purpose, sent as { mode: starter, text }', async () => {
    await openForm();
    expect(screen.getByTestId('ms-agent-identity-starter')).toBeChecked();
    type('ms-agent-name-input', 'Writer');
    type('ms-agent-purpose-input', 'Writes things.');
    expect((screen.getByTestId('ms-agent-identity-text') as HTMLTextAreaElement).value).toBe(
      'You are Writer. Writes things.',
    );
    fireEvent.click(screen.getByTestId('ms-agent-form-save'));
    await waitFor(() => expect(posted()).toHaveLength(1));
    expect(posted()[0].body).toHaveProperty('identity', {
      mode: 'starter',
      text: 'You are Writer. Writes things.',
    });
  });

  it('an edited starter identity is sent as written, and no title line is added', async () => {
    await openForm();
    type('ms-agent-name-input', 'Writer');
    type('ms-agent-identity-text', 'I write short, plain notes.');
    type('ms-agent-purpose-input', 'Writes things.');
    expect((screen.getByTestId('ms-agent-identity-text') as HTMLTextAreaElement).value).toBe(
      'I write short, plain notes.',
    );
    fireEvent.click(screen.getByTestId('ms-agent-form-save'));
    await waitFor(() => expect(posted()).toHaveLength(1));
    expect(posted()[0].body).toHaveProperty('identity', {
      mode: 'starter',
      text: 'I write short, plain notes.',
    });
  });

  it('formation sends { mode: formation } and no text', async () => {
    await openForm();
    type('ms-agent-name-input', 'Writer');
    fireEvent.click(screen.getByTestId('ms-agent-identity-formation'));
    expect(screen.queryByTestId('ms-agent-identity-text')).toBeNull();
    fireEvent.click(screen.getByTestId('ms-agent-form-save'));
    await waitFor(() => expect(posted()).toHaveLength(1));
    expect(posted()[0].body).toHaveProperty('identity', { mode: 'formation' });
  });

  it('text over 4,000 characters is refused before sending', async () => {
    await openForm();
    type('ms-agent-name-input', 'Writer');
    type('ms-agent-identity-text', 'x'.repeat(4001));
    fireEvent.click(screen.getByTestId('ms-agent-form-save'));
    expect(posted()).toEqual([]);
    expect(screen.queryByText('Keep the identity to 4000 characters.')).not.toBeNull();
    type('ms-agent-identity-text', 'x'.repeat(4000));
    fireEvent.click(screen.getByTestId('ms-agent-form-save'));
    await waitFor(() => expect(posted()).toHaveLength(1));
  });

  it('a name is needed before sending', async () => {
    await openForm();
    fireEvent.click(screen.getByTestId('ms-agent-form-save'));
    expect(await screen.findByText('Give the agent a name.')).toBeInTheDocument();
    expect(posted()).toEqual([]);
  });

  it('user scope shows name, purpose and model only, and its body has no access, persona, identity or talks', async () => {
    await openForm('user');
    expect(screen.getByTestId('ms-agent-form')).toHaveAttribute('data-scope', 'user');
    expect(screen.queryByTestId('ms-agent-form-access')).toBeNull();
    expect(screen.queryByTestId('ms-agent-form-persona')).toBeNull();
    expect(screen.queryByTestId('ms-agent-form-identity')).toBeNull();
    expect(screen.queryByTestId('ms-talks-with')).toBeNull();
    expect(screen.queryByTestId('ms-agent-more-options')).toBeNull();
    expect(screen.queryByTestId('ms-agent-id-rule')).toBeNull();
    expect(screen.getByTestId('ms-agent-model-note').textContent).toBe(
      'This choice is permanent for this agent.',
    );
    type('ms-agent-name-input', 'Writer');
    type('ms-agent-purpose-input', 'Writes things.');
    fireEvent.click(screen.getByTestId('ms-agent-form-save'));
    await waitFor(() => expect(posted()).toHaveLength(1));
    expect(posted()[0]).toEqual({
      method: 'POST',
      url: USER,
      body: { name: 'Writer', purpose: 'Writes things.', model: 'ollama/qwen3:14b' },
    });
  });

  it('Who can use it starts at Admins only for a new agent', async () => {
    await openForm();
    expect(screen.getByTestId('ms-agent-access-admins')).toBeChecked();
    expect(screen.getByTestId('ms-agent-access-everyone')).not.toBeChecked();
  });

  it('options with an empty persona list render no persona step', async () => {
    serve(adminOptions({ personas: [] }));
    await openForm();
    expect(screen.queryByTestId('ms-agent-form-persona')).toBeNull();
  });

  it('options without personas render no persona step', async () => {
    const options = adminOptions();
    delete options.personas;
    serve(options);
    await openForm();
    expect(screen.queryByTestId('ms-agent-form-persona')).toBeNull();
  });

  it('the create body carries every field of POST /admin/agents (§3.1)', async () => {
    await openForm();
    type('ms-agent-name-input', '  Writer  ');
    type('ms-agent-purpose-input', 'Writes things.');
    fireEvent.click(screen.getByRole('radio', { name: /Qwen3 14B/ }));
    fireEvent.change(screen.getByTestId('ms-agent-persona-select'), {
      target: { value: 'analyst' },
    });
    fireEvent.click(screen.getByTestId('ms-talks-pair-toggle-research_bot'));
    fireEvent.click(screen.getByTestId('ms-agent-more-options'));
    fireEvent.click(screen.getByTestId('ms-agent-ask-self-toggle'));
    fireEvent.click(screen.getByTestId('ms-agent-form-save'));
    await waitFor(() => expect(posted()).toHaveLength(1));
    expect(posted()[0]).toEqual({
      method: 'POST',
      url: ADMIN,
      body: {
        name: 'Writer',
        purpose: 'Writes things.',
        model: 'ollama/qwen3:14b',
        persona: 'analyst',
        access: 'admins',
        talks: true,
        pairs: { off: ['research_bot'] },
        askSelf: true,
        identity: { mode: 'starter', text: 'You are Writer. Writes things.' },
      },
    });
  });

  it('a new agent with the switch off sends talks false and no pairs', async () => {
    await openForm();
    type('ms-agent-name-input', 'Writer');
    fireEvent.click(screen.getByTestId('ms-talks-switch'));
    fireEvent.click(screen.getByTestId('ms-agent-form-save'));
    await waitFor(() => expect(posted()).toHaveLength(1));
    expect(posted()[0].body).toMatchObject({ talks: false, persona: null });
    expect(posted()[0].body).not.toHaveProperty('pairs');
  });

  it('the id rule reads on after "Its id is" with only a common first word lowered', () => {
    expect(sentenceTail('Made from the name.')).toBe('made from the name.');
    expect(sentenceTail('A slug of the name.')).toBe('a slug of the name.');
    expect(sentenceTail('MindStone makes it from the name.')).toBe(
      'MindStone makes it from the name.',
    );
    expect(sentenceTail('ID made from the name.')).toBe('ID made from the name.');
  });

  it("a new agent reads the agents list: a pair with an agent whose switch is off starts off and isn't sent", async () => {
    mockStub = stubRequests({
      [`GET ${ADMIN}/options`]: adminOptions(),
      [`POST ${ADMIN}`]: { ok: true, agent: CREATED },
      [`GET ${ADMIN}`]: {
        ok: true,
        agents: [adminAgent({ id: 'research_bot', name: 'Research bot', talks: { state: 'off' } })],
      },
    });
    await openForm();
    const row = screen.getByTestId('ms-talks-pair-toggle-research_bot');
    expect(row).toHaveAttribute('aria-checked', 'false');
    expect(row).toBeDisabled();
    expect(screen.getByTestId('ms-talks-pair-toggle-default')).toHaveAttribute(
      'aria-checked',
      'true',
    );
    type('ms-agent-name-input', 'Writer');
    fireEvent.click(screen.getByTestId('ms-agent-form-save'));
    await waitFor(() => expect(posted()).toHaveLength(1));
    expect(posted()[0].body).toMatchObject({ talks: true });
    expect(posted()[0].body).not.toHaveProperty('pairs');
  });

  it("a pair with an agent whose switch is set in the config is locked, says the form doesn't set it, and isn't sent", async () => {
    mockStub = stubRequests({
      [`GET ${ADMIN}/options`]: adminOptions(),
      [`POST ${ADMIN}`]: { ok: true, agent: CREATED },
      [`GET ${ADMIN}`]: {
        ok: true,
        agents: [
          adminAgent({ id: 'research_bot', name: 'Research bot', talks: { state: 'config' } }),
        ],
      },
    });
    await openForm();
    const row = screen.getByTestId('ms-talks-pair-toggle-research_bot');
    expect(row).toHaveAttribute('aria-checked', 'false');
    expect(row).toBeDisabled();
    const reason = (row.getAttribute('aria-describedby') ?? '')
      .split(' ')
      .map((id) => document.getElementById(id)?.textContent ?? '')
      .join(' ');
    expect(reason).toContain(
      "Research bot's switch is set in the config, so this form doesn't set this pair. After you create the agent, the Agents page shows how the pair stands.",
    );
    const talks = screen.getByTestId('ms-talks-with').textContent ?? '';
    expect(talks).not.toContain('stays off');
    expect(talks).not.toContain('can ask');
    fireEvent.click(row);
    expect(row).toHaveAttribute('aria-checked', 'false');
    type('ms-agent-name-input', 'Writer');
    fireEvent.click(screen.getByTestId('ms-agent-form-save'));
    await waitFor(() => expect(posted()).toHaveLength(1));
    expect(posted()[0].body).toMatchObject({ talks: true });
    expect(posted()[0].body).not.toHaveProperty('pairs');
  });

  it('a pair a later read of the list locks is shown unchecked, even from the draft made before, and is not sent', async () => {
    const states: ('on' | 'config')[] = ['on', 'config'];
    mockStub = stubRequests({
      [`GET ${ADMIN}/options`]: adminOptions(),
      [`POST ${ADMIN}`]: { ok: true, agent: CREATED },
      [`GET ${ADMIN}`]: () => ({
        ok: true,
        agents: [
          adminAgent({
            id: 'research_bot',
            name: 'Research bot',
            talks: { state: (states.length > 1 ? states.shift() : states[0]) ?? 'config' },
          }),
        ],
      }),
    });
    const { client } = await openForm();
    const row = () => screen.getByTestId('ms-talks-pair-toggle-research_bot');
    expect(row()).toHaveAttribute('aria-checked', 'true');
    expect(row()).not.toBeDisabled();
    await act(async () => {
      await client.invalidateQueries();
    });
    await waitFor(() => expect(row()).toBeDisabled());
    expect(row()).toHaveAttribute('aria-checked', 'false');
    type('ms-agent-name-input', 'Writer');
    fireEvent.click(screen.getByTestId('ms-agent-form-save'));
    await waitFor(() => expect(posted()).toHaveLength(1));
    expect(posted()[0].body).toMatchObject({ talks: true });
    expect(posted()[0].body).not.toHaveProperty('pairs');
  });

  describe('the agents list could not be read', () => {
    const LIST_502 = {
      throws: refusal(502, {
        ok: false,
        error: "the MindStone gateway couldn't handle the request",
      }),
    };

    it('the form still opens, every pair shown on with the others-off note, and no pairs are sent', async () => {
      mockStub = stubRequests({
        [`GET ${ADMIN}/options`]: adminOptions(),
        [`POST ${ADMIN}`]: { ok: true, agent: CREATED },
        [`GET ${ADMIN}`]: LIST_502,
      });
      renderWithQueryClient(<AgentForm scope="admin" mode="create" />);
      await waitFor(() => expect(screen.queryByTestId('ms-agent-form')).not.toBeNull());
      const rows = screen.getAllByTestId(/^ms-talks-pair-toggle-/);
      expect(rows.map((row) => row.getAttribute('aria-checked'))).toEqual(rows.map(() => 'true'));
      expect(rows.length).toBeGreaterThan(0);
      expect(screen.queryByTestId('ms-talks-others-off-note')).not.toBeNull();
      type('ms-agent-name-input', 'Writer');
      fireEvent.click(screen.getByTestId('ms-agent-form-save'));
      await waitFor(() => expect(posted()).toHaveLength(1));
      expect(posted()[0].body).toMatchObject({ talks: true });
      expect(posted()[0].body).not.toHaveProperty('pairs');
    });

    it('a refused save sends no pairs, shows the refusal, and shows no created screen', async () => {
      const text = 'Turn on both agents first.';
      mockStub = stubRequests({
        [`GET ${ADMIN}/options`]: adminOptions(),
        [`POST ${ADMIN}`]: {
          throws: refusal(409, {
            ok: false,
            error: text,
            code: 'pair_needs_switch',
            field: 'pairs',
          }),
        },
        [`GET ${ADMIN}`]: LIST_502,
      });
      renderWithQueryClient(<AgentForm scope="admin" mode="create" />);
      await waitFor(() => expect(screen.queryByTestId('ms-agent-form')).not.toBeNull());
      type('ms-agent-name-input', 'Writer');
      fireEvent.click(screen.getByTestId('ms-agent-form-save'));
      await waitFor(() =>
        expect(screen.queryByTestId('ms-agent-talks-error')?.textContent).toBe(text),
      );
      expect(posted()).toHaveLength(1);
      expect(posted()[0].body).not.toHaveProperty('pairs');
      expect(screen.queryByTestId('ms-agent-form-created')).toBeNull();
    });

    it('a pair unchecked by hand is sent, and a refused save keeps the draft', async () => {
      const text = 'Turn on both agents first.';
      mockStub = stubRequests({
        [`GET ${ADMIN}/options`]: adminOptions(),
        [`POST ${ADMIN}`]: {
          throws: refusal(409, {
            ok: false,
            error: text,
            code: 'pair_needs_switch',
            field: 'pairs',
          }),
        },
        [`GET ${ADMIN}`]: LIST_502,
      });
      renderWithQueryClient(<AgentForm scope="admin" mode="create" />);
      await waitFor(() => expect(screen.queryByTestId('ms-agent-form')).not.toBeNull());
      type('ms-agent-name-input', 'Writer');
      const row = () => screen.getByTestId('ms-talks-pair-toggle-research_bot');
      expect(row()).toHaveAttribute('aria-checked', 'true');
      fireEvent.click(row());
      expect(row()).toHaveAttribute('aria-checked', 'false');
      fireEvent.click(screen.getByTestId('ms-agent-form-save'));
      await waitFor(() =>
        expect(screen.queryByTestId('ms-agent-talks-error')?.textContent).toBe(text),
      );
      expect(posted()).toHaveLength(1);
      expect(posted()[0].body).toMatchObject({ pairs: { off: ['research_bot'] } });
      expect(screen.queryByTestId('ms-agent-form-created')).toBeNull();
      expect((screen.getByTestId('ms-agent-name-input') as HTMLInputElement).value).toBe('Writer');
      expect(row()).toHaveAttribute('aria-checked', 'false');
    });
  });
});
