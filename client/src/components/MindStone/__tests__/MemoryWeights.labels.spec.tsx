/**
 * What an evaluator reads on "What I learned" (MindStone-Agent #188), in the English the page ships with: one row
 * from a gateway with experiential weighting (full weights and changes) and one from an older gateway (no weights
 * field at all), side by side. The first shows its plain labels; the second shows the memory exactly as before.
 */
import { MemoryRouter } from 'react-router-dom';
import { cleanup, render, screen, within } from '@testing-library/react';
import type { LearnedMemory } from '../MemoryLearning';
import english from '~/locales/en/translation.json';
import MemoryLearning from '../MemoryLearning';
import MemoryWeights from '../MemoryWeights';

const strings = english as Record<string, string>;
jest.mock('~/hooks', () => {
  const table = jest.requireActual('~/locales/en/translation.json') as Record<string, string>;
  return {
    useLocalize: () => (key: string, values?: Record<string, string>) =>
      (table[key] ?? key).replace(/\{\{(\d+)\}\}/g, (_m: string, i: string) => values?.[i] ?? ''),
  };
});

const NEW_ID = '20261205T140233123Z-1a2b3c4d';
const OLD_ID = '20261101T000000001Z-abcdef01';
const USED = '2026-12-06T10:00:00.000Z';
let mockLearned: LearnedMemory[] = [];

jest.mock('librechat-data-provider', () => ({
  ...jest.requireActual('librechat-data-provider'),
  request: {
    get: async (url: string) => {
      if (url === '/api/mindstone/admin/memory/learned') return { ok: true, items: mockLearned };
      throw new Error(`unexpected GET ${url}`);
    },
    post: async (url: string) => {
      throw new Error(`unexpected POST ${url}`);
    },
    patch: async (url: string) => {
      throw new Error(`unexpected PATCH ${url}`);
    },
  },
}));

it('shows plain labels on a weighted row, and nothing new on a row from an older gateway', async () => {
  mockLearned = [
    {
      id: NEW_ID,
      kind: 'fact',
      excerpt: "The owner's mooring buoy is painted orange.",
      memoryId: `learned:memory/learned/2026/12/${NEW_ID}.md`,
      weights: {
        hits: 3,
        prevented: 1,
        last_applied: USED,
        critical: true,
        evergreen: true,
        half_life_days: 90,
        lastRecalled: {
          at: new Date(Date.now() - 2 * 3_600_000).toISOString(),
          rank: 2,
          similarity: 0.6123,
          score: 0.71,
        },
      },
      recentWeightChanges: [
        {
          at: USED,
          source: 'agent',
          changes: { prevented: { delta: 1, total: 1 }, last_applied: { value: USED } },
        },
        {
          at: '2026-12-05T08:00:00.000Z',
          source: 'auto',
          changes: { hits: { delta: 1, total: 3 } },
          reason: 'memory_read',
        },
      ],
    },
    { id: OLD_ID, kind: 'preference', excerpt: 'Prefers short answers.' },
  ];
  render(
    <MemoryRouter>
      <MemoryLearning
        config={{ routing: { backgroundDecisionModel: 'ollama/tev1' }, memory: {} }}
        onConfigSaved={jest.fn()}
      />
    </MemoryRouter>,
  );

  const weighted = await screen.findByTestId(`ms-learn-row-${NEW_ID}`);
  for (const text of [
    'Times used: 3',
    'Prevented a mistake: 1',
    `Last used: ${new Date(USED).toLocaleString()}`,
    'Marked important',
    'Marked long-lasting',
    'Fades by half every 90 days',
    'Last recalled: 2 hours ago, rank 2, similarity 0.61',
    'The agent:',
    'prevented a mistake +1',
    'Automatically:',
    'times used +1',
    '(the agent opened this memory)',
  ]) {
    expect([text, weighted.textContent?.includes(text)]).toEqual([text, true]);
  }
  // Two changes: shown inline, no toggle (it appears only when there are more).
  expect(within(weighted).queryByTestId('ms-weights-show-history')).toBeNull();
  // No raw field names, no question to the owner.
  expect(weighted.textContent).not.toMatch(/\bhits\b|last_applied|half_life|\?/);

  const older = screen.getByTestId(`ms-learn-row-${OLD_ID}`);
  expect(within(older).getByTestId('ms-learn-text')).toHaveTextContent('Prefers short answers.');
  for (const key of [
    'com_mindstone_weights_hits',
    'com_mindstone_weights_prevented',
    'com_mindstone_weights_show_history',
  ]) {
    const label = strings[key]
      .replace(/\{\{\d+\}\}/, '')
      .replace(/[.:]\s*$/, '')
      .trim();
    expect([key, older.textContent?.includes(label)]).toEqual([key, false]);
  }
  expect(within(older).queryByTestId('ms-weights')).toBeNull();
  expect(older.textContent).not.toContain('Last recalled');
  expect(within(older).queryByRole('alert')).toBeNull();
});

/** A person's own mark from the chat (console #432), as the gateway logs it, beside the changes it must not relabel. */
describe('a mark from the chat in the history line', () => {
  const change = (source: string, field: 'hits' | 'prevented', reason?: string) => ({
    at: USED,
    source,
    changes: { [field]: { delta: 1, total: 4 }, last_applied: { value: USED } },
    ...(reason ? { reason } : {}),
  });
  /** Each history line's text after its time, in order. */
  const lines = () =>
    screen
      .getAllByTestId('ms-weights-change')
      .map((li) => (li.textContent ?? '').replace(`${new Date(USED).toLocaleString()}: `, ''));
  const show = (...changes: Array<Record<string, unknown>>) =>
    render(
      <MemoryWeights
        memoryId="memory:memory/a.md"
        weights={{ hits: 4 }}
        recentWeightChanges={changes}
      />,
    );

  it('H1 owner and owner_helped: "Your mark: times used +1 (This helped)", never "Your settings"', () => {
    show(change('owner', 'hits', 'owner_helped'));
    expect(lines()).toEqual(['Your mark: times used +1 (This helped)']);
    expect(screen.getByTestId('ms-weights').textContent).not.toContain('Your settings');
  });

  it('H2 owner and owner_prevented: "Your mark: prevented a mistake +1 (This prevented a mistake)"', () => {
    show(change('owner', 'prevented', 'owner_prevented'));
    expect(lines()).toEqual(['Your mark: prevented a mistake +1 (This prevented a mistake)']);
  });

  it("H3 an owner change with no reason (a settings change) or another reason still reads Your settings, and a mark's reason is named only on an owner change", () => {
    show(
      change('owner', 'hits'),
      { at: USED, source: 'owner', changes: { critical: { value: true } }, reason: 'memory_read' },
      change('agent', 'hits', 'owner_helped'),
    );
    expect(lines()).toEqual([
      'Your settings: times used +1',
      'Your settings: marked important (the agent opened this memory)',
    ]);
    // Only the row's latest two are shown inline; the third is checked alone.
    cleanup();
    show(change('agent', 'hits', 'owner_helped'));
    expect(lines()).toEqual(['The agent: times used +1']);
  });
});
