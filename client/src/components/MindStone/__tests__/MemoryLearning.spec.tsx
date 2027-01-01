/**
 * Learning from conversations on the Memory page (MindStone-Agent #317), against
 * a stand-in for the gateway: GET memory/learned answers in the gateway's shape
 * ({ ok, items: [{ id, kind, lesson, importance, excerpt, created,
 * conversationId }], next? }), POST memory/learned/<id>/undo takes one out, and
 * PATCH config/memory applies the gateway's rule for memory.learning.enabled
 * (off is free; back on from false needs advanced settings).
 */
import { MemoryRouter } from 'react-router-dom';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { LearnedMemory } from '../MemoryLearning';
import { expectGrantWaits, holdNextGrant } from 'test/advancedGranting';
import english from '~/locales/en/translation.json';
import MemoryLearning from '../MemoryLearning';

jest.mock('~/hooks', () => ({
  useLocalize: () => (key: string, values?: Record<string, string>) =>
    values ? `${key}:${Object.values(values).join('|')}` : key,
}));

type Json = Record<string, unknown>;
const BASE = '/api/mindstone/admin';
const ID_1 = '20261205T140233123Z-1a2b3c4d';
const ID_2 = '20261204T090000000Z-00ff00ff';
const ID_3 = '20261101T000000001Z-abcdef01';

let learned: LearnedMemory[];
let pageSize: number;
let advanced: boolean;
let undoFailure: { status: number; data: Json } | null;
let config: Json;
/** The gateway's decisionModel.learning on the learned list (absent: an older gateway). */
let learningSupport: Json | undefined;

const mockGet = jest.fn(async (url: string) => {
  if (url === `${BASE}/config`) return { config, etag: '"e1"' };
  const list = /\/memory\/learned(?:\?before=([^&]+))?$/.exec(url);
  if (list) {
    const before = list[1] ? decodeURIComponent(list[1]) : undefined;
    const rest = learned.filter((item) => before === undefined || item.id < before);
    const items = rest.slice(0, pageSize);
    return {
      ok: true,
      items,
      ...(rest.length > pageSize ? { next: items[items.length - 1].id } : {}),
      ...(learningSupport ? { decisionModel: { learning: learningSupport } } : {}),
    };
  }
  throw new Error(`unexpected GET ${url}`);
});
const mockPost = jest.fn(async (url: string, body: Json) => {
  if (url === `${BASE}/permissions/advanced`) {
    if (body.confirm !== 'enable advanced settings') {
      throw { response: { status: 400, data: { error: 'the confirmation phrase did not match' } } };
    }
    advanced = true;
    return { ok: true, permissions: { advancedSettings: true } };
  }
  const undo = /\/memory\/learned\/([^/]+)\/undo$/.exec(url);
  if (undo) {
    if (undoFailure) throw { response: undoFailure };
    const id = decodeURIComponent(undo[1]);
    learned = learned.filter((item) => item.id !== id);
    return { ok: true, id, undone: true };
  }
  throw new Error(`unexpected POST ${url}`);
});
const mockPatch = jest.fn(async (url: string, patch: Json) => {
  const enabled = (patch.learning as Json | undefined)?.enabled;
  const previous = ((config.memory as Json | undefined)?.learning as Json | undefined)?.enabled;
  if (enabled !== false && previous === false && !advanced) {
    throw {
      response: {
        status: 403,
        data: {
          ok: false,
          error: 'these settings need the advanced-settings permission',
          errors: [
            { path: 'memory.learning.enabled', error: 'needs the advanced-settings permission' },
          ],
        },
      },
    };
  }
  config = { ...config, memory: { ...(config.memory as Json), learning: { enabled } } };
  return { ok: true, changed: ['memory.learning.enabled'], restartRequired: false };
});
jest.mock('librechat-data-provider', () => ({
  ...jest.requireActual('librechat-data-provider'),
  request: {
    get: (url: string) => mockGet(url),
    post: (url: string, body: Json) => mockPost(url, body),
    patch: (url: string, body: Json) => mockPatch(url, body),
  },
}));

const onConfigSaved = jest.fn();

