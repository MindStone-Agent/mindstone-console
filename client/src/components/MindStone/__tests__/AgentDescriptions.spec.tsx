/**
 * Agent descriptions on Settings: the saved description of each agent in a
 * text field, saved as agents.<id>.description with PATCH
 * /admin/config/agents and the etag Settings read; an empty field sends null.
 * The gateway's rule (one line of plain text, 160 characters) is checked here
 * first: a value that fails it is flagged and never sent, and a refusal that
 * still comes back is not shown as a permission problem.
 */
import { fireEvent, screen, waitFor } from '@testing-library/react';
import type { QueryClient } from '@tanstack/react-query';
import AgentDescriptions, {
  DESCRIPTION_MAX,
  menuAgentName,
  describedAgents,
  checkAgentDescription,
} from '../AgentDescriptions';
import { renderWithQueryClient, testQueryClient } from 'test/queryClient';
import { NAMES_KEY } from '../agents/useAgentsApi';

const mockPatch = jest.fn();
const mockGet = jest.fn();
jest.mock('librechat-data-provider', () => ({
  request: {
    patch: (...args: unknown[]) => mockPatch(...args),
    get: (...args: unknown[]) => mockGet(...args),
  },
}));
const mockLocalize = (key: string, values?: Record<string, string>) =>
  values ? `${key} ${Object.values(values).join(' ')}` : key;
jest.mock('~/hooks', () => ({
  useLocalize: () => mockLocalize,
}));

const URL = '/api/mindstone/admin/config/agents?ifMatch=%22e1%22';
const CONFIG = {
  routing: { defaultAgentId: 'default' },
  agents: { default: { id: 'default', description: 'Answers questions about the plant.' } },
};
const AGENTS = [{ agentId: 'default', name: 'Juniper' }];

const field = (id = 'default') => screen.getByTestId(`ms-agent-description-text-${id}`);
const save = (id = 'default') => screen.getByTestId(`ms-agent-description-save-${id}`);
const status = (id = 'default') => screen.findByTestId(`ms-agent-description-status-${id}`);

function renderCard(
  props: Partial<React.ComponentProps<typeof AgentDescriptions>> = {},
  client?: QueryClient,
) {
  const onSaved = jest.fn();
  renderWithQueryClient(
    <AgentDescriptions
      config={CONFIG}
      etag={'"e1"'}
      agents={AGENTS}
      onSaved={onSaved}
      {...props}
    />,
    { client },
  );
  return onSaved;
}

beforeEach(() => {
  mockPatch.mockReset();
  mockPatch.mockResolvedValue({ changed: ['agents.default.description'], restartRequired: false });
  // The menu's names, not answered unless a test is about them.
  mockGet.mockReset();
  mockGet.mockReturnValue(new Promise(() => undefined));
});

describe('describedAgents', () => {
  it('lists the agents the gateway reports, each with its saved description', () => {
    expect(
      describedAgents(CONFIG, [
        { agentId: 'default', name: 'Juniper' },
        { agentId: 'analyst', name: 'Threat Analyst', description: 'From status' },
        { agentId: '../evil', name: 'Evil' },
        { agentId: 'default', name: 'Twice' },
        { name: 'No id' },
      ]),
    ).toEqual([
      { id: 'default', name: 'Juniper', description: 'Answers questions about the plant.' },
      { id: 'analyst', name: 'Threat Analyst', description: 'From status' },
    ]);
  });

  it('lists the default agent when the gateway reports none', () => {
    expect(describedAgents({ routing: { defaultAgentId: 'main' } }, undefined)).toEqual([
      { id: 'main', name: undefined, description: '' },
    ]);
    expect(describedAgents(null, [])).toEqual([
      { id: 'default', name: undefined, description: '' },
    ]);
    expect(describedAgents({ agents: { default: { description: 7 } } }, AGENTS)).toEqual([
      { id: 'default', name: 'Juniper', description: '' },
    ]);
  });
});

