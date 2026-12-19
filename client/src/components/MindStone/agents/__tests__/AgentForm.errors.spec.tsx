/**
 * The agent form's refusals (MindStone-Agent #534 §3.3 step 8): each sentence under the field it
 * names, the stale-agent sentence with Reload, the advanced-settings unlock for Everyone, the User
 * cap, and the proxy's generic 502.
 */
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { adminAgent, adminOptions, userOptions } from 'test/agentsFixtures';
import { formErrors, isAdvancedRefusal } from '../agentErrors';
import { renderWithQueryClient } from 'test/queryClient';
import { refusal, stubRequests } from 'test/agentsSpec';
import AgentForm, { FORM_FIELDS } from '../AgentForm';
import { GRANT_TIMEOUT_MS } from '../AccessChoice';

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
const AGENT = adminAgent();
const PATCH_URL = `${ADMIN}/research_bot?ifMatch=${encodeURIComponent(AGENT.etag)}`;
const GRANT = '/api/mindstone/admin/permissions/advanced';

const ADVANCED_TEXT = 'Opening an agent to everyone needs advanced settings.';

const ADVANCED_403 = refusal(403, {
  ok: false,
  error: 'Opening an agent to everyone needs advanced settings.',
  code: 'advanced',
  field: 'access',
});
const WRITER = adminAgent({ id: 'writer', name: 'Writer' });
const typePhrase = () =>
  fireEvent.change(screen.getByLabelText('Confirmation'), {
    target: { value: 'enable advanced settings' },
  });
const settle = () =>
  act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 50));
  });

const type = (testId: string, value: string) =>
  fireEvent.change(screen.getByTestId(testId), { target: { value } });

/** Opens a new-agent form whose POST answers each call in turn from `answers`. */
async function openCreate(answers: unknown[], scope: 'admin' | 'user' = 'admin') {
  const queue = [...answers];
  const base = scope === 'admin' ? ADMIN : USER;
  mockStub = stubRequests({
    [`GET ${ADMIN}/options`]: adminOptions(),
    [`GET ${USER}/options`]: userOptions(),
    [`GET ${ADMIN}`]: { ok: true, agents: [AGENT] },
    [`POST ${base}`]: () => queue.shift(),
    [`POST ${GRANT}`]: { ok: true },
  });
  renderWithQueryClient(<AgentForm scope={scope} mode="create" />);
  await screen.findByTestId('ms-agent-form');
  type('ms-agent-name-input', 'Writer');
}

const posts = (url: string) => mockStub.calls.filter((c) => c.method === 'POST' && c.url === url);

/** The sentence a field shows: the alert inside the field's own block. */
function underField(field: string): string | null {
  const blocks: Record<string, string> = {
    name: 'ms-agent-name-input',
    purpose: 'ms-agent-purpose-input',
  };
  let container: HTMLElement | null;
  if (blocks[field] !== undefined) {
    container = screen.getByTestId(blocks[field]).parentElement;
  } else if (field === 'pairs' || field === 'talks') {
    container = screen.getByTestId('ms-talks-with').parentElement;
  } else {
    container = screen.getByTestId(`ms-agent-form-${field}`);
  }
  return container?.querySelector('[role="alert"]')?.textContent ?? null;
}

const FIELD_CODES: [string, number, string, string][] = [
  ['name_invalid', 422, 'name', 'The name is 1 to 60 characters of plain text on one line.'],
  ['name_taken', 409, 'name', 'Another agent is already called Writer.'],
  ['id_taken', 409, 'name', 'That name gives an id another agent has.'],
  ['reserved_id', 422, 'name', 'That name gives a reserved id.'],
  [
    'identity_host_set',
    422,
    'name',
    "This agent's identity file is set on the gateway host; rename it there.",
  ],
  ['purpose_invalid', 422, 'purpose', 'The purpose is one line of plain text.'],
  [
    'model_not_allowed',
    422,
    'model',
    "That model isn't in the install's list of available models.",
  ],
  ['persona_unknown', 422, 'persona', 'There is no persona called ghost.'],
  ['delegate_unknown', 422, 'pairs', "One of those agents isn't a configured agent."],
  ['pair_needs_switch', 409, 'pairs', 'Turn on both agents first.'],
  ['pair_set_by_install', 409, 'pairs', "The install's list decides this pair."],
  ['one_way_confirm', 409, 'talks', 'Confirm the one-way change first.'],
  ['identity_text', 422, 'identity', 'The identity is at most 4,000 characters.'],
];

