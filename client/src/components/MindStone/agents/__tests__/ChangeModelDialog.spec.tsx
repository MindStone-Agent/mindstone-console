/**
 * Change model (MindStone-Agent #534 §3.4, Q21, J28 N4 and N4b): the models the options offer, the
 * smaller-window warning only when both sizes are known and the new one is smaller, one PATCH of
 * `{ model, confirmModelChange: true }` with the agent's etag, and each refusal's sentence. Stubs
 * follow #683's API reference at 28a4ffbe (test/agentsFixtures).
 */
import { act, fireEvent, screen, waitFor } from '@testing-library/react';
import type { AgentView } from '../types';
import {
  adminAgent,
  adminOptions,
  MODEL_LOCKED_TEXT,
  MODEL_NOT_ALLOWED_TEXT,
  refusalBody,
} from 'test/agentsFixtures';
import { renderWithQueryClient } from 'test/queryClient';
import { refusal, stubRequests } from 'test/agentsSpec';
import ChangeModelDialog from '../ChangeModelDialog';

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
const ifMatch = (etag: string) => `?ifMatch=${encodeURIComponent(etag)}`;
/** Research bot runs on Qwen3 14B (63 pages); the options also offer GPT-5 mini (615) and LLaVA (no size). */
const AGENT = adminAgent();
const PATCH = `PATCH ${ADMIN}/research_bot${ifMatch(AGENT.etag)}`;
const SMALL = {
  id: 'ollama/tiny:1b',
  provider: 'ollama',
  name: 'Tiny 1B',
  pages: 12,
  readsImages: false,
};
const SAME = {
  id: 'ollama/twin:14b',
  provider: 'ollama',
  name: 'Twin 14B',
  pages: 63,
  readsImages: false,
};
const OPTIONS = adminOptions({ models: [...adminOptions().models, SMALL, SAME] });
const PICK_REASON = 'Choose a model other than the one it has now.';

function serve(answers: Record<string, unknown> = {}) {
  mockStub = stubRequests({
    [`GET ${ADMIN}/options`]: OPTIONS,
    [PATCH]: { ok: true, agent: adminAgent({ model: { ...AGENT.model, id: SMALL.id } }) },
    ...answers,
  });
}

async function open(agent: AgentView = AGENT) {
  const onClose = jest.fn();
  const onChanged = jest.fn();
  const onReload = jest.fn();
  const view = renderWithQueryClient(
    <ChangeModelDialog agent={agent} onClose={onClose} onChanged={onChanged} onReload={onReload} />,
  );
  await screen.findByTestId('ms-agent-change-model-list');
  return { ...view, onClose, onChanged, onReload };
}

const pick = (id: string) =>
  fireEvent.click(
    screen.getByTestId(`ms-agent-change-model-option-${id}`).querySelector('input') as HTMLElement,
  );
const patches = () => mockStub.calls.filter((call) => call.method === 'PATCH');
const warning = () => screen.queryByTestId('ms-agent-change-model-warning');

function describedText(element: Element): string {
  return (element.getAttribute('aria-describedby') ?? '')
    .split(' ')
    .filter(Boolean)
    .map((id) => document.getElementById(id)?.textContent ?? '')
    .join(' ')
    .trim();
}

function expectDisabledReasons() {
  const dialog = screen.getByTestId('ms-agent-change-model-dialog');
  const disabled = Array.from(dialog.querySelectorAll('button:disabled, input:disabled'));
  expect(disabled.length).toBeGreaterThan(0);
  for (const control of disabled) {
    expect([control.getAttribute('data-testid'), describedText(control)]).toEqual([
      control.getAttribute('data-testid'),
      expect.stringMatching(/\S/),
    ]);
  }
}

beforeEach(() => serve());

