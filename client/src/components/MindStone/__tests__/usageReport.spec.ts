import type { UsageGroup, UsageTotals } from '../usageReport';
import {
  addTotals,
  costText,
  emptyTotals,
  money,
  PURPOSES,
  purposeLabelKey,
  rollUp,
  usageQuery,
  weekOf,
} from '../usageReport';
import english from '~/locales/en/translation.json';

const words = {
  unpriced: 'Unpriced',
  partial: (n: number) => `+ ${n} unpriced calls`,
  none: '—',
};

function totals(over: Partial<UsageTotals>): UsageTotals {
  return { ...emptyTotals(), ...over };
}

function day(key: string, over: Partial<UsageTotals>): UsageGroup {
  return { ...totals(over), key };
}

describe('adding totals, as the gateway does', () => {
  it('a cost stays null until something priced is added', () => {
    const unpriced = totals({ calls: 2, unpricedCalls: 2, pricing: 'unpriced' });
    const sum = addTotals(emptyTotals(), unpriced);
    expect(sum.cost).toBeNull();
    expect(sum.pricing).toBe('unpriced');
  });

  it('priced plus unpriced is partial, and the cost is only the priced part', () => {
    const sum = addTotals(
      totals({ calls: 3, cost: 0.5, pricing: 'priced' }),
      totals({ calls: 2, unpricedCalls: 2, pricing: 'unpriced' }),
    );
    expect(sum.calls).toBe(5);
    expect(sum.unpricedCalls).toBe(2);
    expect(sum.cost).toBe(0.5);
    expect(sum.pricing).toBe('partial');
  });

  it('reference costs are kept apart from cost', () => {
    const sum = addTotals(
      totals({ calls: 1, cost: 0.1, pricing: 'priced' }),
      totals({ calls: 1, referenceCost: 2, pricing: 'priced' }),
    );
    expect(sum.cost).toBe(0.1);
    expect(sum.referenceCost).toBe(2);
    expect(sum.pricing).toBe('priced');
  });

  it('rounds to eight places, so float error does not show', () => {
    expect(addTotals(totals({ calls: 1, cost: 0.1 }), totals({ calls: 1, cost: 0.2 })).cost).toBe(
      0.3,
    );
  });

  it('no calls is none', () => {
    expect(addTotals(emptyTotals(), emptyTotals()).pricing).toBe('none');
  });
});

describe('weeks and months from days', () => {
  it('a week is keyed by its Monday, in UTC', () => {
    expect(weekOf('2026-12-06')).toBe('2026-11-30'); // a Sunday
    expect(weekOf('2026-11-30')).toBe('2026-11-30'); // a Monday
    expect(weekOf('2026-12-01')).toBe('2026-11-30');
  });

  it('rolls days into weeks and months, newest first, with the gateway’s cost rules', () => {
    const days = [
      day('2026-12-06', { calls: 1, cost: 1, totalTokens: 10, pricing: 'priced' }),
      day('2026-12-01', { calls: 2, unpricedCalls: 2, totalTokens: 20, pricing: 'unpriced' }),
      day('2026-11-29', { calls: 1, cost: 0.25, totalTokens: 5, pricing: 'priced' }),
    ];
    const weeks = rollUp(days, 'week');
    expect(weeks.map((w) => w.key)).toEqual(['2026-11-30', '2026-11-23']);
    expect(weeks[0]).toMatchObject({ calls: 3, cost: 1, totalTokens: 30, pricing: 'partial' });
    expect(weeks[1]).toMatchObject({ calls: 1, cost: 0.25, pricing: 'priced' });
    const months = rollUp(days, 'month');
    expect(months.map((m) => m.key)).toEqual(['2026-12', '2026-11']);
    expect(months[0]).toMatchObject({ calls: 3, unpricedCalls: 2, pricing: 'partial' });
  });
});

describe('how a cost reads', () => {
  it('unpriced reads as unpriced, never $0', () => {
    expect(costText(totals({ calls: 4, unpricedCalls: 4, pricing: 'unpriced' }), words)).toBe(
      'Unpriced',
    );
  });

  it('partial shows the priced figure and how many calls are not priced', () => {
    expect(
      costText(totals({ calls: 4, unpricedCalls: 1, cost: 1.5, pricing: 'partial' }), words),
    ).toBe('$1.50 + 1 unpriced calls');
  });

  it('priced shows the figure; a small one keeps four places', () => {
    expect(costText(totals({ calls: 1, cost: 0.0042, pricing: 'priced' }), words)).toBe('$0.0042');
    expect(money(12.345)).toBe('$12.35');
  });

  it('no calls is a dash', () => {
    expect(costText(emptyTotals(), words)).toBe('—');
  });
});

describe('the query string', () => {
  it('leaves out empty values and trims the rest', () => {
    expect(
      usageQuery({ from: '2026-12-01', agent: ' ', model: ' openai/gpt-5 ' }, { groupBy: 'day' }),
    ).toBe('?from=2026-12-01&model=openai%2Fgpt-5&groupBy=day');
    expect(usageQuery({})).toBe('');
  });
});

describe('task labels', () => {
  // Every purpose the gateway records (MindStone-Agent packages/mindstone-core/src/usage/attribution.ts,
  // USAGE_PURPOSES), written out here so a purpose the gateway adds shows up as a failing test.
  const GATEWAY_PURPOSES = [
    'chat_reply',
    'tool_round',
    'delegate_child',
    'title',
    'summary',
    'compaction',
    'memory_embed',
    'memory_recall',
    'kb_embed',
    'kb_recall',
    'embed_probe',
    'memory_decision',
    'memory_writer',
    'working_note_decision',
    'working_note_writer',
    'vision_describe',
    'provider_test',
    'skill_builder',
  ];

  it('every purpose the gateway can record has a label, in the English translations', () => {
    expect([...PURPOSES].sort()).toEqual([...GATEWAY_PURPOSES].sort());
    for (const purpose of GATEWAY_PURPOSES) {
      const key = purposeLabelKey(purpose);
      expect(key).toBe(`com_mindstone_usage_purpose_${purpose}`);
      expect(english).toHaveProperty(key as string);
    }
  });

  it('a purpose this Console does not know has no label (shown by its own name)', () => {
    expect(purposeLabelKey('something_new')).toBeNull();
    expect(purposeLabelKey('toString')).toBeNull();
  });
});