function renderLearning(shown: Json = config) {
  return render(
    <MemoryRouter>
      <MemoryLearning config={shown} onConfigSaved={onConfigSaved} />
    </MemoryRouter>,
  );
}

const FULL: LearnedMemory = {
  id: ID_1,
  kind: 'preference',
  lesson: false,
  importance: 0.8,
  excerpt: 'Prefers short answers with the numbers first.',
  created: '2026-12-05T14:02:33.123Z',
  conversationId: 'conv-42',
};
const BARE: LearnedMemory = {
  id: ID_2,
  kind: 'correction',
  lesson: true,
  importance: null,
  excerpt: 'The quarterly report is due on the 5th, not the 15th.',
  created: null,
  conversationId: null,
};

beforeEach(() => {
  learned = [FULL, BARE];
  pageSize = 20;
  advanced = false;
  undoFailure = null;
  learningSupport = undefined;
  config = { routing: { backgroundDecisionModel: 'ollama/qwen3' }, memory: {} };
  jest.clearAllMocks();
});

describe('What I learned (MindStone-Agent #317)', () => {
  it("lists what the gateway returns: kind, the memory's text, importance, time and conversation when present", async () => {
    renderLearning();
    const full = await screen.findByTestId(`ms-learn-row-${ID_1}`);
    expect(mockGet).toHaveBeenCalledWith(`${BASE}/memory/learned`);
    expect(full).toHaveTextContent('com_mindstone_learn_kind_preference');
    expect(within(full).getByTestId('ms-learn-text')).toHaveTextContent(
      'Prefers short answers with the numbers first.',
    );
    expect(within(full).getByTestId('ms-learn-importance')).toHaveTextContent(
      'com_mindstone_learn_importance:0.80',
    );
    expect(within(full).getByTestId('ms-learn-created')).toHaveTextContent(
      new Date('2026-12-05T14:02:33.123Z').toLocaleString(),
    );
    expect(within(full).getByTestId('ms-learn-conversation')).toHaveTextContent(
      'com_mindstone_learn_conversation:conv-42',
    );

    const bare = screen.getByTestId(`ms-learn-row-${ID_2}`);
    expect(bare).toHaveTextContent('com_mindstone_learn_kind_correction');
    expect(within(bare).queryByTestId('ms-learn-importance')).toBeNull();
    expect(within(bare).queryByTestId('ms-learn-created')).toBeNull();
    expect(within(bare).queryByTestId('ms-learn-conversation')).toBeNull();
    expect(screen.queryByTestId('ms-learned-empty')).toBeNull();
    expect(screen.queryByTestId('ms-learned-more')).toBeNull();
  });

  it('shows a kind it does not know as the gateway named it', async () => {
    learned = [{ ...BARE, kind: 'someday_kind' }];
    renderLearning();
    expect(await screen.findByTestId(`ms-learn-row-${ID_2}`)).toHaveTextContent('someday_kind');
  });

  it("pages with the gateway's next: Show more asks for the memories before the last one shown", async () => {
    learned = [FULL, BARE, { ...BARE, id: ID_3, excerpt: 'An older one.' }];
    pageSize = 2;
    renderLearning();
    await screen.findByTestId(`ms-learn-row-${ID_2}`);
    expect(screen.queryByTestId(`ms-learn-row-${ID_3}`)).toBeNull();
    fireEvent.click(screen.getByTestId('ms-learned-more'));
    expect(await screen.findByTestId(`ms-learn-row-${ID_3}`)).toHaveTextContent('An older one.');
    expect(mockGet).toHaveBeenCalledWith(
      `${BASE}/memory/learned?before=${encodeURIComponent(ID_2)}`,
    );
    expect(screen.getAllByTestId(/^ms-learn-row-/)).toHaveLength(3);
    expect(screen.queryByTestId('ms-learned-more')).toBeNull();
    // The first page is read once: rendering again never reloads the list over the pages shown.
    expect(mockGet.mock.calls.filter(([url]) => url === `${BASE}/memory/learned`)).toHaveLength(1);
  });

  it('Undo takes the row away and says so', async () => {
    renderLearning();
    await screen.findByTestId(`ms-learn-row-${ID_1}`);
    fireEvent.click(screen.getByTestId(`ms-learn-undo-${ID_1}`));
    await waitFor(() => expect(screen.queryByTestId(`ms-learn-row-${ID_1}`)).toBeNull());
    expect(mockPost).toHaveBeenCalledWith(`${BASE}/memory/learned/${ID_1}/undo`, {});
    expect(screen.getByTestId('ms-learned-undone')).toHaveTextContent('com_mindstone_learn_undone');
    expect(screen.getByTestId(`ms-learn-row-${ID_2}`)).toBeInTheDocument();
  });

  it("a failed Undo keeps the row and shows the gateway's reason (503 included)", async () => {
    undoFailure = {
      status: 503,
      data: {
        ok: false,
        error: "the memory index couldn't be updated; nothing was undone, try again",
      },
    };
    renderLearning();
    const row = await screen.findByTestId(`ms-learn-row-${ID_1}`);
    fireEvent.click(within(row).getByTestId(`ms-learn-undo-${ID_1}`));
    expect(await within(row).findByTestId('ms-learn-undo-error')).toHaveTextContent(
      "the memory index couldn't be updated; nothing was undone, try again",
    );
    expect(screen.getByTestId(`ms-learn-row-${ID_1}`)).toBeInTheDocument();
    expect(screen.getByTestId('ms-learned-undone')).toHaveTextContent('');

    // A failure with no reason says it wasn't undone.
    undoFailure = { status: 502, data: {} };
    fireEvent.click(within(row).getByTestId(`ms-learn-undo-${ID_1}`));
    await waitFor(() =>
      expect(within(row).getByTestId('ms-learn-undo-error')).toHaveTextContent(
        'com_mindstone_learn_undo_failed',
      ),
    );
    expect(screen.getAllByTestId(/^ms-learn-row-/)).toHaveLength(2);
  });

  it('an Undo the gateway answers 404 drops the row with its words; a 409 keeps the row and shows why', async () => {
    learned = [FULL, BARE, { ...BARE, id: ID_3, excerpt: 'An older one.' }];
    renderLearning();
    await screen.findByTestId(`ms-learn-row-${ID_1}`);
    undoFailure = {
      status: 409,
      data: {
        ok: false,
        error: "an undone copy of that memory is already kept; it can't be undone again",
      },
    };
    fireEvent.click(screen.getByTestId(`ms-learn-undo-${ID_1}`));
    await waitFor(() =>
      expect(screen.getByTestId('ms-learn-undo-error')).toHaveTextContent(
        'an undone copy of that memory is already kept',
      ),
    );
    expect(screen.getByTestId(`ms-learn-row-${ID_1}`)).toBeInTheDocument();

    undoFailure = { status: 404, data: { ok: false, error: 'no learned memory with that id' } };
    fireEvent.click(screen.getByTestId(`ms-learn-undo-${ID_2}`));
    await waitFor(() => expect(screen.queryByTestId(`ms-learn-row-${ID_2}`)).toBeNull());
    expect(screen.getByTestId('ms-learned-undone')).toHaveTextContent(
      'no learned memory with that id',
    );
    expect(screen.getAllByTestId(/^ms-learn-row-/)).toHaveLength(2);
  });

  it('with nothing to show and a decision model set, says only that: no "learned yet", no Models link', async () => {
    learned = [];
    renderLearning();
    const empty = await screen.findByTestId('ms-learned-empty');
    expect(empty).toHaveTextContent(/^com_mindstone_learned_empty$/);
    expect(within(empty).queryByRole('link')).toBeNull();
    expect(screen.queryByTestId('ms-learned-list')).toBeNull();
    const strings = english as Record<string, string>;
    expect(strings.com_mindstone_learned_empty).not.toMatch(/yet|decision model/i);
  });

  it('after undoing every row, the empty state says nothing to show, not that nothing was learned', async () => {
    learned = [FULL];
    renderLearning();
    await screen.findByTestId(`ms-learn-row-${ID_1}`);
    fireEvent.click(screen.getByTestId(`ms-learn-undo-${ID_1}`));
    const empty = await screen.findByTestId('ms-learned-empty');
    expect(empty).toHaveTextContent(/^com_mindstone_learned_empty$/);
  });

  it('with nothing to show and no decision model, says learning needs one, linking the Models page', async () => {
    learned = [];
    renderLearning({ memory: {} });
    const empty = await screen.findByTestId('ms-learned-empty');
    expect(empty).toHaveTextContent('com_mindstone_learned_empty com_mindstone_learn_no_model');
    expect(within(empty).getByRole('link')).toHaveAttribute('href', '/mindstone/models');
  });

  it('with nothing to show and learning off, says learning is off and nothing about the model', async () => {
    learned = [];
    renderLearning({ memory: { learning: { enabled: false } } });
    const empty = await screen.findByTestId('ms-learned-empty');
    expect(empty).toHaveTextContent(
      /^com_mindstone_learned_empty com_mindstone_learned_empty_off$/,
    );
    expect(within(empty).queryByRole('link')).toBeNull();
  });

  it('says why when the list cannot be read', async () => {
    mockGet.mockImplementationOnce(async () => {
      throw { response: { status: 400, data: { error: 'limit is a whole number from 1 to 100' } } };
    });
    renderLearning();
    expect(await screen.findByTestId('ms-learned-error')).toHaveTextContent(
      'limit is a whole number from 1 to 100',
    );
    expect(screen.queryByTestId('ms-learned-empty')).toBeNull();
  });
});

