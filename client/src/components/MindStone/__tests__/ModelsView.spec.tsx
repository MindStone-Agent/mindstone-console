/**
 * The Models page (MindStone-Agent #297, #534) against a small stand-in for the
 * gateway: GET config returns what is stored, PATCH config/<section> merges
 * the patch the way the gateway does (RFC 7396: null removes a key; a list
 * replaces the stored one) and says what changed. Each control is set, saved,
 * and then read back from the store.
 */
import { MemoryRouter } from 'react-router-dom';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { expectGrantWaits, holdNextGrant } from 'test/advancedGranting';
import { MINDSTONE_PAGES } from '../MindStoneSection';
import MindStoneModelsView from '../ModelsView';

/** A new function on every render, which the real hook isn't: the page must not reload because of it. */
jest.mock('~/hooks', () => ({
  useLocalize: () => (key: string, values?: Record<string, string>) =>
    values ? `${key}:${Object.values(values).join('|')}` : key,
}));
jest.mock('../UnlockBanner', () => ({
  __esModule: true,
  default: () => <div data-testid="ms-unlock-banner" />,
}));

type Json = Record<string, unknown>;
let store: Json;
let etagCount: number;
let advanced: boolean;
let refuseNext: { status: number; data: Json } | null;
/** What GET /admin/status reports for the agents, or an Error to refuse the read. */
let statusAgents: Array<{ agentId: string; name?: string }> | Error;

const MODELS = {
  providers: [
    { id: 'ollama', configured: true },
    { id: 'openai', configured: false },
  ],
  models: [
    { id: 'ollama/qwen3', provider: 'ollama' },
    { id: 'ollama/llava', provider: 'ollama', input: ['text', 'image'] },
    { id: 'ollama/gemma', provider: 'ollama', input: ['text'] },
    { id: 'openai/gpt-x', provider: 'openai', input: ['text', 'image'] },
  ],
};

function merge(target: unknown, patch: unknown): unknown {
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) return patch;
  const base: Json =
    target && typeof target === 'object' && !Array.isArray(target) ? { ...(target as Json) } : {};
  for (const [key, value] of Object.entries(patch as Json)) {
    if (value === null) delete base[key];
    else base[key] = merge(base[key], value);
  }
  return base;
}

function leaves(value: unknown, prefix: string, out: Map<string, string>) {
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    for (const [key, child] of Object.entries(value as Json))
      leaves(child, `${prefix}.${key}`, out);
  } else {
    out.set(prefix, JSON.stringify(value));
  }
}

function changed(section: string, before: unknown, after: unknown): string[] {
  const a = new Map<string, string>();
  const b = new Map<string, string>();
  leaves(before, section, a);
  leaves(after, section, b);
  return [...new Set([...a.keys(), ...b.keys()])].filter((path) => a.get(path) !== b.get(path));
}

const mockGet = jest.fn(async (url: string) => {
  if (url.endsWith('/models')) return MODELS;
  if (url.endsWith('/config'))
    return { config: JSON.parse(JSON.stringify(store)), etag: `e${etagCount}` };
  if (url.endsWith('/permissions')) return { permissions: { advancedSettings: advanced } };
  if (url.endsWith('/status')) {
    if (statusAgents instanceof Error) throw statusAgents;
    return { onboarded: true, steps: {}, system: { agents: statusAgents } };
  }
  throw new Error(`unexpected GET ${url}`);
});
const BACKGROUND = ['routing.backgroundDecisionModel', 'routing.backgroundWriterModel'];
const mockPatch = jest.fn(async (url: string, patch: Json) => {
  if (refuseNext) {
    const refusal = refuseNext;
    refuseNext = null;
    throw { response: refusal };
  }
  const section = /config\/([A-Za-z]+)/.exec(url)?.[1] as string;
  const before = store[section];
  const after = merge(before, patch);
  // The gateway's rule (admin-api.ts SAFE_SETTINGS, #317): setting or changing a background model
  // needs advanced settings; removing one doesn't.
  const after2 = new Map<string, string>();
  leaves(after, section, after2);
  const needs = changed(section, before, after).filter(
    (path) => BACKGROUND.includes(path) && after2.get(path) !== undefined,
  );
  if (needs.length > 0 && !advanced) {
    throw {
      response: {
        status: 403,
        data: {
          ok: false,
          error: 'these settings need the advanced-settings permission',
          errors: needs.map((path) => ({ path, error: 'needs the advanced-settings permission' })),
        },
      },
    };
  }
  store = { ...store, [section]: after };
  etagCount += 1;
  return { ok: true, changed: changed(section, before, after), restartRequired: false };
});
const mockPost = jest.fn(async (url: string, body: Json) => {
  if (url.endsWith('/permissions/advanced') && body.confirm === 'enable advanced settings') {
    advanced = true;
    return { ok: true, permissions: { advancedSettings: true } };
  }
  throw { response: { status: 400, data: { error: 'the confirmation phrase did not match' } } };
});
jest.mock('librechat-data-provider', () => ({
  ...jest.requireActual('librechat-data-provider'),
  request: {
    get: (url: string) => mockGet(url),
    patch: (url: string, body: Json) => mockPatch(url, body),
    post: (url: string, body: Json) => mockPost(url, body),
  },
}));

function renderPage() {
  return render(
    <MemoryRouter>
      <MindStoneModelsView />
    </MemoryRouter>,
  );
}

beforeEach(() => {
  store = {
    routing: { mode: 'pi-session', defaultModel: 'ollama/qwen3' },
    agents: {
      default: { id: 'default' },
      research: { id: 'research', defaultModel: 'ollama/gemma' },
    },
  };
  etagCount = 1;
  advanced = false;
  refuseNext = null;
  statusAgents = [
    { agentId: 'default', name: 'MindStone Agent' },
    { agentId: 'research', name: 'Researcher' },
  ];
  jest.clearAllMocks();
});

