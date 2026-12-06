/**
 * The usage price table (MindStone-Agent #323): `usage.prices` in the gateway's config, edited by an
 * admin. One entry per model as the ledger names it (`provider/model`), prices in US dollars per
 * million tokens, with where each price came from and when. There are no built-in prices: a model with
 * no entry is unpriced, and its cost reads as unpriced, never $0.
 *
 * The checks here are the gateway's own (mindstone-core usage/prices.ts, usageConfigIssues), so a
 * draft that passes here is not refused there; the gateway checks again anyway.
 */

export type UsagePrice = {
  model: string;
  input: number;
  output: number;
  cached?: number;
  cacheWrite?: number;
  source: string;
  asOf: string;
  referencePrice?: boolean;
};

/** A model the ledger has seen, from GET /admin/usage/models. */
export type SeenModel = {
  model: string;
  provider?: string;
  calls: number;
  lastAt?: string;
  price: UsagePrice | null;
  pricing: 'priced' | 'reference' | 'unpriced';
};

/** The price form as typed: text fields, checked and turned into a UsagePrice. */
export type PriceDraft = {
  model: string;
  input: string;
  output: string;
  cached: string;
  cacheWrite: string;
  source: string;
  asOf: string;
  referencePrice: boolean;
};

export const PRICE_CAP = 1_000_000;
export const MAX_PRICES = 500;
const MODEL_NAME = /^[^/\s]{1,100}\/\S{1,200}$/;
const AS_OF = /^\d{4}-\d{2}-\d{2}$/;

function validDate(value: string): boolean {
  if (!AS_OF.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

/** A price as typed, or undefined when it isn't one (blank is handled by the caller). */
function parsePrice(text: string): number | undefined {
  const trimmed = text.trim();
  if (!/^\d+(\.\d+)?$/.test(trimmed)) return undefined;
  const value = Number(trimmed);
  return Number.isFinite(value) && value >= 0 && value <= PRICE_CAP ? value : undefined;
}

export type DraftProblem =
  | 'model'
  | 'input'
  | 'output'
  | 'cached'
  | 'cacheWrite'
  | 'source'
  | 'asOf';

/** The draft as an entry, or the fields that are wrong (the gateway's rules). */
export function draftToPrice(draft: PriceDraft): { price?: UsagePrice; problems: DraftProblem[] } {
  const problems: DraftProblem[] = [];
  if (!MODEL_NAME.test(draft.model)) problems.push('model');
  const input = parsePrice(draft.input);
  const output = parsePrice(draft.output);
  if (input === undefined) problems.push('input');
  if (output === undefined) problems.push('output');
  const optional = (key: 'cached' | 'cacheWrite') => {
    if (draft[key].trim() === '') return undefined;
    const value = parsePrice(draft[key]);
    if (value === undefined) problems.push(key);
    return value;
  };
  const cached = optional('cached');
  const cacheWrite = optional('cacheWrite');
  const source = draft.source.trim();
  // eslint-disable-next-line no-control-regex -- refusing control characters is the point
  if (!source || source.length > 200 || /[\u0000-\u001f\u007f]/.test(source))
    problems.push('source');
  if (!validDate(draft.asOf)) problems.push('asOf');
  if (problems.length > 0) return { problems };
  const price: UsagePrice = {
    model: draft.model,
    input: input!,
    output: output!,
    source,
    asOf: draft.asOf,
  };
  if (cached !== undefined) price.cached = cached;
  if (cacheWrite !== undefined) price.cacheWrite = cacheWrite;
  if (draft.referencePrice) price.referencePrice = true;
  return { price, problems };
}

/** A draft for a model: its current price, or a blank one dated today. */
export function draftFor(model: string, price: UsagePrice | null, today: string): PriceDraft {
  return {
    model,
    input: price ? String(price.input) : '',
    output: price ? String(price.output) : '',
    cached: price?.cached !== undefined ? String(price.cached) : '',
    cacheWrite: price?.cacheWrite !== undefined ? String(price.cacheWrite) : '',
    source: price?.source ?? '',
    asOf: price?.asOf ?? today,
    referencePrice: price?.referencePrice === true,
  };
}

/** The table with one model's entry set (replaced in place, or added at the end). */
export function withPrice(prices: UsagePrice[], price: UsagePrice): UsagePrice[] {
  const index = prices.findIndex((entry) => entry.model === price.model);
  if (index === -1) return [...prices, price];
  return prices.map((entry, i) => (i === index ? price : entry));
}

/** The table without one model's entry. */
export function withoutPrice(prices: UsagePrice[], model: string): UsagePrice[] {
  return prices.filter((entry) => entry.model !== model);
}

export type PriceRow = { model: string; calls: number; price: UsagePrice | null };

/**
 * One row per model: every model the ledger has seen, and every priced model it hasn't (yet). The
 * unpriced first (they are what a report can't cost), then by calls, most first, then by name.
 */
export function priceRows(seen: SeenModel[], prices: UsagePrice[]): PriceRow[] {
  const byModel = new Map<string, PriceRow>();
  for (const model of seen)
    byModel.set(model.model, { model: model.model, calls: model.calls, price: null });
  for (const price of prices) {
    const row = byModel.get(price.model);
    if (row) row.price = price;
    else byModel.set(price.model, { model: price.model, calls: 0, price });
  }
  return [...byModel.values()].sort((a, b) => {
    if ((a.price === null) !== (b.price === null)) return a.price === null ? -1 : 1;
    if (a.calls !== b.calls) return b.calls - a.calls;
    return a.model.localeCompare(b.model);
  });
}
