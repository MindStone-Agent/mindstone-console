/**
 * How a learned memory has been used (MindStone-Agent #188), against a stand-in for the gateway: the learned
 * list's items carry `memoryId`, `weights` and `recentWeightChanges`, and GET memory/weights?id=<memoryId>
 * answers { ok, memoryId, class, store, weights, recentWeightChanges }. Read only: nothing here asks the
 * owner anything, and an older gateway (no such fields, or no such route) shows nothing, never an error.
 */
import { MemoryRouter } from 'react-router-dom';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { LearnedMemory } from '../MemoryLearning';
import MemoryWeights, { WeightsErrorBoundary } from '../MemoryWeights';
import english from '~/locales/en/translation.json';
import MemoryLearning from '../MemoryLearning';

jest.mock('~/hooks', () => ({
  useLocalize: () => (key: string, values?: Record<string, string>) =>
    values ? `${key}:${Object.values(values).join('|')}` : key,
}));

type Json = Record<string, unknown>;
const BASE = '/api/mindstone/admin';
const ID = '20261205T140233123Z-1a2b3c4d';
const MEMORY_ID = `learned:memory/learned/2026/12/${ID}.md`;
const USED = '2026-12-06T10:00:00.000Z';

let learned: LearnedMemory[];
let weightsAnswer: Json | { fail: number };

const mockGet = jest.fn(async (url: string) => {
  if (url === `${BASE}/memory/learned`) return { ok: true, items: learned };
  if (url.startsWith(`${BASE}/memory/weights?id=`)) {
    if ('fail' in weightsAnswer) {
      throw { response: { status: weightsAnswer.fail, data: { ok: false, error: 'no' } } };
    }
    return weightsAnswer;
  }
  throw new Error(`unexpected GET ${url}`);
});
const mockPost = jest.fn(async (url: string) => {
  throw new Error(`unexpected POST ${url}`);
});
jest.mock('librechat-data-provider', () => ({
  ...jest.requireActual('librechat-data-provider'),
  request: {
    get: (url: string) => mockGet(url),
    post: (url: string) => mockPost(url),
    patch: (url: string) => {
      throw new Error(`unexpected PATCH ${url}`);
    },
  },
}));

const BASE_ITEM: LearnedMemory = {
  id: ID,
  kind: 'fact',
  excerpt: "The owner's mooring buoy is painted orange.",
  created: '2026-12-01T09:00:00.000Z',
  conversationId: 'conv-7',
};

const changes = [
  {
    at: '2026-12-06T10:00:00.000Z',
    source: 'agent',
    changes: { prevented: { delta: 1, total: 2 }, last_applied: { value: USED } },
    turnId: 'u-3',
  },
  {
    at: '2026-12-05T08:00:00.000Z',
    source: 'auto',
    changes: { hits: { delta: 1, total: 3 }, last_applied: { value: '2026-12-05T08:00:00.000Z' } },
    reason: 'memory_read',
  },
  { at: '2026-12-04T08:00:00.000Z', source: 'owner', changes: { evergreen: { value: true } } },
  { at: '2026-12-03T08:00:00.000Z', source: 'owner', changes: { half_life_days: { value: 90 } } },
];

function renderList() {
  return render(
    <MemoryRouter>
      <MemoryLearning
        config={{ routing: { backgroundDecisionModel: 'ollama/tev1' }, memory: {} }}
        onConfigSaved={jest.fn()}
      />
    </MemoryRouter>,
  );
}

beforeEach(() => {
  learned = [
    {
      ...BASE_ITEM,
      memoryId: MEMORY_ID,
      weights: { hits: 3, prevented: 2, last_applied: USED, evergreen: true, half_life_days: 90 },
      recentWeightChanges: changes,
    },
  ];
  weightsAnswer = { ok: true, memoryId: MEMORY_ID, weights: {}, recentWeightChanges: changes };
  jest.clearAllMocks();
});