describe('Models page (MindStone-Agent #297)', () => {
  it('lists the models of providers with a key, and changes the default model', async () => {
    renderPage();
    const select = (await screen.findByTestId('ms-models-default-select')) as HTMLSelectElement;
    expect(select.value).toBe('ollama/qwen3');
    const options = within(select)
      .getAllByRole('option')
      .map((option) => (option as HTMLOptionElement).value);
    expect(options).toEqual(['', 'ollama/qwen3', 'ollama/llava', 'ollama/gemma']);

    fireEvent.change(select, { target: { value: 'ollama/llava' } });
    fireEvent.click(screen.getByTestId('ms-models-default-save'));
    await waitFor(() =>
      expect(screen.getByTestId('ms-models-default-result')).toHaveTextContent(
        'com_mindstone_models_saved:com_mindstone_models_default',
      ),
    );
    expect(mockPatch).toHaveBeenCalledWith('/api/mindstone/admin/config/routing?ifMatch=e1', {
      defaultModel: 'ollama/llava',
    });
    expect(screen.getByTestId('ms-models-default-result')).toHaveTextContent(
      'com_mindstone_models_no_restart',
    );
    expect((store.routing as Json).defaultModel).toBe('ollama/llava');
    expect((store.routing as Json).mode).toBe('pi-session');
    expect((screen.getByTestId('ms-models-default-select') as HTMLSelectElement).value).toBe(
      'ollama/llava',
    );
  });

  it('has no per-agent model selects: each agent has its own model, shown read only', async () => {
    const { container } = renderPage();
    const card = await screen.findByTestId('ms-models-each-agent');
    expect(within(card).getByText('com_mindstone_models_each_agent')).toBeInTheDocument();
    expect(within(card).getByText('com_mindstone_models_each_agent_hint')).toBeInTheDocument();
    expect(screen.queryByTestId('ms-models-agent-default')).toBeNull();
    expect(screen.queryByTestId('ms-models-agent-research')).toBeNull();
    expect(screen.queryByTestId('ms-models-agents-save')).toBeNull();
    // The only selects are the default model and the vision model.
    expect(
      [...container.querySelectorAll('select')].map((el) => el.getAttribute('data-testid')),
    ).toEqual(['ms-models-default-select', 'ms-models-vision-select']);
  });

  it('offers only models that read images for the vision model, plus none, and clears it', async () => {
    renderPage();
    const select = (await screen.findByTestId('ms-models-vision-select')) as HTMLSelectElement;
    expect(
      within(select)
        .getAllByRole('option')
        .map((option) => (option as HTMLOptionElement).value),
    ).toEqual(['', 'ollama/llava']);
    expect(screen.getByText('com_mindstone_models_vision_hint')).toBeInTheDocument();

    fireEvent.change(select, { target: { value: 'ollama/llava' } });
    fireEvent.click(screen.getByTestId('ms-models-vision-save'));
    await waitFor(() => expect((store.routing as Json).visionModel).toBe('ollama/llava'));

    await waitFor(() =>
      expect((screen.getByTestId('ms-models-vision-select') as HTMLSelectElement).value).toBe(
        'ollama/llava',
      ),
    );
    fireEvent.change(screen.getByTestId('ms-models-vision-select'), { target: { value: '' } });
    fireEvent.click(screen.getByTestId('ms-models-vision-save'));
    await waitFor(() => expect(mockPatch).toHaveBeenCalledTimes(2));
    expect(mockPatch).toHaveBeenLastCalledWith('/api/mindstone/admin/config/routing?ifMatch=e2', {
      visionModel: null,
    });
    expect(store.routing).not.toHaveProperty('visionModel');
  });

  it("keeps a stored vision model selectable when it isn't listed, and says none reads images when that's so", async () => {
    store = { routing: { visionModel: 'gone/model' }, agents: {} };
    MODELS.models = MODELS.models.map((model) => ({ ...model, input: undefined }));
    try {
      renderPage();
      const select = (await screen.findByTestId('ms-models-vision-select')) as HTMLSelectElement;
      expect(select.value).toBe('gone/model');
      expect(screen.getByTestId('ms-models-vision-empty')).toBeInTheDocument();
    } finally {
      MODELS.models[1].input = ['text', 'image'];
      MODELS.models[2].input = ['text'];
      MODELS.models[3].input = ['text', 'image'];
    }
  });

  it('shows the sliding-window defaults and saves its sliders and minimum', async () => {
    renderPage();
    const start = (await screen.findByLabelText(
      'com_mindstone_models_window_start',
    )) as HTMLInputElement;
    const target = screen.getByLabelText('com_mindstone_models_window_target') as HTMLInputElement;
    const min = screen.getByLabelText('com_mindstone_models_window_min') as HTMLInputElement;
    expect((screen.getByTestId('ms-models-mode-sliding_window') as HTMLInputElement).checked).toBe(
      true,
    );
    expect([start.value, target.value, min.value]).toEqual(['92', '70', '24']);

    fireEvent.change(start, { target: { value: '90' } });
    fireEvent.change(target, { target: { value: '60' } });
    fireEvent.change(min, { target: { value: '30' } });
    fireEvent.click(screen.getByTestId('ms-models-length-save'));
    await waitFor(() => expect(mockPatch).toHaveBeenCalledTimes(1));
    // Only what was changed is written: the mode was never touched, so it stays unset.
    expect(store.contextManagement).toEqual({
      ceilingPercent: 90,
      floorPercent: 60,
      minRecentMessages: 30,
    });
    await waitFor(() =>
      expect(
        (screen.getByLabelText('com_mindstone_models_window_start') as HTMLInputElement).value,
      ).toBe('90'),
    );
  });

  it("won't save a target at or above the start, which the gateway would lower to one below it", async () => {
    renderPage();
    const target = await screen.findByLabelText('com_mindstone_models_window_target');
    fireEvent.change(target, { target: { value: '95' } });
    expect(screen.getByTestId('ms-models-length-problem')).toBeInTheDocument();
    expect(screen.getByTestId('ms-models-length-save')).toBeDisabled();
  });

  it('enables Save only once the conversation length changes', async () => {
    renderPage();
    expect(await screen.findByTestId('ms-models-length-save')).toBeDisabled();
    fireEvent.click(screen.getByTestId('ms-models-mode-auto_compact'));
    expect(screen.getByTestId('ms-models-length-save')).toBeEnabled();
  });

  it('switches to summarizing, with its own defaults, and reads a stored compaction back', async () => {
    renderPage();
    fireEvent.click(await screen.findByTestId('ms-models-mode-auto_compact'));
    const warning = screen.getByLabelText(
      'com_mindstone_models_compact_warning',
    ) as HTMLInputElement;
    const target = screen.getByLabelText('com_mindstone_models_compact_target') as HTMLInputElement;
    const keep = screen.getByLabelText('com_mindstone_models_compact_keep') as HTMLInputElement;
    expect([warning.value, target.value, keep.value]).toEqual(['85', '92', '20000']);

    fireEvent.change(keep, { target: { value: '30000' } });
    fireEvent.click(screen.getByTestId('ms-models-length-save'));
    await waitFor(() => expect(mockPatch).toHaveBeenCalledTimes(1));
    // The untouched defaults (85 %, 92 %) aren't pinned in the config.
    expect(store.contextManagement).toEqual({ mode: 'auto_compact', keepRecentTokens: 30000 });
    await waitFor(() =>
      expect(screen.getByTestId('ms-models-length-result')).toHaveTextContent(
        'com_mindstone_models_length_mode',
      ),
    );
    expect((screen.getByTestId('ms-models-mode-auto_compact') as HTMLInputElement).checked).toBe(
      true,
    );
  });

  it('keeps the session reload size under Advanced, locked until changes are unlocked', async () => {
    renderPage();
    const advancedSection = await screen.findByTestId('ms-models-advanced');
    expect(advancedSection).not.toHaveAttribute('open');
    expect(within(advancedSection).getByTestId('ms-unlock-banner')).toBeInTheDocument();
    const cap = within(advancedSection).getByLabelText(
      'com_mindstone_models_resume_cap',
    ) as HTMLInputElement;
    expect(cap.value).toBe('800');
    fireEvent.change(cap, { target: { value: '400' } });
    expect(screen.getByTestId('ms-models-resume-save')).toBeDisabled();
  });

  it('saves the session reload size once unlocked', async () => {
    advanced = true;
    store = { ...store, routing: { defaultModel: 'ollama/qwen3', pi: { agentDir: '/data/pi' } } };
    renderPage();
    const cap = (await screen.findByLabelText(
      'com_mindstone_models_resume_cap',
    )) as HTMLInputElement;
    fireEvent.change(cap, { target: { value: '400' } });
    fireEvent.click(screen.getByTestId('ms-models-resume-save'));
    await waitFor(() => expect(mockPatch).toHaveBeenCalledTimes(1));
    expect(mockPatch).toHaveBeenCalledWith('/api/mindstone/admin/config/routing?ifMatch=e1', {
      pi: { resumeCap: { maxEntries: 400 } },
    });
    expect((store.routing as Json).pi).toEqual({
      agentDir: '/data/pi',
      resumeCap: { maxEntries: 400 },
    });
    await waitFor(() =>
      expect(screen.getByTestId('ms-models-resume-result')).toHaveTextContent(
        'com_mindstone_models_resume_cap',
      ),
    );
  });

  it('says when the config changed underneath, or a change needs unlocking', async () => {
    renderPage();
    const select = await screen.findByTestId('ms-models-default-select');
    fireEvent.change(select, { target: { value: 'ollama/llava' } });
    refuseNext = { status: 412, data: { error: 'the config changed since you read it' } };
    fireEvent.click(screen.getByTestId('ms-models-default-save'));
    await waitFor(() =>
      expect(screen.getByTestId('ms-models-default-result')).toHaveTextContent(
        'com_mindstone_stale_save',
      ),
    );
    refuseNext = {
      status: 403,
      data: { error: 'these settings need the advanced-settings permission' },
    };
    await waitFor(() => expect(screen.getByTestId('ms-models-default-save')).toBeEnabled());
    fireEvent.click(screen.getByTestId('ms-models-default-save'));
    await waitFor(() =>
      expect(screen.getByTestId('ms-models-default-result')).toHaveTextContent(
        'com_mindstone_models_needs_unlock',
      ),
    );
    expect((store.routing as Json).defaultModel).toBe('ollama/qwen3');
  });

  it("reads the models, config, permissions and the agents' names once on opening", async () => {
    renderPage();
    await screen.findByTestId('ms-models-default-select');
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(mockGet).toHaveBeenCalledTimes(4);
    expect(mockGet.mock.calls.map(([url]) => url).sort()).toEqual([
      '/api/mindstone/admin/config',
      '/api/mindstone/admin/models',
      '/api/mindstone/admin/permissions',
      '/api/mindstone/admin/status',
    ]);
  });

  it('keeps a stored value in the patch, so it is written as shown', async () => {
    store = { ...store, contextManagement: { mode: 'sliding_window', floorPercent: 65 } };
    renderPage();
    const start = await screen.findByLabelText('com_mindstone_models_window_start');
    fireEvent.change(start, { target: { value: '95' } });
    fireEvent.click(screen.getByTestId('ms-models-length-save'));
    await waitFor(() => expect(mockPatch).toHaveBeenCalledTimes(1));
    expect(mockPatch.mock.calls[0][1]).toEqual({
      mode: 'sliding_window',
      ceilingPercent: 95,
      floorPercent: 65,
    });
  });

  it("saving one section keeps another section's unsaved edits", async () => {
    renderPage();
    const vision = await screen.findByTestId('ms-models-vision-select');
    fireEvent.change(vision, { target: { value: 'ollama/llava' } });
    fireEvent.change(screen.getByTestId('ms-models-default-select'), {
      target: { value: 'ollama/gemma' },
    });
    fireEvent.click(screen.getByTestId('ms-models-default-save'));
    await waitFor(() => expect((store.routing as Json).defaultModel).toBe('ollama/gemma'));
    await waitFor(() =>
      expect(screen.getByTestId('ms-models-default-result')).toHaveTextContent(
        'com_mindstone_models_saved',
      ),
    );
    expect((screen.getByTestId('ms-models-vision-select') as HTMLSelectElement).value).toBe(
      'ollama/llava',
    );
    expect(screen.getByTestId('ms-models-vision-save')).toBeEnabled();
  });

  it('lets a number field be cleared and retyped', async () => {
    renderPage();
    const min = (await screen.findByLabelText(
      'com_mindstone_models_window_min',
    )) as HTMLInputElement;
    fireEvent.change(min, { target: { value: '' } });
    expect(min.value).toBe('');
    fireEvent.change(min, { target: { value: '8' } });
    expect(min.value).toBe('8');
    fireEvent.click(screen.getByTestId('ms-models-length-save'));
    await waitFor(() => expect(mockPatch).toHaveBeenCalledTimes(1));
    expect(mockPatch.mock.calls[0][1]).toEqual({ minRecentMessages: 8 });
  });
});

