/**
 * The agent form's refusals (MindStone-Agent #534 §3.3 step 8): each sentence under the field it
 * names, the stale-agent sentence with Reload, the advanced-settings unlock for Everyone, the User
 * cap, and the proxy's generic 502.
 */
import { act, fireEvent, screen, waitFor } from '@testing-library/react';
import { adminAgent, adminOptions, userOptions } from 'test/agentsFixtures';
import { formErrors, isAdvancedRefusal } from '../agentErrors';
import { renderWithQueryClient } from 'test/queryClient';
import { refusal, stubRequests } from 'test/agentsSpec';
import AgentForm, { FORM_FIELDS } from '../AgentForm';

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

  it('a 403 advanced shows the unlock under Who can use it; granting re-sends the same body once', async () => {
    await openCreate([
      {
        throws: refusal(403, {
          ok: false,
          error: 'Opening an agent to everyone needs advanced settings.',
          code: 'advanced',
          field: 'access',
        }),
      },
      { ok: true, agent: adminAgent({ id: 'writer', name: 'Writer' }) },
    ]);
    fireEvent.click(screen.getByTestId('ms-agent-access-everyone'));
    fireEvent.click(screen.getByTestId('ms-agent-form-save'));
    const unlock = await screen.findByTestId('ms-agent-access-unlock');
    expect(screen.getByTestId('ms-agent-form-access').contains(unlock)).toBe(true);
    expect(unlock.textContent).toContain(
      'Type "enable advanced settings" to turn them on and save again.',
    );
    fireEvent.change(screen.getByLabelText('Confirmation'), {
      target: { value: 'enable advanced settings' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Turn on and save' }));
    await screen.findByTestId('ms-agent-form-created');
    expect(posts(GRANT)).toHaveLength(1);
    const creates = posts(ADMIN);
    expect(creates).toHaveLength(2);
    expect(creates[1].body).toEqual(creates[0].body);
    expect(creates[0].body).toHaveProperty('access', 'everyone');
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

  it('after a 403 advanced, switching back to Admins only and granting saves the form on screen', async () => {
    await openCreate([
      {
        throws: refusal(403, {
          ok: false,
          error: ADVANCED_TEXT,
          code: 'advanced',
          field: 'access',
        }),
      },
      { ok: true, agent: adminAgent({ id: 'writer', name: 'Writer' }) },
    ]);
    fireEvent.click(screen.getByTestId('ms-agent-access-everyone'));
    fireEvent.click(screen.getByTestId('ms-agent-form-save'));
    await waitFor(() => expect(screen.queryByTestId('ms-agent-access-unlock')).not.toBeNull());
    fireEvent.click(screen.getByTestId('ms-agent-access-admins'));
    type('ms-agent-purpose-input', 'Writes things.');
    expect(posts(ADMIN)).toHaveLength(1);
    fireEvent.change(screen.getByLabelText('Confirmation'), {
      target: { value: 'enable advanced settings' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Turn on and save' }));
    await waitFor(() => expect(posts(ADMIN)).toHaveLength(2));
    expect(posts(GRANT)).toHaveLength(1);
    expect(posts(ADMIN)[1].body).toMatchObject({
      name: 'Writer',
      purpose: 'Writes things.',
      access: 'admins',
    });
  });

  it('a second 403 advanced never re-sends by itself', async () => {
    const advanced = refusal(403, {
      ok: false,
      error: ADVANCED_TEXT,
      code: 'advanced',
      field: 'access',
    });
    await openCreate([{ throws: advanced }, { throws: advanced }]);
    fireEvent.click(screen.getByTestId('ms-agent-access-everyone'));
    fireEvent.click(screen.getByTestId('ms-agent-form-save'));
    await waitFor(() => expect(screen.queryByTestId('ms-agent-access-unlock')).not.toBeNull());
    fireEvent.change(screen.getByLabelText('Confirmation'), {
      target: { value: 'enable advanced settings' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Turn on and save' }));
    await waitFor(() => expect(posts(ADMIN).length).toBeGreaterThanOrEqual(2));
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 100));
    });
    expect(posts(ADMIN)).toHaveLength(2);
    expect(posts(GRANT)).toHaveLength(1);
    expect(screen.queryByTestId('ms-agent-access-unlock')).not.toBeNull();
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
