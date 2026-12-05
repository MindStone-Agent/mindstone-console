/**
 * The Models page (MindStone-Agent #297) against a small stand-in for the
 * gateway: GET config returns what is stored, PATCH config/<section> merges
 * the patch the way the gateway does (RFC 7396: null removes a key) and says
 * what changed. Each control is set, saved, and then read back from the store.
 */
import { MemoryRouter } from 'react-router-dom';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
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
  throw new Error(`unexpected GET ${url}`);
});
const mockPatch = jest.fn(async (url: string, patch: Json) => {
  if (refuseNext) {
    const refusal = refuseNext;
    refuseNext = null;
    throw { response: refusal };
  }
  const section = /config\/([A-Za-z]+)/.exec(url)?.[1] as string;
  const before = store[section];
  const after = merge(before, patch);
  store = { ...store, [section]: after };
  etagCount += 1;
  return { ok: true, changed: changed(section, before, after), restartRequired: false };
});
jest.mock('librechat-data-provider', () => ({
  ...jest.requireActual('librechat-data-provider'),
  request: {
    get: (url: string) => mockGet(url),
    patch: (url: string, body: Json) => mockPatch(url, body),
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

  it("sets an agent's own model, and puts another back on the default", async () => {
    renderPage();
    const research = (await screen.findByTestId('ms-models-agent-research')) as HTMLSelectElement;
    const main = screen.getByTestId('ms-models-agent-default') as HTMLSelectElement;
    expect(research.value).toBe('ollama/gemma');
    expect(main.value).toBe('');
    expect(within(main).getAllByRole('option')[0]).toHaveTextContent(
      'com_mindstone_models_use_default:ollama/qwen3',
    );

    fireEvent.change(main, { target: { value: 'ollama/llava' } });
    fireEvent.change(research, { target: { value: '' } });
    fireEvent.click(screen.getByTestId('ms-models-agents-save'));
    await waitFor(() => expect(mockPatch).toHaveBeenCalledTimes(1));
    expect(mockPatch).toHaveBeenCalledWith('/api/mindstone/admin/config/agents?ifMatch=e1', {
      default: { defaultModel: 'ollama/llava' },
      research: { defaultModel: null },
    });
    expect(store.agents).toEqual({
      default: { id: 'default', defaultModel: 'ollama/llava' },
      research: { id: 'research' },
    });
    await waitFor(() =>
      expect((screen.getByTestId('ms-models-agent-default') as HTMLSelectElement).value).toBe(
        'ollama/llava',
      ),
    );
    expect((screen.getByTestId('ms-models-agent-research') as HTMLSelectElement).value).toBe('');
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

  it('reads the models, config and permissions once on opening', async () => {
    renderPage();
    await screen.findByTestId('ms-models-default-select');
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(mockGet).toHaveBeenCalledTimes(3);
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