describe('Models page: the background models (MindStone-Agent #317)', () => {
  const decision = () =>
    screen.getByTestId('ms-models-backgroundDecisionModel') as HTMLInputElement;
  const writer = () => screen.getByTestId('ms-models-backgroundWriterModel') as HTMLInputElement;
  const saveButton = () => screen.getByTestId('ms-models-background-save');

  it('sets a decision model: refused for advanced settings, asked inline, saved on the retry', async () => {
    renderPage();
    await screen.findByTestId('ms-models-backgroundDecisionModel');
    expect(decision().value).toBe('');
    expect(saveButton()).toBeDisabled();

    fireEvent.change(decision(), { target: { value: '  ollama/gemma  ' } });
    fireEvent.click(saveButton());

    const panel = await screen.findByTestId('ms-models-background-advanced');
    // The gateway's own reason is shown, and nothing was stored.
    expect(screen.getByTestId('ms-models-background-result')).toHaveTextContent(
      'com_mindstone_models_not_saved these settings need the advanced-settings permission',
    );
    expect((store.routing as Json).backgroundDecisionModel).toBeUndefined();
    expect(mockPatch).toHaveBeenCalledTimes(1);
    expect(mockPatch).toHaveBeenLastCalledWith('/api/mindstone/admin/config/routing?ifMatch=e1', {
      backgroundDecisionModel: 'ollama/gemma',
    });

    const turnOn = within(panel).getByRole('button', { name: 'com_mindstone_turn_on_and_save' });
    expect(turnOn).toBeDisabled();
    fireEvent.change(within(panel).getByLabelText('com_mindstone_confirmation'), {
      target: { value: '  Enable Advanced   Settings ' },
    });
    fireEvent.click(turnOn);

    await waitFor(() =>
      expect(screen.getByTestId('ms-models-background-result')).toHaveTextContent(
        'com_mindstone_models_saved:com_mindstone_models_bg_decision',
      ),
    );
    expect(mockPost).toHaveBeenCalledWith('/api/mindstone/admin/permissions/advanced', {
      enabled: true,
      confirm: 'enable advanced settings',
    });
    expect(mockPatch).toHaveBeenCalledTimes(2);
    expect(mockPatch).toHaveBeenLastCalledWith('/api/mindstone/admin/config/routing?ifMatch=e1', {
      backgroundDecisionModel: 'ollama/gemma',
    });
    expect((store.routing as Json).backgroundDecisionModel).toBe('ollama/gemma');
    expect(screen.queryByTestId('ms-models-background-advanced')).toBeNull();
    expect(decision().value).toBe('ollama/gemma');
  });

  it('the retry saves the field as it is when granted, not the value that was refused', async () => {
    renderPage();
    await screen.findByTestId('ms-models-backgroundDecisionModel');
    fireEvent.change(decision(), { target: { value: 'ollama/gemma' } });
    fireEvent.click(saveButton());
    const panel = await screen.findByTestId('ms-models-background-advanced');
    expect(mockPatch).toHaveBeenLastCalledWith('/api/mindstone/admin/config/routing?ifMatch=e1', {
      backgroundDecisionModel: 'ollama/gemma',
    });

    // Edited while the prompt is open: the new value is the one saved.
    fireEvent.change(decision(), { target: { value: 'ollama/qwen3' } });
    fireEvent.change(within(panel).getByLabelText('com_mindstone_confirmation'), {
      target: { value: 'enable advanced settings' },
    });
    fireEvent.click(within(panel).getByRole('button', { name: 'com_mindstone_turn_on_and_save' }));
    await waitFor(() =>
      expect(screen.getByTestId('ms-models-background-result')).toHaveTextContent(
        'com_mindstone_models_saved:com_mindstone_models_bg_decision',
      ),
    );
    expect(mockPatch).toHaveBeenCalledTimes(2);
    expect(mockPatch).toHaveBeenLastCalledWith('/api/mindstone/admin/config/routing?ifMatch=e1', {
      backgroundDecisionModel: 'ollama/qwen3',
    });
    expect((store.routing as Json).backgroundDecisionModel).toBe('ollama/qwen3');
    expect(decision().value).toBe('ollama/qwen3');
  });

  it('the retry is held back while the field has a problem or matches what is stored', async () => {
    renderPage();
    await screen.findByTestId('ms-models-backgroundDecisionModel');
    fireEvent.change(decision(), { target: { value: 'ollama/gemma' } });
    fireEvent.click(saveButton());
    const panel = await screen.findByTestId('ms-models-background-advanced');
    fireEvent.change(within(panel).getByLabelText('com_mindstone_confirmation'), {
      target: { value: 'enable advanced settings' },
    });
    const turnOn = within(panel).getByRole('button', { name: 'com_mindstone_turn_on_and_save' });
    expect(turnOn).toBeEnabled();
    fireEvent.change(decision(), { target: { value: 'no slash' } });
    expect(turnOn).toBeDisabled();
    fireEvent.change(decision(), { target: { value: '' } });
    expect(turnOn).toBeDisabled();
  });

  it('while the grant runs, Turn on and Cancel say why they wait', async () => {
    renderPage();
    await screen.findByTestId('ms-models-backgroundDecisionModel');
    fireEvent.change(decision(), { target: { value: 'ollama/gemma' } });
    fireEvent.click(saveButton());
    const panel = await screen.findByTestId('ms-models-background-advanced');
    fireEvent.change(within(panel).getByLabelText('com_mindstone_confirmation'), {
      target: { value: 'enable advanced settings' },
    });
    const held = holdNextGrant(mockPost);
    const turnOn = within(panel).getByRole('button', { name: 'com_mindstone_turn_on_and_save' });
    expect(turnOn).toBeEnabled();
    fireEvent.click(turnOn);
    expectGrantWaits(
      panel,
      'com_mindstone_turn_on_and_save',
      'com_mindstone_cancel',
      'com_mindstone_advanced_turning_on',
    );
    await held.release();
  });

  it('a Turn on the page holds back without a reason of its own links to no reason', async () => {
    renderPage();
    await screen.findByTestId('ms-models-backgroundDecisionModel');
    fireEvent.change(decision(), { target: { value: 'ollama/gemma' } });
    fireEvent.click(saveButton());
    const panel = await screen.findByTestId('ms-models-background-advanced');
    fireEvent.change(within(panel).getByLabelText('com_mindstone_confirmation'), {
      target: { value: 'enable advanced settings' },
    });
    fireEvent.change(decision(), { target: { value: 'no slash' } });
    const turnOn = within(panel).getByRole('button', { name: 'com_mindstone_turn_on_and_save' });
    expect(turnOn).toBeDisabled();
    expect(turnOn.getAttribute('aria-describedby')).toBeNull();
    expect(
      within(panel)
        .getByRole('button', { name: 'com_mindstone_cancel' })
        .getAttribute('aria-describedby'),
    ).toBeNull();
  });

  it("a 403 that names no background model (the Console's own) says Not changed, with no prompt", async () => {
    renderPage();
    await screen.findByTestId('ms-models-backgroundDecisionModel');
    refuseNext = { status: 403, data: { message: 'Forbidden' } };
    fireEvent.change(decision(), { target: { value: 'ollama/gemma' } });
    fireEvent.click(saveButton());
    await waitFor(() =>
      expect(screen.getByTestId('ms-models-background-result')).toHaveTextContent(
        'com_mindstone_not_changed Forbidden',
      ),
    );
    expect(screen.queryByTestId('ms-models-background-advanced')).toBeNull();

    // A gateway refusal that names some other setting can't be helped by the prompt either.
    refuseNext = {
      status: 403,
      data: {
        error: 'these settings need the advanced-settings permission',
        errors: [{ path: 'routing.pi.resumeCap.maxEntries', error: 'needs it' }],
      },
    };
    fireEvent.click(saveButton());
    await waitFor(() =>
      expect(screen.getByTestId('ms-models-background-result')).toHaveTextContent(
        'com_mindstone_not_changed these settings need the advanced-settings permission',
      ),
    );
    expect(screen.queryByTestId('ms-models-background-advanced')).toBeNull();
    expect(mockPost).not.toHaveBeenCalled();
  });

  it('clears a model without asking for advanced settings', async () => {
    store = {
      ...store,
      routing: {
        ...(store.routing as Json),
        backgroundDecisionModel: 'ollama/gemma',
        backgroundWriterModel: 'openai/gpt-x',
      },
    };
    renderPage();
    await screen.findByTestId('ms-models-backgroundDecisionModel');
    expect(decision().value).toBe('ollama/gemma');
    expect(writer().value).toBe('openai/gpt-x');

    fireEvent.change(writer(), { target: { value: '' } });
    fireEvent.click(saveButton());
    await waitFor(() =>
      expect(screen.getByTestId('ms-models-background-result')).toHaveTextContent(
        'com_mindstone_models_saved:com_mindstone_models_bg_writer',
      ),
    );
    expect(mockPatch).toHaveBeenCalledWith('/api/mindstone/admin/config/routing?ifMatch=e1', {
      backgroundWriterModel: null,
    });
    expect(mockPost).not.toHaveBeenCalled();
    expect(screen.queryByTestId('ms-models-background-advanced')).toBeNull();
    expect((store.routing as Json).backgroundWriterModel).toBeUndefined();
    expect((store.routing as Json).backgroundDecisionModel).toBe('ollama/gemma');
  });

  it('checks the provider/model shape and length before saving', async () => {
    renderPage();
    await screen.findByTestId('ms-models-backgroundDecisionModel');
    for (const bad of ['qwen3', 'ollama/', '/qwen3', 'oll ama/qwen3', 'ollama/qwen 3']) {
      fireEvent.change(decision(), { target: { value: bad } });
      expect([
        bad,
        screen.queryByTestId('ms-models-backgroundDecisionModel-problem')?.textContent,
      ]).toEqual([bad, 'com_mindstone_models_bg_shape:200']);
      expect(saveButton()).toBeDisabled();
      expect(decision()).toHaveAttribute('aria-invalid', 'true');
    }
    fireEvent.change(decision(), { target: { value: `ollama/${'q'.repeat(194)}` } });
    expect(screen.getByTestId('ms-models-backgroundDecisionModel-problem')).toHaveTextContent(
      'com_mindstone_models_bg_too_long:200',
    );
    expect(saveButton()).toBeDisabled();
    // Exactly 200 characters is accepted.
    fireEvent.change(decision(), { target: { value: `ollama/${'q'.repeat(193)}` } });
    expect(screen.queryByTestId('ms-models-backgroundDecisionModel-problem')).toBeNull();
    expect(saveButton()).toBeEnabled();
    // A pasted line break is dropped: the value stays on one line.
    fireEvent.change(writer(), { target: { value: 'ollama/qwen3\nsecond' } });
    expect(writer().value).toBe('ollama/qwen3second');
    expect(mockPatch).not.toHaveBeenCalled();
  });

  it("shows the gateway's reason when it refuses a value for another reason", async () => {
    refuseNext = {
      status: 422,
      data: {
        error: "the change doesn't validate",
        errors: [
          { error: 'routing.backgroundDecisionModel must be a model named as provider/model' },
        ],
      },
    };
    renderPage();
    await screen.findByTestId('ms-models-backgroundDecisionModel');
    fireEvent.change(decision(), { target: { value: 'ollama/qwen3' } });
    fireEvent.click(saveButton());
    await waitFor(() =>
      expect(screen.getByTestId('ms-models-background-result')).toHaveTextContent(
        "com_mindstone_models_not_saved the change doesn't validate: routing.backgroundDecisionModel must be a model named as provider/model",
      ),
    );
    expect(screen.queryByTestId('ms-models-background-advanced')).toBeNull();
  });

  it('a grant that fails keeps the prompt, says why, and saves nothing', async () => {
    renderPage();
    await screen.findByTestId('ms-models-backgroundDecisionModel');
    fireEvent.change(decision(), { target: { value: 'ollama/qwen3' } });
    fireEvent.click(saveButton());
    const panel = await screen.findByTestId('ms-models-background-advanced');
    mockPost.mockImplementationOnce(async () => {
      throw {
        response: { status: 403, data: { error: 'advanced settings are off\u202E on this host' } },
      };
    });
    fireEvent.change(within(panel).getByLabelText('com_mindstone_confirmation'), {
      target: { value: 'enable advanced settings' },
    });
    fireEvent.click(within(panel).getByRole('button', { name: 'com_mindstone_turn_on_and_save' }));
    // The gateway's words, with a hidden character shown, as everywhere else on the page.
    expect(await within(panel).findByRole('alert')).toHaveTextContent(
      'advanced settings are off\\u{202E} on this host',
    );
    expect(mockPatch).toHaveBeenCalledTimes(1);
    expect((store.routing as Json).backgroundDecisionModel).toBeUndefined();
  });

  it('a refused advanced-only setting elsewhere still points at the banner, not the inline prompt', async () => {
    renderPage();
    await screen.findByTestId('ms-models-default-select');
    refuseNext = {
      status: 403,
      data: { error: 'these settings need the advanced-settings permission' },
    };
    fireEvent.change(screen.getByTestId('ms-models-default-select'), {
      target: { value: 'ollama/llava' },
    });
    fireEvent.click(screen.getByTestId('ms-models-default-save'));
    await waitFor(() =>
      expect(screen.getByTestId('ms-models-default-result')).toHaveTextContent(
        'com_mindstone_models_needs_unlock',
      ),
    );
    expect(screen.queryByTestId('ms-models-background-advanced')).toBeNull();
  });
});

