import type { PriceDraft, UsagePrice } from '../priceTable';
import { draftFor, draftToPrice, priceRows, withPrice, withoutPrice } from '../priceTable';

const base: PriceDraft = {
  model: 'openai/gpt-5',
  input: '1.25',
  output: '10',
  cached: '',
  cacheWrite: '',
  source: 'openai.com/pricing',
  asOf: '2026-12-06',
  referencePrice: false,
};

describe('a price as typed, by the gateway’s rules', () => {
  it('a good draft becomes an entry, optional prices left out when empty', () => {
    expect(draftToPrice(base)).toEqual({
      price: {
        model: 'openai/gpt-5',
        input: 1.25,
        output: 10,
        source: 'openai.com/pricing',
        asOf: '2026-12-06',
      },
      problems: [],
    });
  });

  it('cached, cache write and the reference flag are kept when given', () => {
    const { price } = draftToPrice({
      ...base,
      cached: '0.125',
      cacheWrite: '1.5',
      referencePrice: true,
    });
    expect(price).toMatchObject({ cached: 0.125, cacheWrite: 1.5, referencePrice: true });
  });

  it.each([
    ['a model without a provider', { model: 'gpt-5' }, 'model'],
    ['a negative input', { input: '-1' }, 'input'],
    ['an empty output', { output: '' }, 'output'],
    ['words for a price', { output: 'ten' }, 'output'],
    ['a price over the cap', { input: '1000001' }, 'input'],
    ['a bad cached price', { cached: 'x' }, 'cached'],
    ['no source', { source: '  ' }, 'source'],
    ['a source over 200 characters', { source: 'a'.repeat(201) }, 'source'],
    ['an impossible date', { asOf: '2026-02-30' }, 'asOf'],
  ])('%s is refused', (_name, change, problem) => {
    const out = draftToPrice({ ...base, ...change });
    expect(out.price).toBeUndefined();
    expect(out.problems).toContain(problem);
  });

  it('a draft for a priced model holds its price; for an unpriced one, today and blanks', () => {
    const price: UsagePrice = {
      model: 'm/x',
      input: 2,
      output: 3,
      cached: 1,
      source: 's',
      asOf: '2026-01-01',
      referencePrice: true,
    };
    expect(draftFor('m/x', price, '2026-12-06')).toMatchObject({
      input: '2',
      output: '3',
      cached: '1',
      cacheWrite: '',
      asOf: '2026-01-01',
      referencePrice: true,
    });
    expect(draftFor('m/y', null, '2026-12-06')).toMatchObject({
      input: '',
      output: '',
      source: '',
      asOf: '2026-12-06',
      referencePrice: false,
    });
  });
});

describe('the table', () => {
  const a: UsagePrice = { model: 'p/a', input: 1, output: 1, source: 's', asOf: '2026-01-01' };
  const b: UsagePrice = { model: 'p/b', input: 2, output: 2, source: 's', asOf: '2026-01-01' };

  it('sets one model’s entry in place, or adds it at the end, and removes one', () => {
    expect(withPrice([a, b], { ...a, input: 9 })).toEqual([{ ...a, input: 9 }, b]);
    expect(withPrice([a], b)).toEqual([a, b]);
    expect(withoutPrice([a, b], 'p/a')).toEqual([b]);
  });

  it('lists the unpriced first, then by calls, and priced models not seen yet', () => {
    const rows = priceRows(
      [
        { model: 'p/a', calls: 5, price: a, pricing: 'priced' },
        { model: 'p/c', calls: 2, price: null, pricing: 'unpriced' },
        { model: 'p/d', calls: 9, price: null, pricing: 'unpriced' },
      ],
      [a, b],
    );
    expect(rows.map((r) => r.model)).toEqual(['p/d', 'p/c', 'p/a', 'p/b']);
    expect(rows.find((r) => r.model === 'p/b')).toEqual({ model: 'p/b', calls: 0, price: b });
  });
});