describe('menuAgentName', () => {
  it("gives an agent the name the model menu gives it: its own, or MindStone in place of setup's placeholder", () => {
    expect(menuAgentName('default', 'Juniper')).toBe('Juniper');
    expect(menuAgentName('default', 'MindStone Agent')).toBe('MindStone');
    // MindStone-Agent's installer heading (scripts/init-runtime.sh).
    expect(menuAgentName('default', 'Default MindStone Agent')).toBe('MindStone');
    expect(menuAgentName('helper', 'default mindstone agent')).toBe('MindStone (helper)');
    expect(menuAgentName('kept', 'Default MindStone Agent Smith')).toBe(
      'Default MindStone Agent Smith',
    );
    expect(menuAgentName('mine', 'My Default MindStone Agent')).toBe('My Default MindStone Agent');
    expect(menuAgentName('default', 'mindstone agent identity pending')).toBe('MindStone');
    expect(menuAgentName('default', undefined)).toBe('MindStone');
    expect(menuAgentName('analyst', 'MindStone Agent')).toBe('MindStone (analyst)');
    expect(menuAgentName('analyst', undefined)).toBe('MindStone (analyst)');
    expect(menuAgentName('analyst', 'MindStone Agent Smith')).toBe('MindStone Agent Smith');
  });
});

describe('checkAgentDescription', () => {
  const ok = (text: string) => checkAgentDescription(text).ok;
  const mark = '\u0301';

  it('accepts 160 characters, an emoji counted as one, and refuses 161', () => {
    const full = `${'x'.repeat(159)}\u{1F600}`;
    expect(full.length).toBe(161);
    expect(checkAgentDescription(full)).toEqual({ ok: true, value: full });
    expect(checkAgentDescription('x'.repeat(160))).toEqual({ ok: true, value: 'x'.repeat(160) });
    expect(checkAgentDescription('x'.repeat(161))).toEqual({ ok: false, lineBreak: false });
    expect(ok(`${'x'.repeat(160)}\u{1F600}`)).toBe(false);
    // The limit is on the trimmed text.
    expect(checkAgentDescription(`  ${'x'.repeat(160)}  `)).toEqual({
      ok: true,
      value: 'x'.repeat(160),
    });
  });

  it('refuses a line break, and says that is the cause', () => {
    expect(checkAgentDescription('one\ntwo')).toEqual({ ok: false, lineBreak: true });
    expect(checkAgentDescription('one\r\ntwo')).toEqual({ ok: false, lineBreak: true });
    expect(checkAgentDescription('one\u2028two')).toEqual({ ok: false, lineBreak: true });
    // Anywhere in the value as typed, the ends included.
    expect(checkAgentDescription('one\n')).toEqual({ ok: false, lineBreak: true });
  });

  it.each([
    ['a tab', 'one\ttwo'],
    ['a bidi override (U+202E)', 'one\u202Etwo'],
    ['a tag character (U+E0041)', 'one\u{E0041}two'],
    ['a zero-width joiner emoji', '\u{1F468}\u200D\u{1F469}'],
    ['a soft hyphen', 'one\u00ADtwo'],
    ['a lone surrogate', 'one\uD83Dtwo'],
    ['five combining marks', `e${mark.repeat(5)}`],
    ['a blank filler (U+3164)', 'one\u3164two'],
  ])('refuses %s, without blaming a line break', (_name, text) => {
    expect(checkAgentDescription(text)).toEqual({ ok: false, lineBreak: false });
  });

  it.each([
    ['four combining marks', `e${mark.repeat(4)}`],
    ['accented Latin', 'R\u00E9sum\u00E9s et d\u00E9j\u00E0 vu, composed or not: e\u0301'],
    ['Japanese', '\u5DE5\u5834\u306E\u8CEA\u554F\u306B\u7B54\u3048\u307E\u3059'],
    ['Arabic', '\u064A\u062C\u064A\u0628 \u0639\u0646 \u0627\u0644\u0623\u0633\u0626\u0644\u0629'],
    [
      'Hindi',
      '\u0938\u0902\u092F\u0902\u0924\u094D\u0930 \u0915\u0947 \u092A\u094D\u0930\u0936\u094D\u0928',
    ],
    [
      'Thai',
      '\u0E15\u0E2D\u0E1A\u0E04\u0E33\u0E16\u0E32\u0E21\u0E17\u0E35\u0E48\u0E19\u0E35\u0E48',
    ],
    ['an emoji and markup characters', 'Ships \u{1F680} <b>fast</b> & "safe"'],
  ])('accepts %s as typed', (_name, text) => {
    expect(checkAgentDescription(text)).toEqual({ ok: true, value: text });
  });

  it('takes a blank value as clearing the description', () => {
    expect(checkAgentDescription('')).toEqual({ ok: true, value: null });
    expect(checkAgentDescription('   ')).toEqual({ ok: true, value: null });
  });
});