describe("the agent's own saves are said first, whatever the decision model", () => {
  it('shows the always-on line with no decision model, and says the model is only for learning on its own', async () => {
    renderLearning({ memory: {} });
    await screen.findByTestId(`ms-learn-row-${ID_1}`);
    expect(screen.getByTestId('ms-learn-saves')).toHaveTextContent('com_mindstone_learn_saves');
    expect(screen.getByTestId('ms-learn-no-model')).toHaveTextContent(
      'com_mindstone_learn_no_model',
    );
    const strings = english as Record<string, string>;
    expect(strings.com_mindstone_learn_saves).toBe(
      "The agent saves what you tell it to remember. You'll see it below, and you can undo it.",
    );
    // Nothing on the card claims learning as a whole needs the model: only learning on its own does.
    for (const key of Object.keys(strings).filter((k) => /^com_mindstone_learn(ed)?_/.test(k))) {
      expect([key, /nothing is learned until/i.test(strings[key])]).toEqual([key, false]);
    }
    expect(strings.com_mindstone_learn_no_model).toMatch(
      /^Learning on its own needs a background decision model/,
    );
    expect(strings.com_mindstone_learn_no_model).toMatch(
      /Saving what you tell it works without one\.$/,
    );
    expect(strings.com_mindstone_learn_switch).toBe('Also learn on its own from conversations');
  });

  it('says learning on its own is off while the gateway opt-in is off, and not once it is on', async () => {
    renderLearning();
    await screen.findByTestId(`ms-learn-row-${ID_1}`);
    expect(screen.getByTestId('ms-learn-not-opted-in')).toHaveTextContent(
      'com_mindstone_learn_not_opted_in',
    );
    cleanup();
    renderLearning({
      routing: { backgroundDecisionModel: 'ollama/qwen3' },
      memory: { implicitLearning: { enabled: true } },
    });
    await screen.findByTestId(`ms-learn-row-${ID_1}`);
    expect(screen.queryByTestId('ms-learn-not-opted-in')).toBeNull();
  });

  it('shows the always-on line with a decision model too, and no model warning', async () => {
    renderLearning();
    await screen.findByTestId(`ms-learn-row-${ID_1}`);
    expect(screen.getByTestId('ms-learn-saves')).toBeInTheDocument();
    expect(screen.queryByTestId('ms-learn-no-model')).toBeNull();
  });
});