describe('AgentForm refusals', () => {
  it.each(FIELD_CODES)(
    "each code's sentence shows under its field: %s",
    async (code, status, field, text) => {
      await openCreate([{ throws: refusal(status, { ok: false, error: text, code, field }) }]);
      fireEvent.click(screen.getByTestId('ms-agent-form-save'));
      await waitFor(() => expect(underField(field)).toBe(text));
      expect(screen.queryByTestId('ms-agent-form-error')).toBeNull();
    },
  );

  it('a code with no field shows above Save', async () => {
    await openCreate([
      {
        throws: refusal(409, {
          ok: false,
          error: 'Writer is answering right now.',
          code: 'running',
        }),
      },
    ]);
    fireEvent.click(screen.getByTestId('ms-agent-form-save'));
    expect((await screen.findByTestId('ms-agent-form-error')).textContent).toBe(
      'Writer is answering right now.',
    );
  });

  it('a field the form does not show (host_only names identityPath) goes above Save', async () => {
    await openCreate([
      {
        throws: refusal(422, {
          ok: false,
          error: 'identityPath is set on the gateway host.',
          code: 'host_only',
          field: 'identityPath',
        }),
      },
    ]);
    fireEvent.click(screen.getByTestId('ms-agent-form-save'));
    expect((await screen.findByTestId('ms-agent-form-error')).textContent).toBe(
      'identityPath is set on the gateway host.',
    );
  });

  it('a multi-field 422 places each sentence under its field', async () => {
    await openCreate([
      {
        throws: refusal(422, {
          ok: false,
          error: 'Two fields are wrong.',
          errors: [
            { field: 'name', error: 'Too long.' },
            { field: 'purpose', error: 'Two lines.' },
          ],
        }),
      },
    ]);
    fireEvent.click(screen.getByTestId('ms-agent-form-save'));
    await waitFor(() => expect(underField('name')).toBe('Too long.'));
    expect(underField('purpose')).toBe('Two lines.');
  });

  it('a multi-field 422 that names each item by path is placed the same way', async () => {
    await openCreate([
      {
        throws: refusal(422, {
          ok: false,
          error: 'Two fields are wrong.',
          errors: [
            { path: 'name', error: 'Too long.' },
            { path: 'purpose', error: 'Two lines.' },
          ],
        }),
      },
    ]);
    fireEvent.click(screen.getByTestId('ms-agent-form-save'));
    await waitFor(() => expect(underField('name')).toBe('Too long.'));
    expect(underField('purpose')).toBe('Two lines.');
    expect(screen.queryByTestId('ms-agent-form-error')).toBeNull();
  });

  it("a 403 that isn't advanced (the proxy's Forbidden) shows its words and no unlock", async () => {
    expect(isAdvancedRefusal(refusal(403, { message: 'Forbidden' }))).toBe(false);
    expect(isAdvancedRefusal(refusal(403, { code: 'advanced' }))).toBe(true);
    expect(isAdvancedRefusal(refusal(409, { code: 'advanced' }))).toBe(false);
    await openCreate([{ throws: refusal(403, { message: 'Forbidden' }) }]);
    fireEvent.click(screen.getByTestId('ms-agent-access-everyone'));
    fireEvent.click(screen.getByTestId('ms-agent-form-save'));
    await waitFor(() =>
      expect(screen.queryByTestId('ms-agent-form-error')?.textContent).toBe('Forbidden'),
    );
    expect(screen.queryByTestId('ms-agent-access-unlock')).toBeNull();
  });

  it('412 shows the reload sentence with a Reload button that reads the agent again', async () => {
    mockStub = stubRequests({
      [`GET ${ADMIN}/options`]: adminOptions(),
      [`GET ${ADMIN}`]: { ok: true, agents: [AGENT] },
      [`PATCH ${PATCH_URL}`]: {
        throws: refusal(412, { ok: false, error: 'stale', code: 'stale' }),
      },
    });
    renderWithQueryClient(<AgentForm scope="admin" mode="edit" agent={AGENT} />);
    await screen.findByTestId('ms-agent-form');
    type('ms-agent-purpose-input', 'Changed.');
    fireEvent.click(screen.getByTestId('ms-agent-form-save'));
    await waitFor(() => expect(screen.queryByTestId('ms-agent-form-error')).not.toBeNull());
    expect(screen.getByTestId('ms-agent-form-error').textContent).toContain(
      'Someone changed this agent since you opened it. Reload to see the change.',
    );
    const before = mockStub.calls.filter((c) => c.method === 'GET' && c.url === ADMIN).length;
    fireEvent.click(screen.getByTestId('ms-agent-form-reload'));
    await waitFor(() =>
      expect(mockStub.calls.filter((c) => c.method === 'GET' && c.url === ADMIN).length).toBe(
        before + 1,
      ),
    );
  });

  it("user scope: limit_reached shows the gateway's sentence", async () => {
    const text = 'You have 5 agents, the most you can have. Remove one to make another.';
    await openCreate(
      [{ throws: refusal(409, { ok: false, error: text, code: 'limit_reached' }) }],
      'user',
    );
    fireEvent.click(screen.getByTestId('ms-agent-form-save'));
    await waitFor(() =>
      expect(screen.queryByTestId('ms-agent-form-error')?.textContent).toBe(text),
    );
  });

  it("a 502 shows the save-failed sentence and keeps the form's values", async () => {
    await openCreate([
      {
        throws: refusal(502, {
          ok: false,
          error: "the MindStone gateway couldn't handle the request",
        }),
      },
    ]);
    type('ms-agent-purpose-input', 'Writes things.');
    fireEvent.click(screen.getByTestId('ms-agent-form-save'));
    await waitFor(() =>
      expect(screen.queryByTestId('ms-agent-form-error')?.textContent).toBe(
        "The gateway couldn't save this agent. Try again in a moment.",
      ),
    );
    expect((screen.getByTestId('ms-agent-name-input') as HTMLInputElement).value).toBe('Writer');
    expect((screen.getByTestId('ms-agent-purpose-input') as HTMLInputElement).value).toBe(
      'Writes things.',
    );
    const localize = jest.requireActual('test/agentsSpec').localizeEnglish;
    expect(formErrors(new Error('network'), FORM_FIELDS, localize).general).toBe(
      "The gateway couldn't save this agent. Try again in a moment.",
    );
  });

  it('a sentence with hidden characters shows them, never as markup', async () => {
    await openCreate([
      {
        throws: refusal(409, {
          ok: false,
          error: '<b>Taken</b>‮',
          code: 'name_taken',
          field: 'name',
        }),
      },
    ]);
    fireEvent.click(screen.getByTestId('ms-agent-form-save'));
    await waitFor(() => expect(underField('name')).toBe('<b>Taken</b>\\u{202E}'));
  });

  it('turning advanced settings on sends no save: only the grant route is called until Save', async () => {
    await openCreate([{ throws: ADVANCED_403 }, { ok: true, agent: WRITER }]);
    fireEvent.click(screen.getByTestId('ms-agent-access-everyone'));
    fireEvent.click(screen.getByTestId('ms-agent-form-save'));
    await waitFor(() => expect(screen.queryByTestId('ms-agent-access-unlock')).not.toBeNull());
    const unlock = screen.getByTestId('ms-agent-access-unlock');
    expect(screen.getByTestId('ms-agent-form-access').contains(unlock)).toBe(true);
    expect(unlock.textContent).toContain(
      'Type "enable advanced settings" to turn them on, then save again.',
    );
    const before = mockStub.calls.length;
    typePhrase();
    fireEvent.click(screen.getByRole('button', { name: 'Turn on' }));
    await waitFor(() =>
      expect(screen.queryByTestId('ms-agent-form-granted')?.textContent).toBe(
        'Advanced settings are on. Save again to apply.',
      ),
    );
    await settle();
    expect(mockStub.calls.slice(before).map((call) => `${call.method} ${call.url}`)).toEqual([
      `POST ${GRANT}`,
    ]);
    expect(screen.queryByTestId('ms-agent-access-unlock')).toBeNull();
  });

  it('after the grant, Save sends the form on screen, once', async () => {
    await openCreate([{ throws: ADVANCED_403 }, { ok: true, agent: WRITER }]);
    fireEvent.click(screen.getByTestId('ms-agent-access-everyone'));
    fireEvent.click(screen.getByTestId('ms-agent-form-save'));
    await waitFor(() => expect(screen.queryByTestId('ms-agent-access-unlock')).not.toBeNull());
    typePhrase();
    fireEvent.click(screen.getByRole('button', { name: 'Turn on' }));
    await waitFor(() => expect(screen.queryByTestId('ms-agent-form-granted')).not.toBeNull());
    type('ms-agent-purpose-input', 'Writes things.');
    fireEvent.click(screen.getByTestId('ms-agent-form-save'));
    await waitFor(() => expect(screen.queryByTestId('ms-agent-form-created')).not.toBeNull());
    await settle();
    expect(posts(ADMIN)).toHaveLength(2);
    expect(posts(ADMIN)[1].body).toMatchObject({
      name: 'Writer',
      purpose: 'Writes things.',
      access: 'everyone',
    });
    expect(posts(GRANT)).toHaveLength(1);
  });

  it('switching to Admins only after the refusal withdraws the unlock, and Save sends with no grant', async () => {
    await openCreate([{ throws: ADVANCED_403 }, { ok: true, agent: WRITER }]);
    fireEvent.click(screen.getByTestId('ms-agent-access-everyone'));
    fireEvent.click(screen.getByTestId('ms-agent-form-save'));
    await waitFor(() => expect(screen.queryByTestId('ms-agent-access-unlock')).not.toBeNull());
    fireEvent.click(screen.getByTestId('ms-agent-access-admins'));
    expect(screen.queryByTestId('ms-agent-access-unlock')).toBeNull();
    fireEvent.click(screen.getByTestId('ms-agent-form-save'));
    await waitFor(() => expect(posts(ADMIN)).toHaveLength(2));
    expect(posts(ADMIN)[1].body).toMatchObject({ access: 'admins' });
    expect(posts(GRANT)).toHaveLength(0);
  });

  it('a second 403 advanced never re-sends by itself', async () => {
    await openCreate([{ throws: ADVANCED_403 }, { throws: ADVANCED_403 }]);
    fireEvent.click(screen.getByTestId('ms-agent-access-everyone'));
    fireEvent.click(screen.getByTestId('ms-agent-form-save'));
    await waitFor(() => expect(screen.queryByTestId('ms-agent-access-unlock')).not.toBeNull());
    await settle();
    expect(posts(ADMIN)).toHaveLength(1);
    typePhrase();
    fireEvent.click(screen.getByRole('button', { name: 'Turn on' }));
    await waitFor(() => expect(screen.queryByTestId('ms-agent-form-granted')).not.toBeNull());
    fireEvent.click(screen.getByTestId('ms-agent-form-save'));
    await waitFor(() => expect(screen.queryByTestId('ms-agent-access-unlock')).not.toBeNull());
    await settle();
    expect(posts(ADMIN)).toHaveLength(2);
    expect(posts(GRANT)).toHaveLength(1);
  });

  describe('the grant and a save never run together', () => {
    const describedBy = (element: HTMLElement) =>
      (element.getAttribute('aria-describedby') ?? '')
        .split(' ')
        .filter(Boolean)
        .map((id) => document.getElementById(id)?.textContent ?? '')
        .join(' ');
    const turnOn = () => screen.getByRole('button', { name: 'Turn on' }) as HTMLButtonElement;
    const saveButton = () => screen.getByTestId('ms-agent-form-save') as HTMLButtonElement;

    /** A new-agent form whose first POST is refused for advanced settings; the grant and later POSTs as given. */
    async function refusedForAdvanced(grant: () => unknown, later: (() => unknown)[]) {
      const queue: (() => unknown)[] = [() => ({ throws: ADVANCED_403 }), ...later];
      mockStub = stubRequests({
        [`GET ${ADMIN}/options`]: adminOptions(),
        [`GET ${ADMIN}`]: { ok: true, agents: [AGENT] },
        [`POST ${ADMIN}`]: () => queue.shift()?.(),
        [`POST ${GRANT}`]: grant,
      });
      renderWithQueryClient(<AgentForm scope="admin" mode="create" />);
      await screen.findByTestId('ms-agent-form');
      type('ms-agent-name-input', 'Writer');
      fireEvent.click(screen.getByTestId('ms-agent-access-everyone'));
      fireEvent.click(saveButton());
      await waitFor(() => expect(screen.queryByTestId('ms-agent-access-unlock')).not.toBeNull());
      typePhrase();
    }

    it('while the grant runs, Save waits and says why, and neither a click nor a submit sends', async () => {
      let releaseGrant: () => void = () => undefined;
      await refusedForAdvanced(
        () =>
          new Promise((resolve) => {
            releaseGrant = () => resolve({ ok: true });
          }),
        [() => ({ ok: true, agent: WRITER })],
      );
      fireEvent.click(turnOn());
      expect(saveButton()).toBeDisabled();
      expect(describedBy(saveButton())).toBe('Waiting for advanced settings to turn on.');
      fireEvent.click(saveButton());
      fireEvent.submit(screen.getByTestId('ms-agent-form'));
      await settle();
      expect(posts(ADMIN)).toHaveLength(1);
      await act(async () => releaseGrant());
      await waitFor(() =>
        expect(screen.queryByTestId('ms-agent-form-granted')?.textContent).toBe(
          'Advanced settings are on. Save again to apply.',
        ),
      );
      expect(saveButton()).not.toBeDisabled();
      expect(screen.queryByText('Waiting for advanced settings to turn on.')).toBeNull();
      fireEvent.click(saveButton());
      await waitFor(() => expect(screen.queryByTestId('ms-agent-form-created')).not.toBeNull());
      expect(posts(ADMIN)).toHaveLength(2);
      expect(posts(GRANT)).toHaveLength(1);
    });

    it('a grant that never answers is given up after GRANT_TIMEOUT_MS: it says so, and Save works and sends once', async () => {
      await refusedForAdvanced(
        () => new Promise(() => undefined),
        [() => ({ ok: true, agent: WRITER })],
      );
      jest.useFakeTimers();
      try {
        fireEvent.click(turnOn());
        await act(async () => {
          jest.advanceTimersByTime(GRANT_TIMEOUT_MS - 1);
        });
        expect(saveButton()).toBeDisabled();
        await act(async () => {
          jest.advanceTimersByTime(1);
        });
      } finally {
        jest.useRealTimers();
      }
      await waitFor(() =>
        expect(
          screen.queryByText('Turning advanced settings on took too long. Try again.'),
        ).not.toBeNull(),
      );
      expect(saveButton()).not.toBeDisabled();
      expect(screen.queryByTestId('ms-agent-form-granted')).toBeNull();
      fireEvent.click(saveButton());
      await waitFor(() => expect(screen.queryByTestId('ms-agent-form-created')).not.toBeNull());
      await settle();
      expect(posts(ADMIN)).toHaveLength(2);
    });

    it('a grant that fails (500) says why and gives Save back', async () => {
      await refusedForAdvanced(
        () => ({
          throws: refusal(500, { ok: false, error: 'The settings could not be changed.' }),
        }),
        [],
      );
      fireEvent.click(turnOn());
      await waitFor(() =>
        expect(screen.queryByText('The settings could not be changed.')).not.toBeNull(),
      );
      expect(saveButton()).not.toBeDisabled();
      expect(screen.queryByTestId('ms-agent-form-granted')).toBeNull();
    });

    it('a grant given up because Admins only was chosen gives Save back and is never reported', async () => {
      let releaseGrant: () => void = () => undefined;
      await refusedForAdvanced(
        () =>
          new Promise((resolve) => {
            releaseGrant = () => resolve({ ok: true });
          }),
        [() => ({ ok: true, agent: WRITER })],
      );
      fireEvent.click(turnOn());
      expect(saveButton()).toBeDisabled();
      fireEvent.click(screen.getByTestId('ms-agent-access-admins'));
      expect(screen.queryByTestId('ms-agent-access-unlock')).toBeNull();
      await waitFor(() => expect(saveButton()).not.toBeDisabled());
      await act(async () => releaseGrant());
      await settle();
      expect(screen.queryByTestId('ms-agent-form-granted')).toBeNull();
      fireEvent.click(saveButton());
      await waitFor(() => expect(posts(ADMIN)).toHaveLength(2));
      expect(posts(ADMIN)[1].body).toMatchObject({ access: 'admins' });
    });

    it('while a save runs, Turn on waits and says why; a refused save gives it back', async () => {
      let releaseSave: () => void = () => undefined;
      await refusedForAdvanced(
        () => ({ ok: true }),
        [
          () =>
            new Promise((resolve) => {
              releaseSave = () => resolve({ throws: ADVANCED_403 });
            }),
        ],
      );
      const cancel = () =>
        within(screen.getByTestId('ms-agent-access-unlock')).getByRole('button', {
          name: 'Cancel',
        }) as HTMLButtonElement;
      expect(turnOn()).not.toBeDisabled();
      expect(cancel()).not.toBeDisabled();
      fireEvent.click(saveButton());
      expect(posts(ADMIN)).toHaveLength(2);
      expect(turnOn()).toBeDisabled();
      expect(describedBy(turnOn())).toBe('Saving\u2026');
      expect(cancel()).toBeDisabled();
      expect(describedBy(cancel())).toBe('Saving\u2026');
      fireEvent.click(turnOn());
      await settle();
      expect(posts(GRANT)).toHaveLength(0);
      await act(async () => releaseSave());
      await waitFor(() => expect(turnOn()).not.toBeDisabled());
      expect(cancel()).not.toBeDisabled();
      expect(screen.queryByText('Saving\u2026')).toBeNull();
      expect(turnOn().getAttribute('aria-describedby')).toBeNull();
      expect(cancel().getAttribute('aria-describedby')).toBeNull();
    });
  });

  it('the User scope never shows the unlock: a 403 advanced shows its sentence', async () => {
    await openCreate(
      [
        {
          throws: refusal(403, {
            ok: false,
            error: ADVANCED_TEXT,
            code: 'advanced',
            field: 'access',
          }),
        },
      ],
      'user',
    );
    fireEvent.click(screen.getByTestId('ms-agent-form-save'));
    await waitFor(() =>
      expect(screen.queryByTestId('ms-agent-form-error')?.textContent).toBe(ADVANCED_TEXT),
    );
    expect(screen.queryByTestId('ms-agent-access-unlock')).toBeNull();
  });
});