describe('AgentDescriptions', () => {
  it('loads the current value, with the helper text, and has nothing to save until it changes', () => {
    renderCard();
    expect(field()).toHaveValue('Answers questions about the plant.');
    expect(screen.getByText('com_mindstone_ad_hint')).toBeInTheDocument();
    expect(screen.getByLabelText('com_mindstone_ad_label')).toBe(field());
    expect(save()).toBeDisabled();
    expect(mockPatch).not.toHaveBeenCalled();
  });

  it('saves a change against the etag Settings read, says how long the menu takes, and reloads', async () => {
    const onSaved = renderCard();
    fireEvent.change(field(), { target: { value: '  Knows the plant.  ' } });
    expect(save()).toBeEnabled();
    fireEvent.click(save());
    expect(await status()).toHaveTextContent('com_mindstone_ad_saved');
    expect(mockPatch).toHaveBeenCalledTimes(1);
    expect(mockPatch).toHaveBeenCalledWith(URL, { default: { description: 'Knows the plant.' } });
    await waitFor(() => expect(onSaved).toHaveBeenCalledTimes(1));
  });

  it('clears the description with null', async () => {
    renderCard();
    fireEvent.change(field(), { target: { value: '   ' } });
    fireEvent.click(save());
    expect(await status()).toHaveTextContent('com_mindstone_ad_removed');
    expect(mockPatch).toHaveBeenCalledWith(URL, { default: { description: null } });
  });

  it('does not send a value that fails the rule: it stays as typed, flagged, with the cause', async () => {
    renderCard();
    const pasted = 'Knows the plant.\nAsk it about pumps.';
    fireEvent.change(field(), { target: { value: pasted } });
    // Shown as pasted, not joined or cut.
    expect(field()).toHaveValue(pasted);
    expect(field()).toHaveAttribute('aria-invalid', 'true');
    const flag = screen.getByTestId('ms-agent-description-invalid-default');
    expect(flag).toHaveTextContent('com_mindstone_ad_invalid com_mindstone_ad_invalid_line_break');
    expect(save()).toBeDisabled();
    fireEvent.click(save());
    expect(mockPatch).not.toHaveBeenCalled();

    // Another cause is flagged without naming a line break.
    fireEvent.change(field(), { target: { value: 'Knows the\u202E plant.' } });
    expect(screen.getByTestId('ms-agent-description-invalid-default').textContent).toBe(
      'com_mindstone_ad_invalid',
    );
    expect(save()).toBeDisabled();

    // Put right, the flag goes and it saves.
    fireEvent.change(field(), { target: { value: 'Knows the plant.' } });
    expect(screen.queryByTestId('ms-agent-description-invalid-default')).toBeNull();
    expect(field()).not.toHaveAttribute('aria-invalid');
    fireEvent.click(save());
    expect(await status()).toHaveTextContent('com_mindstone_ad_saved');
    expect(mockPatch).toHaveBeenCalledWith(URL, { default: { description: 'Knows the plant.' } });
  });

  it('enforces the limit in characters, not bytes or UTF-16 units', () => {
    renderCard();
    expect(DESCRIPTION_MAX).toBe(160);
    fireEvent.change(field(), { target: { value: `${'x'.repeat(159)}\u{1F600}` } });
    expect(screen.getByText('com_mindstone_ad_count 160 160')).toBeInTheDocument();
    expect(save()).toBeEnabled();
    fireEvent.change(field(), { target: { value: 'x'.repeat(161) } });
    expect(screen.getByText('com_mindstone_ad_count 161 160')).toBeInTheDocument();
    expect(screen.getByTestId('ms-agent-description-invalid-default').textContent).toBe(
      'com_mindstone_ad_invalid',
    );
    expect(save()).toBeDisabled();
    fireEvent.click(save());
    expect(mockPatch).not.toHaveBeenCalled();
  });

  it('says a 403 about the description may be an older gateway, not a permission problem', async () => {
    mockPatch.mockRejectedValue({
      response: {
        status: 403,
        data: {
          error: 'these settings need the advanced-settings permission',
          errors: [{ path: 'agents.default.description', error: 'not allowed' }],
        },
      },
    });
    const onSaved = renderCard();
    fireEvent.change(field(), { target: { value: 'New text' } });
    fireEvent.click(save());
    const message = await status();
    expect(message.textContent).toBe('com_mindstone_ad_refused');
    expect(message).not.toHaveTextContent('advanced-settings');
    // The typed text stays, and nothing is reloaded over it.
    expect(field()).toHaveValue('New text');
    expect(onSaved).not.toHaveBeenCalled();
  });

  it('shows a 403 about another setting of an agent called "description" as the permission problem it is', async () => {
    const refusedFor = (path: string) => ({
      response: {
        status: 403,
        data: {
          error: 'these settings need the advanced-settings permission',
          errors: [{ path, error: 'needs advanced settings' }],
        },
      },
    });
    renderCard({ config: {}, agents: [{ agentId: 'description', name: 'Describer' }] });
    for (const path of [
      'agents.description.profileId',
      // Another agent's description, and paths that only contain the word.
      'agents.default.description',
      'agents.description.description.extra',
      'personas.description',
    ]) {
      mockPatch.mockRejectedValueOnce(refusedFor(path));
      fireEvent.change(field('description'), { target: { value: `New text for ${path}` } });
      fireEvent.click(save('description'));
      await waitFor(() => expect(save('description')).toBeEnabled());
      expect((await status('description')).textContent).toBe(
        'com_mindstone_ad_not_saved these settings need the advanced-settings permission',
      );
    }
    // Its own description refused is still the other case.
    mockPatch.mockRejectedValueOnce(refusedFor('agents.description.description'));
    fireEvent.click(save('description'));
    await waitFor(async () =>
      expect((await status('description')).textContent).toBe('com_mindstone_ad_refused'),
    );
  });

  it('holds the field while a save is on its way, so nothing typed meanwhile is lost', async () => {
    let finish: (value: unknown) => void = () => undefined;
    mockPatch.mockReturnValue(new Promise((resolve) => (finish = resolve)));
    renderCard();
    expect(field()).toBeEnabled();
    fireEvent.change(field(), { target: { value: 'Knows the plant.' } });
    fireEvent.click(save());
    await waitFor(() => expect(field()).toBeDisabled());
    expect(save()).toBeDisabled();
    finish({ changed: ['agents.default.description'] });
    expect(await status()).toHaveTextContent('com_mindstone_ad_saved');
    expect(field()).toBeEnabled();

    // And after a refused save.
    mockPatch.mockRejectedValue({ response: { status: 502, data: {} } });
    fireEvent.change(field(), { target: { value: 'Knows the pumps.' } });
    fireEvent.click(save());
    await waitFor(async () =>
      expect((await status()).textContent).toBe('com_mindstone_ad_not_saved'),
    );
    expect(field()).toBeEnabled();
    expect(field()).toHaveValue('Knows the pumps.');
  });

  it('names each agent as the model menu does: by the names the menu reads', async () => {
    mockGet.mockResolvedValue({
      names: { 'mindstone/default': 'MindStone', 'mindstone/analyst': 'Juniper (analyst)' },
      descriptions: {},
    });
    renderCard({
      agents: [
        { agentId: 'default', name: 'MindStone Agent' },
        { agentId: 'analyst', name: 'Juniper' },
      ],
    });
    // Until the names are read, the menu's rule: the agent's own name.
    expect(screen.getByLabelText('com_mindstone_ad_label_named Juniper')).toBe(field('analyst'));
    expect(await screen.findByLabelText('com_mindstone_ad_label_named Juniper (analyst)')).toBe(
      field('analyst'),
    );
    expect(screen.getByLabelText('com_mindstone_ad_label_named MindStone')).toBe(field());
    expect(mockGet).toHaveBeenCalledTimes(1);
    expect(mockGet).toHaveBeenCalledWith('/api/mindstone-model-names');
    expect(screen.queryByLabelText(/MindStone Agent/)).toBeNull();
  });

  it("names each agent by the menu's rule when its names cannot be read", async () => {
    mockGet.mockRejectedValue(new Error('down'));
    renderCard({
      agents: [
        { agentId: 'default', name: 'MindStone Agent' },
        { agentId: 'analyst' },
        { agentId: 'writer', name: 'Quill' },
      ],
    });
    await waitFor(() => expect(mockGet).toHaveBeenCalledTimes(1));
    expect(screen.getByLabelText('com_mindstone_ad_label_named MindStone')).toBe(field());
    expect(screen.getByLabelText('com_mindstone_ad_label_named MindStone (analyst)')).toBe(
      field('analyst'),
    );
    expect(screen.getByLabelText('com_mindstone_ad_label_named Quill')).toBe(field('writer'));
  });

  it("adds the gateway's text to a 403 that does not name the description, and says so when the settings changed meanwhile (412)", async () => {
    mockPatch.mockRejectedValueOnce({
      response: {
        status: 403,
        data: {
          error: 'these settings need the advanced-settings permission',
          errors: [{ path: 'agents.default.profileId', error: 'needs advanced settings' }],
        },
      },
    });
    renderCard();
    fireEvent.change(field(), { target: { value: 'New text' } });
    fireEvent.click(save());
    expect((await status()).textContent).toBe(
      'com_mindstone_ad_not_saved these settings need the advanced-settings permission',
    );

    mockPatch.mockRejectedValueOnce({ response: { status: 412, data: { error: 'changed' } } });
    fireEvent.click(save());
    await waitFor(async () =>
      expect((await status()).textContent).toBe('com_mindstone_stale_save'),
    );
    expect(field()).toHaveValue('New text');

    mockPatch.mockRejectedValueOnce({ response: { status: 502, data: {} } });
    fireEvent.click(save());
    await waitFor(async () =>
      expect((await status()).textContent).toBe('com_mindstone_ad_not_saved'),
    );
  });

  it('gives each agent its own field, named for the agent, and saves only the one changed', async () => {
    renderCard({
      agents: [...AGENTS, { agentId: 'analyst', name: 'Threat Analyst' }],
    });
    expect(screen.getByLabelText('com_mindstone_ad_label_named Juniper')).toBe(field());
    expect(screen.getByLabelText('com_mindstone_ad_label_named Threat Analyst')).toBe(
      field('analyst'),
    );
    expect(field('analyst')).toHaveValue('');
    fireEvent.change(field('analyst'), { target: { value: 'Reads threat reports.' } });
    fireEvent.click(save('analyst'));
    expect(await status('analyst')).toHaveTextContent('com_mindstone_ad_saved');
    expect(mockPatch).toHaveBeenCalledWith(URL, {
      analyst: { description: 'Reads threat reports.' },
    });
  });

  it('shows the saved value again when Settings reloads the config', () => {
    const { rerender } = renderWithQueryClient(
      <AgentDescriptions config={CONFIG} etag={'"e1"'} agents={AGENTS} onSaved={jest.fn()} />,
    );
    rerender(
      <AgentDescriptions
        config={{ agents: { default: { description: 'Changed elsewhere.' } } }}
        etag={'"e2"'}
        agents={AGENTS}
        onSaved={jest.fn()}
      />,
    );
    expect(field()).toHaveValue('Changed elsewhere.');
  });

  describe("the chat's agent names after a save", () => {
    /**
     * A query client whose invalidations are recorded: for each one of the chat's names, whether the
     * field already said it saved when it was asked.
     */
    function watchedClient() {
      const client = testQueryClient();
      const original = client.invalidateQueries.bind(client);
      const namesReads: Array<{ savedShown: boolean }> = [];
      jest.spyOn(client, 'invalidateQueries').mockImplementation(((
        key: unknown,
        ...rest: unknown[]
      ) => {
        if (JSON.stringify(key) === JSON.stringify(NAMES_KEY)) {
          namesReads.push({ savedShown: screen.queryByText('com_mindstone_ad_saved') !== null });
        }
        return (original as (...args: unknown[]) => Promise<void>)(key, ...rest);
      }) as QueryClient['invalidateQueries']);
      return { client, namesReads };
    }

    it('a saved description reads the chat names again before the field says it saved', async () => {
      const { client, namesReads } = watchedClient();
      renderCard({}, client);
      fireEvent.change(field(), { target: { value: 'Knows the plant.' } });
      fireEvent.click(save());
      expect(await status()).toHaveTextContent('com_mindstone_ad_saved');
      expect(namesReads).toEqual([{ savedShown: false }]);
    });

    it('a refused save leaves the chat names as they were', async () => {
      mockPatch.mockRejectedValue({ response: { status: 412, data: { ok: false } } });
      const { client, namesReads } = watchedClient();
      renderCard({}, client);
      fireEvent.change(field(), { target: { value: 'Knows the plant.' } });
      fireEvent.click(save());
      expect(await status()).toHaveTextContent('com_mindstone_stale_save');
      expect(mockPatch).toHaveBeenCalledTimes(1);
      expect(namesReads).toEqual([]);
    });
  });
});