describe('the learning switch (MindStone-Agent #317)', () => {
  it('is on when the config leaves it unset, and turning it off is free', async () => {
    renderLearning();
    const toggle = await screen.findByTestId('ms-learn-switch');
    expect(toggle).toBeChecked();
    fireEvent.click(toggle);
    await waitFor(() =>
      expect(screen.getByTestId('ms-learn-switch-result')).toHaveTextContent(
        'com_mindstone_learn_turned_off',
      ),
    );
    expect(mockPatch).toHaveBeenCalledWith(`${BASE}/config/memory?ifMatch=%22e1%22`, {
      learning: { enabled: false },
    });
    expect(mockPost).not.toHaveBeenCalled();
    expect(screen.queryByTestId('ms-learn-advanced')).toBeNull();
    expect(onConfigSaved).toHaveBeenCalledTimes(1);
  });

  it('turning it back on from off asks for advanced settings inline, then saves', async () => {
    config = { ...config, memory: { learning: { enabled: false } } };
    renderLearning();
    const toggle = await screen.findByTestId('ms-learn-switch');
    expect(toggle).not.toBeChecked();
    fireEvent.click(toggle);
    const panel = await screen.findByTestId('ms-learn-advanced');
    expect(screen.getByTestId('ms-learn-switch-result')).toHaveTextContent(
      'com_mindstone_not_saved these settings need the advanced-settings permission',
    );
    expect(onConfigSaved).not.toHaveBeenCalled();
    expect(mockPatch).toHaveBeenCalledTimes(1);

    fireEvent.change(within(panel).getByLabelText('com_mindstone_confirmation'), {
      target: { value: 'enable advanced settings' },
    });
    fireEvent.click(within(panel).getByRole('button', { name: 'com_mindstone_turn_on_and_save' }));
    await waitFor(() =>
      expect(screen.getByTestId('ms-learn-switch-result')).toHaveTextContent(
        'com_mindstone_learn_turned_on',
      ),
    );
    expect(mockPost).toHaveBeenCalledWith(`${BASE}/permissions/advanced`, {
      enabled: true,
      confirm: 'enable advanced settings',
    });
    expect(mockPatch).toHaveBeenCalledTimes(2);
    expect(mockPatch).toHaveBeenLastCalledWith(`${BASE}/config/memory?ifMatch=%22e1%22`, {
      learning: { enabled: true },
    });
    expect(((config.memory as Json).learning as Json).enabled).toBe(true);
    expect(screen.queryByTestId('ms-learn-advanced')).toBeNull();
    expect(onConfigSaved).toHaveBeenCalledTimes(1);
  });

  it('while the grant runs, Turn on and Cancel say why they wait', async () => {
    config = { ...config, memory: { learning: { enabled: false } } };
    renderLearning();
    fireEvent.click(await screen.findByTestId('ms-learn-switch'));
    const panel = await screen.findByTestId('ms-learn-advanced');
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

  it("a 403 that doesn't name the setting (the Console's own) says Not changed, with no prompt", async () => {
    config = { ...config, memory: { learning: { enabled: false } } };
    mockPatch.mockImplementationOnce(async () => {
      throw { response: { status: 403, data: { message: 'Forbidden' } } };
    });
    renderLearning();
    fireEvent.click(await screen.findByTestId('ms-learn-switch'));
    await waitFor(() =>
      expect(screen.getByTestId('ms-learn-switch-result')).toHaveTextContent(
        'com_mindstone_not_changed Forbidden',
      ),
    );
    expect(screen.queryByTestId('ms-learn-advanced')).toBeNull();
    expect(onConfigSaved).not.toHaveBeenCalled();
  });

  it('says learning needs a decision model when none is set', async () => {
    renderLearning({ memory: {} });
    expect(await screen.findByTestId('ms-learn-no-model')).toHaveTextContent(
      'com_mindstone_learn_no_model',
    );
  });
});

describe('whether learning on its own runs on the decision model (MindStone-Agent #317)', () => {
  const optedIn = {
    routing: { backgroundDecisionModel: 'ollama/nimble:latest' },
    memory: { implicitLearning: { enabled: true } },
  };

  it('says supported in plain words, with the digest only under details', async () => {
    learningSupport = { support: 'measured', digest: '6aa3fde96874', suggested: 'nimble:latest' };
    renderLearning(optedIn);
    const line = await screen.findByTestId('ms-learn-support');
    expect(line.querySelector('p')).toHaveTextContent('com_mindstone_learn_supported');
    expect(line.querySelector('p')?.textContent).not.toContain('6aa3fde96874');
    expect(screen.getByTestId('ms-learn-support-details')).toHaveTextContent(
      'com_mindstone_learn_support_digest:6aa3fde96874',
    );
  });

  it("shows the gateway's fix as it is, naming no model to switch to, when it sends one", async () => {
    const fix =
      "ollama/nimble:latest already names nimble:latest, but its digest 5eed00000000 isn't the measured one (6aa3fde96874), so learning stays off on it until that digest is measured; setting the same model again changes nothing";
    learningSupport = {
      support: 'unsupported',
      digest: '5eed00000000',
      measured: ['nimble:latest 6aa3fde96874'],
      suggested: 'nimble:latest',
      fix,
    };
    renderLearning(optedIn);
    const line = await screen.findByTestId('ms-learn-support');
    expect(line.querySelector('p')).toHaveTextContent(
      `com_mindstone_learn_not_measured_fix:${fix}`,
    );
    expect(line.querySelector('p')?.textContent).not.toContain(
      'com_mindstone_learn_not_measured_suggest',
    );
    expect(screen.getByTestId('ms-learn-support-details')).toHaveTextContent(
      'com_mindstone_learn_support_digest:5eed00000000',
    );
  });

  it("shows the gateway's fix as plain text, never as HTML or markdown", async () => {
    const fix =
      'set routing.backgroundDecisionModel to ollama/<b>x</b> [docs](https://example.com/x)';
    learningSupport = { support: 'unsupported', digest: '5eed00000000', fix };
    renderLearning(optedIn);
    const text = (await screen.findByTestId('ms-learn-support')).querySelector('p');
    expect(text?.textContent).toContain('<b>x</b>');
    expect(text?.textContent).toContain('[docs](https://example.com/x)');
    expect(text?.querySelector('b')).toBeNull();
    expect(text?.querySelector('a')).toBeNull();
  });

  it('says not measured, naming the model that is, when the gateway sends no fix (an older gateway)', async () => {
    learningSupport = {
      support: 'unsupported',
      digest: '7954dce22bc6',
      measured: ['nimble:latest 6aa3fde96874'],
      suggested: 'nimble:latest',
    };
    renderLearning({ ...optedIn, routing: { backgroundDecisionModel: 'ollama/tev1:latest' } });
    const line = await screen.findByTestId('ms-learn-support');
    expect(line.querySelector('p')).toHaveTextContent(
      'com_mindstone_learn_not_measured_suggest:nimble:latest',
    );
    expect(line.querySelector('p')?.textContent).not.toContain(
      'com_mindstone_learn_not_measured_fix',
    );
    expect(screen.getByTestId('ms-learn-support-details')).toHaveTextContent(
      'com_mindstone_learn_support_measured:nimble:latest 6aa3fde96874',
    );
  });

  it('says not measured without a suggestion when the gateway names none', async () => {
    learningSupport = { support: 'unreadable', reason: '/api/tags does not list tev1:latest' };
    renderLearning(optedIn);
    const line = await screen.findByTestId('ms-learn-support');
    expect(line.querySelector('p')).toHaveTextContent('com_mindstone_learn_not_measured');
    expect(screen.getByTestId('ms-learn-support-details')).toHaveTextContent(
      '/api/tags does not list tev1:latest',
    );
  });

  it('says nothing about it when not checked yet, opted out, with no model, or from an older gateway', async () => {
    learningSupport = { support: 'not_checked', suggested: 'nimble:latest' };
    renderLearning(optedIn);
    await screen.findByTestId(`ms-learn-row-${ID_1}`);
    expect(screen.queryByTestId('ms-learn-support')).toBeNull();
    cleanup();
    learningSupport = { support: 'unsupported', suggested: 'nimble:latest' };
    renderLearning({ ...optedIn, memory: {} });
    await screen.findByTestId(`ms-learn-row-${ID_1}`);
    expect(screen.queryByTestId('ms-learn-support')).toBeNull();
    cleanup();
    renderLearning({ ...optedIn, routing: {} });
    await screen.findByTestId(`ms-learn-row-${ID_1}`);
    expect(screen.queryByTestId('ms-learn-support')).toBeNull();
    cleanup();
    learningSupport = undefined;
    renderLearning(optedIn);
    await screen.findByTestId(`ms-learn-row-${ID_1}`);
    expect(screen.queryByTestId('ms-learn-support')).toBeNull();
  });
});