describe('ChangeModelDialog', () => {
  it('starts on the agent model and lists every model the options offer', async () => {
    await open();
    expect(screen.getByRole('dialog')).toHaveAccessibleName('Change model for Research bot');
    expect(screen.getByTestId('ms-agent-change-model-now').textContent).toBe(
      'Now: ollama/qwen3:14b, about 63 pages',
    );
    const radios = screen.getAllByRole('radio') as HTMLInputElement[];
    expect(radios.map((radio) => radio.value)).toEqual(OPTIONS.models.map((model) => model.id));
    expect(radios.filter((radio) => radio.checked).map((radio) => radio.value)).toEqual([
      'ollama/qwen3:14b',
    ]);
  });

  it('warns when the new model is smaller, not when it is larger or the same', async () => {
    await open();
    pick(SMALL.id);
    expect(warning()?.textContent).toBe(
      "Tiny 1B holds about 12 pages of conversation, fewer than the 63 pages Research bot's current model holds, so in long conversations Research bot loses track of the earliest parts sooner.",
    );
    expect(describedText(screen.getByTestId('ms-agent-change-model-confirm'))).toBe(
      warning()?.textContent,
    );
    pick('openai/gpt-5-mini');
    expect(warning()).toBeNull();
    pick(SAME.id);
    expect(warning()).toBeNull();
    pick('ollama/qwen3:14b');
    expect(warning()).toBeNull();
  });

  it('no warning when either size is unknown', async () => {
    const first = await open();
    // The new model's size is unknown (LLaVA has no pages).
    pick('ollama/llava:7b');
    expect(warning()).toBeNull();
    first.unmount();
    // The agent's own size is unknown.
    await open(adminAgent({ model: { ...AGENT.model, pages: null, contextWindowTokens: null } }));
    pick(SMALL.id);
    expect(warning()).toBeNull();
  });

  it('Confirm sends model and confirmModelChange with ifMatch, once', async () => {
    let answer!: (value: unknown) => void;
    serve({ [PATCH]: () => new Promise((resolve) => (answer = resolve)) });
    const { onChanged } = await open();
    pick(SMALL.id);
    fireEvent.click(screen.getByTestId('ms-agent-change-model-confirm'));
    fireEvent.click(screen.getByTestId('ms-agent-change-model-confirm'));
    expect(patches()).toEqual([
      {
        method: 'PATCH',
        url: PATCH.slice('PATCH '.length),
        body: { model: SMALL.id, confirmModelChange: true },
      },
    ]);
    expectDisabledReasons();
    const changed = adminAgent({ model: { ...AGENT.model, id: SMALL.id } });
    await act(async () => answer({ ok: true, agent: changed }));
    await waitFor(() => expect(onChanged).toHaveBeenCalledWith(changed));
    expect(patches()).toHaveLength(1);
  });

  it('Cancel sends nothing', async () => {
    const { onClose } = await open();
    pick(SMALL.id);
    fireEvent.click(screen.getByTestId('ms-agent-change-model-cancel'));
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(mockStub.writes()).toEqual([]);
  });

  it('the current model stays chosen when it left the list, and Confirm waits for another model, with its reason', async () => {
    const gone = adminAgent({
      model: { ...AGENT.model, id: 'ollama/old:7b', pages: 30, allowed: false },
    });
    await open(gone);
    expect(screen.getByTestId('ms-agent-change-model-now').textContent).toBe(
      'Now: ollama/old:7b, about 30 pages',
    );
    expect(screen.getByTestId('ms-agent-change-model-now-removed').textContent).toBe(
      'This model was removed from the available list. The agent keeps working until the model is unavailable; choose a replacement.',
    );
    expect((screen.getAllByRole('radio') as HTMLInputElement[]).some((r) => r.checked)).toBe(false);
    const confirm = screen.getByTestId('ms-agent-change-model-confirm');
    expect(confirm).toBeDisabled();
    expect(describedText(confirm)).toBe(PICK_REASON);
    fireEvent.click(confirm);
    expect(mockStub.writes()).toEqual([]);
    pick('openai/gpt-5-mini');
    expect(confirm).not.toBeDisabled();
    expect(screen.queryByTestId('ms-agent-change-model-blocked')).toBeNull();
  });

  it('Confirm waits while the agent model is chosen, with its reason', async () => {
    await open();
    const confirm = screen.getByTestId('ms-agent-change-model-confirm');
    expect(confirm).toBeDisabled();
    expect(describedText(confirm)).toBe(PICK_REASON);
    pick(SMALL.id);
    pick('ollama/qwen3:14b');
    expect(confirm).toBeDisabled();
  });

  it.each([
    [
      '409 model_locked',
      refusal(409, refusalBody('model_locked', MODEL_LOCKED_TEXT, 'model')),
      MODEL_LOCKED_TEXT,
    ],
    [
      '422 model_not_allowed',
      refusal(422, refusalBody('model_not_allowed', MODEL_NOT_ALLOWED_TEXT, 'model')),
      MODEL_NOT_ALLOWED_TEXT,
    ],
  ])("%s shows the gateway's sentence under the list", async (_label, thrown, text) => {
    serve({ [PATCH]: { throws: thrown } });
    await open();
    pick(SMALL.id);
    fireEvent.click(screen.getByTestId('ms-agent-change-model-confirm'));
    expect((await screen.findByTestId('ms-agent-change-model-field-error')).textContent).toBe(text);
    expect(screen.queryByTestId('ms-agent-change-model-error')).toBeNull();
  });

  it('412 shows the stale sentence with Reload', async () => {
    serve({ [PATCH]: { throws: refusal(412, refusalBody('stale', 'stale')) } });
    const { onReload, onChanged } = await open();
    pick(SMALL.id);
    fireEvent.click(screen.getByTestId('ms-agent-change-model-confirm'));
    const error = await screen.findByTestId('ms-agent-change-model-error');
    expect(error.querySelector('p')?.textContent).toBe(
      'Someone changed this agent since you opened it. Reload to see the change.',
    );
    fireEvent.click(screen.getByTestId('ms-agent-change-model-reload'));
    expect(onReload).toHaveBeenCalledTimes(1);
    expect(onChanged).not.toHaveBeenCalled();
  });

  it('a name with markup or hidden characters shows as plain text', async () => {
    await open(adminAgent({ name: '<i>Odd</i>‮' }));
    expect(screen.getByRole('dialog')).toHaveAccessibleName('Change model for <i>Odd</i>\\u{202E}');
    pick(SMALL.id);
    expect(warning()?.textContent).toContain(
      "the 63 pages <i>Odd</i>\\u{202E}'s current model holds",
    );
    expect(document.querySelector('[role="dialog"] i')).toBeNull();
  });

  it('every disabled control has a described-by reason that is shown', async () => {
    await open();
    expect(screen.getByTestId('ms-agent-change-model-confirm')).toBeDisabled();
    expectDisabledReasons();
  });
});