describe('Models page: available models and the default for new agents (MindStone-Agent #534)', () => {
  const optionsOf = (testId: string) =>
    within(screen.getByTestId(testId))
      .getAllByRole('option')
      .map((option) => (option as HTMLOptionElement).value);
  const box = (id: string) => screen.getByTestId(`ms-models-available-${id}`) as HTMLInputElement;

  it('allows every model by default, with nothing to save', async () => {
    renderPage();
    const every = (await screen.findByTestId('ms-models-available-every')) as HTMLInputElement;
    expect(every.checked).toBe(true);
    expect(screen.queryByTestId('ms-models-available-list')).toBeNull();
    expect(screen.getByTestId('ms-models-available-save')).toBeDisabled();
  });

  it('saves a chosen list, and the default model then offers only the models on it', async () => {
    renderPage();
    fireEvent.click(await screen.findByTestId('ms-models-available-chosen'));
    // It starts from every model the providers offer, all checked; a model from a provider with no key isn't one.
    expect(
      within(screen.getByTestId('ms-models-available-list'))
        .getAllByRole('checkbox')
        .map((el) => [el.getAttribute('data-testid'), (el as HTMLInputElement).checked]),
    ).toEqual([
      ['ms-models-available-ollama/qwen3', true],
      ['ms-models-available-ollama/llava', true],
      ['ms-models-available-ollama/gemma', true],
    ]);
    fireEvent.click(box('ollama/llava'));
    fireEvent.click(box('ollama/gemma'));
    fireEvent.click(screen.getByTestId('ms-models-available-save'));
    await waitFor(() => expect(mockPatch).toHaveBeenCalledTimes(1));
    expect(mockPatch).toHaveBeenCalledWith('/api/mindstone/admin/config/routing?ifMatch=e1', {
      availableModels: ['ollama/qwen3'],
    });
    expect((store.routing as Json).availableModels).toEqual(['ollama/qwen3']);
    await waitFor(() =>
      expect(screen.getByTestId('ms-models-available-result')).toHaveTextContent(
        'com_mindstone_models_saved:com_mindstone_models_available',
      ),
    );
    await waitFor(() =>
      expect(optionsOf('ms-models-default-select')).toEqual(['', 'ollama/qwen3']),
    );
    expect(screen.queryByTestId('ms-models-default-not-available')).toBeNull();
  });

  it('lists only available models for the default, and flags a stored default outside the list', async () => {
    store = {
      ...store,
      routing: { defaultModel: 'ollama/qwen3', availableModels: ['ollama/llava'] },
    };
    renderPage();
    const select = (await screen.findByTestId('ms-models-default-select')) as HTMLSelectElement;
    // The stored default stays shown (it keeps working), labeled as outside the list; gemma isn't offered.
    expect(optionsOf('ms-models-default-select')).toEqual(['', 'ollama/qwen3', 'ollama/llava']);
    expect(select.value).toBe('ollama/qwen3');
    expect(within(select).getAllByRole('option')[1]).toHaveTextContent(
      'com_mindstone_models_not_available:ollama/qwen3',
    );
    expect(screen.getByTestId('ms-models-default-not-available')).toHaveTextContent(
      'com_mindstone_models_default_not_available:ollama/qwen3',
    );
    expect(screen.getByTestId('ms-models-default-save')).toBeDisabled();
    fireEvent.change(select, { target: { value: 'ollama/llava' } });
    fireEvent.click(screen.getByTestId('ms-models-default-save'));
    await waitFor(() => expect((store.routing as Json).defaultModel).toBe('ollama/llava'));
    await waitFor(() => expect(screen.queryByTestId('ms-models-default-not-available')).toBeNull());
    expect(optionsOf('ms-models-default-select')).toEqual(['', 'ollama/llava']);
  });

  it('offers the default from the saved list, not from unsaved changes to it', async () => {
    renderPage();
    fireEvent.click(await screen.findByTestId('ms-models-available-chosen'));
    fireEvent.click(box('ollama/gemma'));
    // The gateway checks a default against the list it holds, so the select follows that list.
    expect(optionsOf('ms-models-default-select')).toEqual([
      '',
      'ollama/qwen3',
      'ollama/llava',
      'ollama/gemma',
    ]);
  });

  it('refuses an empty list before sending it, since the gateway would', async () => {
    renderPage();
    fireEvent.click(await screen.findByTestId('ms-models-available-chosen'));
    ['ollama/qwen3', 'ollama/llava', 'ollama/gemma'].forEach((id) => fireEvent.click(box(id)));
    expect(screen.getByTestId('ms-models-available-problem')).toHaveTextContent(
      'com_mindstone_models_available_empty',
    );
    expect(screen.getByTestId('ms-models-available-save')).toBeDisabled();
    fireEvent.click(box('ollama/gemma'));
    expect(screen.queryByTestId('ms-models-available-problem')).toBeNull();
    expect(screen.getByTestId('ms-models-available-save')).toBeEnabled();
  });

  it('goes back to every model by removing the list', async () => {
    store = {
      ...store,
      routing: { defaultModel: 'ollama/qwen3', availableModels: ['ollama/qwen3'] },
    };
    renderPage();
    expect(
      ((await screen.findByTestId('ms-models-available-chosen')) as HTMLInputElement).checked,
    ).toBe(true);
    fireEvent.click(screen.getByTestId('ms-models-available-every'));
    fireEvent.click(screen.getByTestId('ms-models-available-save'));
    await waitFor(() => expect(mockPatch).toHaveBeenCalledTimes(1));
    expect(mockPatch.mock.calls[0][1]).toEqual({ availableModels: null });
    expect(store.routing).not.toHaveProperty('availableModels');
    await waitFor(() =>
      expect(optionsOf('ms-models-default-select')).toEqual([
        '',
        'ollama/qwen3',
        'ollama/llava',
        'ollama/gemma',
      ]),
    );
  });

  it('keeps a listed model the providers no longer offer, and says so', async () => {
    store = {
      ...store,
      routing: { defaultModel: 'ollama/qwen3', availableModels: ['ollama/qwen3', 'gone/model'] },
    };
    renderPage();
    expect(
      (await screen.findByTestId('ms-models-available-gone/model')).parentElement,
    ).toHaveTextContent('com_mindstone_models_not_listed:gone/model');
    expect(box('gone/model').checked).toBe(true);
    fireEvent.click(box('ollama/llava'));
    fireEvent.click(screen.getByTestId('ms-models-available-save'));
    await waitFor(() => expect(mockPatch).toHaveBeenCalledTimes(1));
    expect(mockPatch.mock.calls[0][1]).toEqual({
      availableModels: ['ollama/qwen3', 'gone/model', 'ollama/llava'],
    });
  });

  it('treats the same models in another order as no change', async () => {
    store = {
      ...store,
      routing: { defaultModel: 'ollama/qwen3', availableModels: ['ollama/llava', 'ollama/qwen3'] },
    };
    renderPage();
    await screen.findByTestId('ms-models-available-list');
    fireEvent.click(box('ollama/llava'));
    fireEvent.click(box('ollama/llava'));
    expect(screen.getByTestId('ms-models-available-save')).toBeDisabled();
  });

  it('names the agents that use the default model, by the names the model menu shows', async () => {
    store = {
      ...store,
      agents: {
        default: { id: 'default' },
        research: { id: 'research', defaultModel: 'ollama/gemma' },
        // Setup's placeholder: an agent alias, not a model, so the agent answers on the default.
        writer: { id: 'writer', defaultModel: 'mindstone/default' },
        // An id that names no agent is a model id (the mock provider's look like this): its own model.
        mocked: { id: 'mocked', defaultModel: 'mindstone/echo' },
        blank: { id: 'blank', defaultModel: '' },
      },
    };
    statusAgents = [
      { agentId: 'default', name: 'MindStone Agent' },
      { agentId: 'research', name: 'Researcher' },
      { agentId: 'writer', name: 'Writer' },
      { agentId: 'mocked', name: 'Mocked' },
      { agentId: 'blank' },
    ];
    renderPage();
    await waitFor(() =>
      expect(screen.getByTestId('ms-models-default-followers')).toHaveTextContent(
        'com_mindstone_models_default_followers:MindStone, Writer, MindStone (blank)',
      ),
    );
  });

  it('counts an alias of the routing default agent as following the default', async () => {
    // The routing default agent isn't a configured agent here, so only that rule makes it an alias.
    store = {
      routing: { defaultModel: 'ollama/qwen3', defaultAgentId: 'main' },
      agents: {
        helper: { id: 'helper', defaultModel: 'mindstone/main' },
        solo: { id: 'solo', defaultModel: 'ollama/gemma' },
      },
    };
    statusAgents = [
      { agentId: 'helper', name: 'Helper' },
      { agentId: 'solo', name: 'Solo' },
    ];
    renderPage();
    await waitFor(() =>
      expect(screen.getByTestId('ms-models-default-followers')).toHaveTextContent(
        'com_mindstone_models_default_followers:Helper',
      ),
    );
  });

  it('counts an alias of another configured agent as following the default', async () => {
    // No routing default agent and not "default": only the configured-agent rule makes it an alias.
    store = {
      routing: { defaultModel: 'ollama/qwen3' },
      agents: {
        default: { id: 'default' },
        sibling: { id: 'sibling' },
        helper: { id: 'helper', defaultModel: 'mindstone/sibling' },
        solo: { id: 'solo', defaultModel: 'ollama/gemma' },
      },
    };
    statusAgents = [
      { agentId: 'default', name: 'MindStone Agent' },
      { agentId: 'sibling', name: 'Sibling' },
      { agentId: 'helper', name: 'Helper' },
      { agentId: 'solo', name: 'Solo' },
    ];
    renderPage();
    await waitFor(() =>
      expect(screen.getByTestId('ms-models-default-followers')).toHaveTextContent(
        'com_mindstone_models_default_followers:MindStone, Sibling, Helper',
      ),
    );
  });

  it('says no default is set when agents have nothing to follow', async () => {
    store = { ...store, routing: { mode: 'pi-session' } };
    renderPage();
    await waitFor(() =>
      expect(screen.getByTestId('ms-models-default-followers')).toHaveTextContent(
        'com_mindstone_models_default_unset_followers:MindStone',
      ),
    );
    expect(screen.getByTestId('ms-models-default-followers')).not.toHaveTextContent(
      'com_mindstone_models_default_followers:',
    );
    // The agent's own line agrees: it follows a default that isn't set.
    expect(screen.getByTestId('ms-models-agent-line-default')).toHaveTextContent(
      'com_mindstone_models_agent_line:MindStone|com_mindstone_models_agent_uses_unset_default',
    );
  });

  it('says when every agent has a model of its own', async () => {
    store = {
      ...store,
      agents: {
        default: { id: 'default', defaultModel: 'ollama/llava' },
        research: { id: 'research', defaultModel: 'ollama/gemma' },
      },
    };
    renderPage();
    await waitFor(() =>
      expect(screen.getByTestId('ms-models-default-followers')).toHaveTextContent(
        'com_mindstone_models_default_no_followers',
      ),
    );
  });

  it("names agents by id when their names can't be read", async () => {
    statusAgents = new Error('status unreachable');
    store = { ...store, agents: { ...(store.agents as Json), writer: { id: 'writer' } } };
    renderPage();
    await screen.findByTestId('ms-models-default-select');
    await waitFor(() =>
      expect(screen.getByTestId('ms-models-default-followers')).toHaveTextContent(
        'com_mindstone_models_default_followers:MindStone, MindStone (writer)',
      ),
    );
  });

  it('a list save puts an unsaved default the new list leaves out back to the saved default', async () => {
    renderPage();
    const select = (await screen.findByTestId('ms-models-default-select')) as HTMLSelectElement;
    // An unsaved default in one card, then a list without it saved in the other.
    fireEvent.change(select, { target: { value: 'ollama/gemma' } });
    fireEvent.click(screen.getByTestId('ms-models-available-chosen'));
    fireEvent.click(box('ollama/gemma'));
    fireEvent.click(screen.getByTestId('ms-models-available-save'));
    await waitFor(() =>
      expect((store.routing as Json).availableModels).toEqual(['ollama/qwen3', 'ollama/llava']),
    );
    await waitFor(() =>
      expect((screen.getByTestId('ms-models-default-select') as HTMLSelectElement).value).toBe(
        'ollama/qwen3',
      ),
    );
    expect(screen.getByTestId('ms-models-default-save')).toBeDisabled();
    fireEvent.click(screen.getByTestId('ms-models-default-save'));
    expect(mockPatch).toHaveBeenCalledTimes(1);
    expect((store.routing as Json).defaultModel).toBe('ollama/qwen3');
  });

  it('a list save resets an unsaved default from the list the gateway saved, not from the checklist', async () => {
    renderPage();
    const select = (await screen.findByTestId('ms-models-default-select')) as HTMLSelectElement;
    fireEvent.change(select, { target: { value: 'ollama/gemma' } });
    fireEvent.click(screen.getByTestId('ms-models-available-chosen'));
    fireEvent.click(box('ollama/llava'));
    // The checklist keeps gemma, but another save lands first and the gateway holds a list without it.
    const real = mockPatch.getMockImplementation() as typeof mockPatch;
    mockPatch.mockImplementationOnce(async (url: string, patch: Json) => {
      const answer = await real(url, patch);
      store = {
        ...store,
        routing: { ...(store.routing as Json), availableModels: ['ollama/qwen3'] },
      };
      return answer;
    });
    fireEvent.click(screen.getByTestId('ms-models-available-save'));
    await waitFor(() =>
      expect(optionsOf('ms-models-default-select')).toEqual(['', 'ollama/qwen3']),
    );
    expect((screen.getByTestId('ms-models-default-select') as HTMLSelectElement).value).toBe(
      'ollama/qwen3',
    );
  });

  it('keeps an unsaved default the saved list leaves out from being saved, when the list changed elsewhere', async () => {
    renderPage();
    const select = (await screen.findByTestId('ms-models-default-select')) as HTMLSelectElement;
    fireEvent.change(select, { target: { value: 'ollama/gemma' } });
    expect(screen.getByTestId('ms-models-default-save')).toBeEnabled();
    // Another Admin saves a list without gemma; this page reads it back on its next save (vision).
    store = {
      ...store,
      routing: { ...(store.routing as Json), availableModels: ['ollama/qwen3', 'ollama/llava'] },
    };
    fireEvent.change(screen.getByTestId('ms-models-vision-select'), {
      target: { value: 'ollama/llava' },
    });
    fireEvent.click(screen.getByTestId('ms-models-vision-save'));
    await waitFor(() =>
      expect(optionsOf('ms-models-default-select')).toEqual(['', 'ollama/qwen3', 'ollama/llava']),
    );
    await waitFor(() => expect(screen.getByTestId('ms-models-default-save')).toBeDisabled());
    fireEvent.click(screen.getByTestId('ms-models-default-save'));
    expect(mockPatch).toHaveBeenCalledTimes(1);
    expect((store.routing as Json).defaultModel).toBe('ollama/qwen3');
  });

  it("shows each agent's own model, or that it uses the default, and flags one outside the list", async () => {
    store = {
      ...store,
      routing: { defaultModel: 'ollama/qwen3', availableModels: ['ollama/qwen3', 'ollama/llava'] },
      agents: {
        default: { id: 'default' },
        research: { id: 'research', defaultModel: 'ollama/gemma' },
        writer: { id: 'writer', defaultModel: 'ollama/llava' },
      },
    };
    statusAgents = [
      { agentId: 'default', name: 'MindStone Agent' },
      { agentId: 'research', name: 'Researcher' },
      { agentId: 'writer', name: 'Writer' },
    ];
    renderPage();
    await waitFor(() =>
      expect(screen.getByTestId('ms-models-agent-line-research')).toHaveTextContent(
        'com_mindstone_models_agent_line:Researcher|ollama/gemma',
      ),
    );
    expect(screen.getByTestId('ms-models-agent-line-default')).toHaveTextContent(
      'com_mindstone_models_agent_line:MindStone|com_mindstone_models_agent_uses_default',
    );
    expect(screen.getByTestId('ms-models-agent-line-writer')).toHaveTextContent(
      'com_mindstone_models_agent_line:Writer|ollama/llava',
    );
    expect(screen.getByTestId('ms-models-agent-outside-research')).toHaveTextContent(
      'com_mindstone_models_agent_outside_list',
    );
    expect(screen.queryByTestId('ms-models-agent-outside-writer')).toBeNull();
    expect(screen.queryByTestId('ms-models-agent-outside-default')).toBeNull();
  });

  it('flags no agent while every model is available', async () => {
    renderPage();
    await waitFor(() =>
      expect(screen.getByTestId('ms-models-agent-line-research')).toHaveTextContent(
        'com_mindstone_models_agent_line:Researcher|ollama/gemma',
      ),
    );
    expect(screen.queryByTestId('ms-models-agent-outside-research')).toBeNull();
  });

  it('says why Save is offered for a saved list the gateway cannot read', async () => {
    store = { ...store, routing: { defaultModel: 'ollama/qwen3', availableModels: [] } };
    renderPage();
    expect(await screen.findByTestId('ms-models-available-note')).toHaveTextContent(
      'com_mindstone_models_available_unreadable',
    );
    expect((screen.getByTestId('ms-models-available-every') as HTMLInputElement).checked).toBe(
      true,
    );
    expect(screen.getByTestId('ms-models-available-save')).toBeEnabled();
  });

  it('says why Save is offered for a saved list that names a model twice', async () => {
    store = {
      ...store,
      routing: { defaultModel: 'ollama/qwen3', availableModels: ['ollama/qwen3', 'ollama/qwen3'] },
    };
    renderPage();
    expect(await screen.findByTestId('ms-models-available-note')).toHaveTextContent(
      'com_mindstone_models_available_duplicates',
    );
    expect(screen.getByTestId('ms-models-available-save')).toBeEnabled();
    fireEvent.click(screen.getByTestId('ms-models-available-save'));
    await waitFor(() => expect(mockPatch).toHaveBeenCalledTimes(1));
    expect(mockPatch.mock.calls[0][1]).toEqual({ availableModels: ['ollama/qwen3'] });
    await waitFor(() => expect(screen.queryByTestId('ms-models-available-note')).toBeNull());
  });

  it('refuses a list over the gateway limit before sending it', async () => {
    const saved = MODELS.models;
    MODELS.models = [
      ...saved,
      ...Array.from({ length: 500 }, (_, i) => ({ id: `ollama/m${i}`, provider: 'ollama' })),
    ] as typeof saved;
    try {
      renderPage();
      fireEvent.click(await screen.findByTestId('ms-models-available-chosen'));
      expect(screen.getByTestId('ms-models-available-problem')).toHaveTextContent(
        'com_mindstone_models_available_too_many:500',
      );
      expect(screen.getByTestId('ms-models-available-save')).toBeDisabled();
      fireEvent.click(box('ollama/qwen3'));
      fireEvent.click(box('ollama/llava'));
      fireEvent.click(box('ollama/gemma'));
      expect(screen.queryByTestId('ms-models-available-problem')).toBeNull();
      expect(screen.getByTestId('ms-models-available-save')).toBeEnabled();
    } finally {
      MODELS.models = saved;
    }
  });

  it('shows no link to the Agents page while the MindStone section has no such page', async () => {
    // The section lists the Agents page since console #233; take it out for this test, as a Console without it.
    const pages = MINDSTONE_PAGES as Array<(typeof MINDSTONE_PAGES)[number]>;
    const at = pages.findIndex((page) => page.to === '/mindstone/agents');
    const removed = at >= 0 ? pages.splice(at, 1) : [];
    try {
      renderPage();
      await screen.findByTestId('ms-models-each-agent');
      expect(screen.queryByTestId('ms-models-agents-link')).toBeNull();
    } finally {
      pages.splice(at, 0, ...removed);
    }
  });

  it('links to the Agents page, which the MindStone section lists', async () => {
    expect(MINDSTONE_PAGES.some((page) => page.to === '/mindstone/agents')).toBe(true);
    renderPage();
    const link = await screen.findByTestId('ms-models-agents-link');
    expect(link).toHaveAttribute('href', '/mindstone/agents');
    expect(link).toHaveTextContent('com_mindstone_models_agents_link');
  });

  it('offers the default only from listed models whose provider has a key', async () => {
    // A list may name a model of a provider with no key; agents can't use it, so neither can the default.
    store = {
      ...store,
      routing: { defaultModel: 'ollama/qwen3', availableModels: ['ollama/qwen3', 'openai/gpt-x'] },
    };
    renderPage();
    await screen.findByTestId('ms-models-default-select');
    expect(optionsOf('ms-models-default-select')).toEqual(['', 'ollama/qwen3']);
  });
});