describe('How a learned memory has been used (MindStone-Agent #188)', () => {
  it('shows times used, prevented a mistake, last used and the settings on its row', async () => {
    renderList();
    const row = await screen.findByTestId(`ms-learn-row-${ID}`);
    const fields = within(row).getByTestId('ms-weights-fields');
    expect(within(fields).getByTestId('ms-weights-hits')).toHaveTextContent(
      'com_mindstone_weights_hits:3',
    );
    expect(within(fields).getByTestId('ms-weights-prevented')).toHaveTextContent(
      'com_mindstone_weights_prevented:2',
    );
    expect(within(fields).getByTestId('ms-weights-last')).toHaveTextContent(
      `com_mindstone_weights_last_used:${new Date(USED).toLocaleString()}`,
    );
    expect(within(fields).getByTestId('ms-weights-evergreen')).toHaveTextContent(
      'com_mindstone_weights_evergreen',
    );
    expect(within(fields).getByTestId('ms-weights-half')).toHaveTextContent(
      'com_mindstone_weights_half_life:90',
    );
    expect(within(fields).queryByTestId('ms-weights-critical')).toBeNull();
  });

  it('lists the latest changes: who, what and why, newest first, at most two before Show history', async () => {
    renderList();
    const row = await screen.findByTestId(`ms-learn-row-${ID}`);
    const recent = within(row).getAllByTestId('ms-weights-change');
    expect(recent).toHaveLength(2);
    expect(recent[0]).toHaveTextContent('com_mindstone_weights_source_agent');
    expect(recent[0]).toHaveTextContent('com_mindstone_weights_change_prevented:+1');
    // last_applied alongside another change isn't said twice.
    expect(recent[0]).not.toHaveTextContent('com_mindstone_weights_change_last_used');
    expect(recent[1]).toHaveTextContent('com_mindstone_weights_source_auto');
    expect(recent[1]).toHaveTextContent('com_mindstone_weights_change_hits:+1');
    expect(recent[1]).toHaveTextContent('(com_mindstone_weights_reason_memory_read)');
  });

  it("Show history reads the memory's changes from the gateway by its memoryId", async () => {
    renderList();
    const row = await screen.findByTestId(`ms-learn-row-${ID}`);
    fireEvent.click(within(row).getByTestId('ms-weights-show-history'));
    const history = await within(row).findByTestId('ms-weights-history');
    expect(mockGet).toHaveBeenCalledWith(
      `${BASE}/memory/weights?id=${encodeURIComponent(MEMORY_ID)}`,
    );
    expect(within(history).getAllByTestId('ms-weights-change')).toHaveLength(4);
    expect(history).toHaveTextContent('com_mindstone_weights_change_half_life:90');
    // A real toggle: expanded, labelled Hide history, controlling the list; collapsing goes back to the row's own few.
    const toggle = within(row).getByTestId('ms-weights-show-history');
    expect(toggle).toHaveAttribute('aria-expanded', 'true');
    const region = within(row).getByTestId('ms-weights-history-region');
    expect(region).toContainElement(history);
    expect(toggle).toHaveAttribute('aria-controls', region.getAttribute('id'));
    expect(toggle).toHaveTextContent('com_mindstone_weights_hide_history');
    fireEvent.click(toggle);
    expect(within(row).queryByTestId('ms-weights-history')).toBeNull();
    expect(within(row).getByTestId('ms-weights-recent')).toBeInTheDocument();
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    expect(toggle).toHaveTextContent('com_mindstone_weights_show_history');
  });

  it('a history the gateway can no longer read (404) says so quietly, never as an alert', async () => {
    weightsAnswer = { fail: 404 };
    renderList();
    const row = await screen.findByTestId(`ms-learn-row-${ID}`);
    fireEvent.click(within(row).getByTestId('ms-weights-show-history'));
    expect(await within(row).findByTestId('ms-weights-history-unavailable')).toBeInTheDocument();
    expect(within(row).queryByRole('alert')).toBeNull();
    // The row's own numbers and recent changes stay.
    expect(within(row).getByTestId('ms-weights-hits')).toBeInTheDocument();
  });

  it('a memory nothing has used yet shows its counts as 0, with any settings it has', async () => {
    learned = [
      { ...BASE_ITEM, memoryId: MEMORY_ID, weights: { critical: true }, recentWeightChanges: [] },
    ];
    renderList();
    const row = await screen.findByTestId(`ms-learn-row-${ID}`);
    const fields = within(row).getByTestId('ms-weights-fields');
    expect(within(fields).getByTestId('ms-weights-hits')).toHaveTextContent(
      'com_mindstone_weights_hits:0',
    );
    expect(within(fields).getByTestId('ms-weights-prevented')).toHaveTextContent(
      'com_mindstone_weights_prevented:0',
    );
    expect(within(fields).getByTestId('ms-weights-critical')).toBeInTheDocument();
    expect(within(fields).queryByTestId('ms-weights-last')).toBeNull();
    expect(within(row).queryByTestId('ms-weights-recent')).toBeNull();
  });

  it('an older gateway (no weights, no memoryId, no changes) shows nothing of it, and asks nothing', async () => {
    learned = [BASE_ITEM];
    renderList();
    const row = await screen.findByTestId(`ms-learn-row-${ID}`);
    expect(within(row).getByTestId('ms-learn-text')).toBeInTheDocument();
    expect(within(row).queryByTestId('ms-weights')).toBeNull();
    expect(within(row).queryByRole('alert')).toBeNull();
    await waitFor(() => expect(mockGet).toHaveBeenCalledTimes(1));
    expect(mockGet).not.toHaveBeenCalledWith(expect.stringContaining('memory/weights'));
  });

  it('leaves out fields an item lacks or carries malformed, and changes it can say nothing about', () => {
    render(
      <MemoryWeights
        weights={{
          hits: 'many',
          prevented: -1,
          last_applied: '',
          critical: 'yes',
          half_life_days: 0,
        }}
        recentWeightChanges={[
          null,
          'x',
          { at: 'not a time', source: 'later_source', changes: { future_field: { value: 1 } } },
        ]}
      />,
    );
    // Malformed counts read as 0; the rest is left out.
    expect(screen.getByTestId('ms-weights-fields')).toHaveTextContent(
      /^com_mindstone_weights_hits:0com_mindstone_weights_prevented:0$/,
    );
    expect(screen.queryByTestId('ms-weights-recent')).toBeNull();
    // No memoryId: nothing to ask the gateway about.
    expect(screen.queryByTestId('ms-weights-show-history')).toBeNull();
  });

  it('shows the last recall only when it is whole: a time, a rank of at least 1 and a similarity', () => {
    const at = new Date(Date.now() - 5 * 60_000).toISOString();
    const { unmount } = render(
      <MemoryWeights
        weights={{ hits: 1, lastRecalled: { at, rank: 3, similarity: 0.4567, score: 0.5 } }}
      />,
    );
    expect(screen.getByTestId('ms-weights-last-recalled')).toHaveTextContent(
      'com_mindstone_weights_last_recalled:5 minutes ago|3|0.46',
    );
    unmount();
    for (const lastRecalled of [
      { at: 'not a time', rank: 1, similarity: 0.5 },
      { at, rank: 0, similarity: 0.5 },
      { at, rank: 1 },
      { rank: 1, similarity: 0.5 },
      'yesterday',
    ]) {
      const view = render(<MemoryWeights weights={{ hits: 1, lastRecalled }} />);
      expect([lastRecalled, screen.queryByTestId('ms-weights-last-recalled')]).toEqual([
        lastRecalled,
        null,
      ]);
      view.unmount();
    }
  });

  it('shows a source it does not know under a neutral label, and leaves out a reason it does not know', () => {
    render(
      <MemoryWeights
        memoryId={MEMORY_ID}
        weights={{ hits: 1 }}
        recentWeightChanges={[
          {
            at: USED,
            source: 'later_source',
            changes: { hits: { delta: 1 } },
            reason: 'later_reason',
          },
        ]}
      />,
    );
    const change = screen.getByTestId('ms-weights-change');
    expect(change).toHaveTextContent('com_mindstone_weights_source_other');
    expect(change).not.toHaveTextContent('later_source');
    expect(change).not.toHaveTextContent('later_reason');
  });

  it('a change of an unexpected shape, or one naming a prototype key, never breaks the row', async () => {
    learned = [
      {
        ...BASE_ITEM,
        memoryId: MEMORY_ID,
        weights: { hits: 2, last_applied: 'not a time', half_life_days: 1.5, prevented: 2 ** 60 },
        recentWeightChanges: [
          { source: 5, reason: {}, at: [], changes: { hits: { delta: 1 } } },
          { at: USED, source: '__proto__', changes: { hits: { delta: 1 } }, reason: 'constructor' },
          { at: 'not a time', source: 'toString', changes: { half_life_days: { value: 'soon' } } },
          { at: USED, source: 'agent', changes: { half_life_days: { value: null } } },
          Object.create({ at: USED, source: 'agent', changes: { hits: { delta: 1 } } }),
        ] as unknown as LearnedMemory['recentWeightChanges'],
      },
    ];
    renderList();
    const row = await screen.findByTestId(`ms-learn-row-${ID}`);
    expect(within(row).getByTestId('ms-learn-text')).toBeInTheDocument();
    expect(within(row).getByTestId('ms-weights-hits')).toHaveTextContent(
      'com_mindstone_weights_hits:2',
    );
    // A count past a safe integer is treated as absent (0); an invalid time shows no time; a fractional half-life is left out.
    expect(within(row).getByTestId('ms-weights-prevented')).toHaveTextContent(
      'com_mindstone_weights_prevented:0',
    );
    expect(within(row).queryByTestId('ms-weights-last')).toBeNull();
    expect(within(row).queryByTestId('ms-weights-half')).toBeNull();
    const changes = within(row).getAllByTestId('ms-weights-change');
    // Kept: the __proto__ one (a neutral label, no reason) and the cleared half-life; dropped: the malformed ones.
    expect(changes).toHaveLength(2);
    expect(changes[0]).toHaveTextContent('com_mindstone_weights_source_other');
    expect(changes[0]).not.toHaveTextContent('constructor');
    expect(changes[1]).toHaveTextContent('com_mindstone_weights_change_half_life_cleared');
    expect(within(row).queryByRole('alert')).toBeNull();
  });

  it('with two changes or fewer there is no toggle; with five, two show, Show history shows all five, Hide goes back to two', async () => {
    const five = Array.from({ length: 5 }, (_, i) => ({
      at: new Date(Date.UTC(2026, 11, 6 - i, 10)).toISOString(),
      source: 'auto',
      changes: { hits: { delta: 1, total: 5 - i } },
      reason: 'memory_read',
    }));
    learned = [
      {
        ...BASE_ITEM,
        memoryId: MEMORY_ID,
        weights: { hits: 5 },
        recentWeightChanges: five.slice(0, 2),
      },
    ];
    const first = renderList();
    let row = await screen.findByTestId(`ms-learn-row-${ID}`);
    expect(within(row).getAllByTestId('ms-weights-change')).toHaveLength(2);
    expect(within(row).queryByTestId('ms-weights-show-history')).toBeNull();
    first.unmount();

    learned = [
      { ...BASE_ITEM, memoryId: MEMORY_ID, weights: { hits: 5 }, recentWeightChanges: five },
    ];
    weightsAnswer = {
      ok: true,
      memoryId: MEMORY_ID,
      weights: { hits: 5 },
      recentWeightChanges: five,
    };
    renderList();
    row = await screen.findByTestId(`ms-learn-row-${ID}`);
    expect(within(row).getAllByTestId('ms-weights-change')).toHaveLength(2);
    const toggle = within(row).getByTestId('ms-weights-show-history');
    fireEvent.click(toggle);
    const history = await within(row).findByTestId('ms-weights-history');
    expect(within(history).getAllByTestId('ms-weights-change')).toHaveLength(5);
    expect(within(row).queryByTestId('ms-weights-recent')).toBeNull();
    fireEvent.click(toggle);
    expect(within(row).queryByTestId('ms-weights-history')).toBeNull();
    expect(within(row).getAllByTestId('ms-weights-change')).toHaveLength(2);
  });

  it('a failed reopening shows the error with no stale list beside it, inside the region the toggle controls', async () => {
    renderList();
    const row = await screen.findByTestId(`ms-learn-row-${ID}`);
    const toggle = within(row).getByTestId('ms-weights-show-history');
    fireEvent.click(toggle);
    await within(row).findByTestId('ms-weights-history');
    fireEvent.click(toggle);
    weightsAnswer = { fail: 500 };
    fireEvent.click(toggle);
    const unavailable = await within(row).findByTestId('ms-weights-history-unavailable');
    expect(within(row).queryByTestId('ms-weights-history')).toBeNull();
    const region = within(row).getByTestId('ms-weights-history-region');
    expect(region).toContainElement(unavailable);
    expect(toggle).toHaveAttribute('aria-controls', region.getAttribute('id'));
  });

  it('leaves out a similarity outside 0 to 1', () => {
    render(
      <MemoryWeights
        weights={{
          hits: 1,
          lastRecalled: { at: new Date().toISOString(), rank: 1, similarity: 1.5, score: 1 },
        }}
      />,
    );
    expect(screen.queryByTestId('ms-weights-last-recalled')).toBeNull();
  });

  it('a field named __proto__ in a change never reaches the prototype', () => {
    render(
      <MemoryWeights
        weights={{ hits: 1 }}
        recentWeightChanges={[
          JSON.parse(
            '{"at":"2026-12-06T10:00:00.000Z","source":"auto","changes":{"__proto__":{"delta":1},"hits":{"delta":1}}}',
          ),
        ]}
      />,
    );
    expect(screen.getByTestId('ms-weights-change')).toHaveTextContent(
      'com_mindstone_weights_change_hits:+1',
    );
    expect(({} as Record<string, unknown>).delta).toBeUndefined();
  });

  it('the error boundary keeps a row whose weights throw: the memory is still shown', async () => {
    const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => undefined);
    function Throws(): JSX.Element {
      throw new Error('unexpected shape');
    }
    const memoryText = 'The memory itself.';
    render(
      <ul>
        <li data-testid="row">
          <p data-testid="memory-text">{memoryText}</p>
          <WeightsErrorBoundary>
            <Throws />
          </WeightsErrorBoundary>
        </li>
      </ul>,
    );
    expect(screen.getByTestId('memory-text')).toHaveTextContent('The memory itself.');
    expect(within(screen.getByTestId('row')).queryByRole('alert')).toBeNull();
    errorSpy.mockRestore();
  });

  it('asks the owner nothing: no buttons but Show history, no inputs, and plain words in English', async () => {
    renderList();
    const row = await screen.findByTestId(`ms-learn-row-${ID}`);
    const weights = within(row).getByTestId('ms-weights');
    expect(
      within(weights)
        .getAllByRole('button')
        .map((b) => b.getAttribute('data-testid')),
    ).toEqual(['ms-weights-show-history']);
    expect(within(weights).queryByRole('textbox')).toBeNull();
    expect(within(weights).queryByRole('checkbox')).toBeNull();
    const strings = english as Record<string, string>;
    expect(strings.com_mindstone_weights_hits).toBe('Times used: {{0}}');
    expect(strings.com_mindstone_weights_prevented).toBe('Prevented a mistake: {{0}}');
    expect(strings.com_mindstone_weights_last_used).toBe('Last used: {{0}}');
    for (const [key, text] of Object.entries(strings)) {
      if (key.startsWith('com_mindstone_weights_')) {
        expect([
          key,
          /\b(hits|SCRI|half_life|last_applied|evergreen|critical)\b|\?/.test(text),
        ]).toEqual([key, false]);
      }
    }
  });
});