describe("Models page: providers and each provider's models (MindStone-Agent #534)", () => {
  type Listing = { providers: Json[]; models: Json[] };
  /** Two providers with a key and names, one with a key and no name, and one with no key. */
  const TWO: Listing = {
    providers: [
      { id: 'ollama', name: 'Ollama', configured: true },
      { id: 'anthropic', name: 'Anthropic', configured: true },
      { id: 'openai', name: 'OpenAI', configured: false },
      { id: 'local', configured: true },
    ],
    models: [
      { id: 'ollama/qwen3', provider: 'ollama' },
      { id: 'anthropic/claude-x', provider: 'anthropic' },
      { id: 'ollama/llava', provider: 'ollama', input: ['text', 'image'] },
      { id: 'openai/gpt-x', provider: 'openai' },
      { id: 'local/tiny', provider: 'local' },
    ],
  };
  async function withListing(listing: Listing, run: () => Promise<void>) {
    const saved = { providers: MODELS.providers, models: MODELS.models };
    Object.assign(MODELS, listing);
    try {
      await run();
    } finally {
      Object.assign(MODELS, saved);
    }
  }
  const groupIds = (container: HTMLElement, prefix: string) =>
    [...container.querySelectorAll(`[data-testid^="${prefix}"]`)].map((el) =>
      el.getAttribute('data-testid'),
    );

  it('always links to the Providers page, with models to use', async () => {
    renderPage();
    const link = await screen.findByTestId('ms-models-providers-link');
    expect(link).toHaveAttribute('href', '/mindstone/providers');
    expect(link).toHaveTextContent('com_mindstone_models_providers_link');
    expect(screen.queryByTestId('ms-models-none')).toBeNull();
  });

  it('links to the Providers page and keeps the no-models line when no provider has a key', async () => {
    await withListing(
      { providers: [{ id: 'openai', configured: false }], models: [] },
      async () => {
        renderPage();
        expect(await screen.findByTestId('ms-models-none')).toHaveTextContent(
          'com_mindstone_models_no_models',
        );
        expect(screen.getByTestId('ms-models-providers-link')).toHaveAttribute(
          'href',
          '/mindstone/providers',
        );
      },
    );
  });

  it('with every model, lists what agents can choose, one closed group per provider by name', async () => {
    await withListing(TWO, async () => {
      renderPage();
      const list = await screen.findByTestId('ms-models-available-every-list');
      expect(groupIds(list, 'ms-models-available-group-')).toEqual([
        'ms-models-available-group-ollama',
        'ms-models-available-group-anthropic',
        'ms-models-available-group-local',
      ]);
      const ollama = screen.getByTestId('ms-models-available-group-ollama') as HTMLDetailsElement;
      expect(ollama.tagName).toBe('DETAILS');
      expect(ollama.open).toBe(false);
      expect(ollama.querySelector('summary')).toHaveTextContent(
        'com_mindstone_models_available_group:Ollama|2',
      );
      expect(groupIds(ollama, 'ms-models-available-every-')).toEqual([
        'ms-models-available-every-ollama/qwen3',
        'ms-models-available-every-ollama/llava',
      ]);
      expect(
        screen.getByTestId('ms-models-available-group-anthropic').querySelector('summary'),
      ).toHaveTextContent('com_mindstone_models_available_group:Anthropic|1');
      // A provider the listing gives no name is shown by its id.
      expect(
        screen.getByTestId('ms-models-available-group-local').querySelector('summary'),
      ).toHaveTextContent('com_mindstone_models_available_group:local|1');
      // A provider with no key offers agents nothing.
      expect(screen.queryByTestId('ms-models-available-group-openai')).toBeNull();
      expect(screen.queryByTestId('ms-models-available-every-openai/gpt-x')).toBeNull();
      expect(screen.queryByTestId('ms-models-available-list')).toBeNull();
    });
  });

  it('groups the checklist the same way, by provider name, with a listed model no provider offers under its own part', async () => {
    store = {
      ...store,
      routing: {
        defaultModel: 'ollama/qwen3',
        availableModels: ['ollama/qwen3', 'anthropic/claude-x', 'gone/model'],
      },
    };
    await withListing(TWO, async () => {
      renderPage();
      const list = await screen.findByTestId('ms-models-available-list');
      expect(screen.queryByTestId('ms-models-available-every-list')).toBeNull();
      expect(groupIds(list, 'ms-models-available-checkgroup-')).toEqual([
        'ms-models-available-checkgroup-ollama',
        'ms-models-available-checkgroup-anthropic',
        'ms-models-available-checkgroup-local',
        'ms-models-available-checkgroup-gone',
      ]);
      const ollama = within(list).getByRole('group', { name: 'Ollama' });
      expect(
        within(ollama)
          .getAllByRole('checkbox')
          .map((el) => [el.getAttribute('data-testid'), (el as HTMLInputElement).checked]),
      ).toEqual([
        ['ms-models-available-ollama/qwen3', true],
        ['ms-models-available-ollama/llava', false],
      ]);
      expect(
        within(within(list).getByRole('group', { name: 'Anthropic' }))
          .getAllByRole('checkbox')
          .map((el) => el.getAttribute('data-testid')),
      ).toEqual(['ms-models-available-anthropic/claude-x']);
      expect(
        within(within(list).getByRole('group', { name: 'local' }))
          .getAllByRole('checkbox')
          .map((el) => el.getAttribute('data-testid')),
      ).toEqual(['ms-models-available-local/tiny']);
      const gone = within(list).getByRole('group', { name: 'gone' });
      expect(within(gone).getByRole('checkbox')).toBeChecked();
      expect(gone).toHaveTextContent('com_mindstone_models_not_listed:gone/model');
    });
  });

  it('names the model new agents start on when the stored default is outside the list', async () => {
    store = {
      ...store,
      routing: { defaultModel: 'ollama/qwen3', availableModels: ['ollama/llava', 'ollama/gemma'] },
    };
    renderPage();
    // As the gateway's defaultModelForNew: the first available model, in listing order.
    expect(await screen.findByTestId('ms-models-default-new-agents')).toHaveTextContent(
      'com_mindstone_models_default_new_agents:ollama/llava',
    );
    expect(screen.getByTestId('ms-models-default-not-available')).toBeInTheDocument();
  });

  it('names the model new agents start on when no default is set, or its provider has no key, and says nothing when they start on it', async () => {
    store = { ...store, routing: {} };
    const first = renderPage();
    expect(await screen.findByTestId('ms-models-default-new-agents')).toHaveTextContent(
      'com_mindstone_models_default_new_agents:ollama/qwen3',
    );
    first.unmount();

    store = { ...store, routing: { defaultModel: 'openai/gpt-x' } };
    const second = renderPage();
    expect(await screen.findByTestId('ms-models-default-new-agents')).toHaveTextContent(
      'com_mindstone_models_default_new_agents:ollama/qwen3',
    );
    second.unmount();

    store = { ...store, routing: { defaultModel: 'ollama/gemma' } };
    renderPage();
    await screen.findByTestId('ms-models-default-select');
    expect(screen.queryByTestId('ms-models-default-new-agents')).toBeNull();
  });
});
