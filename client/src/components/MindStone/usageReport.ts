/**
 * The usage and cost report's data (MindStone-Agent #323): its shapes, as the gateway documents
 * them (docs/gateway/API_REFERENCE.md, "Usage and cost report"), the reads through the Console's
 * usage route (/api/mindstone-usage, which forwards the caller's own id, and admin only for an
 * admin), the week and month roll-ups made from the gateway's day groups, and the wording of a cost.
 *
 * A cost the gateway can't work out is null and reads as "unpriced", never as $0: there are no
 * built-in prices. A reference price's would-be cost is kept apart from cost and labelled.
 */
import { request } from 'librechat-data-provider';
import type { TranslationKeys } from '~/hooks';

export const USAGE_BASE = '/api/mindstone-usage';

export type Pricing = 'priced' | 'partial' | 'unpriced' | 'none';

export type UsageTotals = {
  calls: number;
  inputTokens: number;
  outputTokens: number;
  cachedTokens: number;
  cacheWriteTokens: number;
  reasoningTokens: number;
  totalTokens: number;
  estimatedCalls: number;
  cost: number | null;
  referenceCost: number | null;
  unpricedCalls: number;
  pricing: Pricing;
};

/**
 * One group's totals. `key` is null for calls with no user, agent or chat (a provider Test, background
 * work): the gateway keeps them as a group of their own, which no filter can name.
 */
export type UsageGroup = UsageTotals & { key: string | null };

export type GroupBy = 'day' | 'user' | 'agent' | 'model' | 'purpose' | 'conversation';
/** What the page groups by: the gateway's groupings, and weeks and months rolled up from days. */
export type View = GroupBy | 'week' | 'month';

export type UsageFilter = {
  from?: string;
  to?: string;
  user?: string;
  agent?: string;
  model?: string;
  purpose?: string;
  conversation?: string;
};

export type UsageSummary = {
  ok: boolean;
  scope: 'all' | 'own';
  currency: string;
  totals: UsageTotals;
  groupBy?: GroupBy;
  groups?: UsageGroup[];
  next?: string | null;
};

export type UsageCall = {
  id: string;
  at: string;
  userId?: string;
  agentId?: string | null;
  conversationId?: string | null;
  runId?: string | null;
  parentRunId?: string | null;
  provider: string;
  model: string;
  deployment?: string | null;
  purpose: string;
  inputTokens: number;
  outputTokens: number;
  cachedTokens: number;
  cacheWriteTokens: number;
  reasoningTokens: number;
  totalTokens: number;
  estimated: boolean;
  toolNames?: string[];
  stopReason?: string | null;
  durationMs?: number | null;
  cost: number | null;
  referenceCost: number | null;
  pricing: 'priced' | 'reference' | 'unpriced';
};

export type UsageChild = {
  runId: string;
  at: string;
  agentId?: string | null;
  totals: UsageTotals;
  calls: UsageCall[];
};

export type UsageTurn = UsageChild & {
  userId?: string;
  personaId?: string | null;
  children: UsageChild[];
};

export type ConversationUsage = {
  ok: boolean;
  scope: 'all' | 'own';
  currency: string;
  conversationId: string;
  totals: UsageTotals;
  turns: UsageTurn[];
  other: UsageCall[];
};

/** The purposes the gateway records, in its own words. */
export const PURPOSES = [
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
  'vision_describe',
  'working_note_decision',
  'working_note_writer',
  'provider_test',
  'skill_builder',
] as const;

export type Purpose = (typeof PURPOSES)[number];

/**
 * Each purpose's label key, written out whole, so every key is in the source as it is (the unused-key
 * check reads the source; a key built from the purpose's name would look unused).
 */
export const PURPOSE_LABELS: Record<Purpose, TranslationKeys> = {
  chat_reply: 'com_mindstone_usage_purpose_chat_reply',
  tool_round: 'com_mindstone_usage_purpose_tool_round',
  delegate_child: 'com_mindstone_usage_purpose_delegate_child',
  title: 'com_mindstone_usage_purpose_title',
  summary: 'com_mindstone_usage_purpose_summary',
  compaction: 'com_mindstone_usage_purpose_compaction',
  memory_embed: 'com_mindstone_usage_purpose_memory_embed',
  memory_recall: 'com_mindstone_usage_purpose_memory_recall',
  kb_embed: 'com_mindstone_usage_purpose_kb_embed',
  kb_recall: 'com_mindstone_usage_purpose_kb_recall',
  embed_probe: 'com_mindstone_usage_purpose_embed_probe',
  memory_decision: 'com_mindstone_usage_purpose_memory_decision',
  memory_writer: 'com_mindstone_usage_purpose_memory_writer',
  working_note_decision: 'com_mindstone_usage_purpose_working_note_decision',
  working_note_writer: 'com_mindstone_usage_purpose_working_note_writer',
  vision_describe: 'com_mindstone_usage_purpose_vision_describe',
  provider_test: 'com_mindstone_usage_purpose_provider_test',
  skill_builder: 'com_mindstone_usage_purpose_skill_builder',
};

/** A purpose's label key, or null for one this Console doesn't know (shown by its own name). */
export function purposeLabelKey(purpose: string): TranslationKeys | null {
  return Object.prototype.hasOwnProperty.call(PURPOSE_LABELS, purpose)
    ? PURPOSE_LABELS[purpose as Purpose]
    : null;
}

/** A query string from a filter and extra parameters; empty values are left out. */
export function usageQuery(filter: UsageFilter, extra: Record<string, string | undefined> = {}) {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries({ ...filter, ...extra })) {
    if (typeof value === 'string' && value.trim() !== '') params.set(key, value.trim());
  }
  const text = params.toString();
  return text ? `?${text}` : '';
}

export async function fetchScope(): Promise<'all' | 'own'> {
  const body = await request.get<{ scope?: string }>(`${USAGE_BASE}/scope`);
  return body?.scope === 'all' ? 'all' : 'own';
}

export function fetchSummary(
  filter: UsageFilter,
  groupBy?: GroupBy,
  options: { sort?: 'cost' | 'tokens' | 'key'; limit?: number; cursor?: string } = {},
) {
  return request.get<UsageSummary>(
    `${USAGE_BASE}/summary${usageQuery(filter, {
      groupBy,
      sort: options.sort,
      limit: options.limit === undefined ? undefined : String(options.limit),
      cursor: options.cursor,
    })}`,
  );
}

export function fetchConversation(id: string, filter: UsageFilter = {}) {
  return request.get<ConversationUsage>(
    `${USAGE_BASE}/conversations/${encodeURIComponent(id)}${usageQuery(filter)}`,
  );
}

/**
 * Downloads the CSV export for a filter (and grouping), through the app's signed-in request so
 * the route sees who asks. Returns the gateway's row count and whether it stopped at its limit.
 */
export async function downloadCsv(
  filter: UsageFilter,
  groupBy?: GroupBy,
): Promise<{ rows: number | null; truncated: boolean }> {
  const response = await request.getResponse<Blob>(
    `${USAGE_BASE}/export.csv${usageQuery(filter, { groupBy })}`,
    { responseType: 'blob' },
  );
  const url = URL.createObjectURL(response.data);
  const link = document.createElement('a');
  link.href = url;
  link.download = `mindstone-usage-${new Date().toISOString().slice(0, 10)}.csv`;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 0);
  const rows = Number(response.headers?.['x-mindstone-usage-rows']);
  return {
    rows: Number.isFinite(rows) ? rows : null,
    truncated: response.headers?.['x-mindstone-usage-truncated'] === 'true',
  };
}

/** At most this many day pages (500 days each) are read for a week or month view. */
export const MAX_DAY_PAGES = 20;

/** Every day group within the filter, newest first, following the gateway's cursor. */
export async function fetchAllDays(filter: UsageFilter): Promise<{
  summary: UsageSummary;
  groups: UsageGroup[];
  truncated: boolean;
}> {
  let summary = await fetchSummary(filter, 'day', { sort: 'key', limit: 500 });
  const groups = [...(summary.groups ?? [])];
  let pages = 1;
  while (summary.next && pages < MAX_DAY_PAGES) {
    const page = await fetchSummary(filter, 'day', {
      sort: 'key',
      limit: 500,
      cursor: summary.next,
    });
    groups.push(...(page.groups ?? []));
    summary = { ...summary, next: page.next };
    pages += 1;
  }
  return { summary, groups, truncated: Boolean(summary.next) };
}

export function emptyTotals(): UsageTotals {
  return {
    calls: 0,
    inputTokens: 0,
    outputTokens: 0,
    cachedTokens: 0,
    cacheWriteTokens: 0,
    reasoningTokens: 0,
    totalTokens: 0,
    estimatedCalls: 0,
    cost: null,
    referenceCost: null,
    unpricedCalls: 0,
    pricing: 'none',
  };
}

const COUNTS = [
  'calls',
  'inputTokens',
  'outputTokens',
  'cachedTokens',
  'cacheWriteTokens',
  'reasoningTokens',
  'totalTokens',
  'estimatedCalls',
  'unpricedCalls',
] as const;

/** The pricing word for a total, as the gateway works it out. */
export function pricingOf(calls: number, unpricedCalls: number): Pricing {
  if (calls === 0) return 'none';
  if (unpricedCalls === 0) return 'priced';
  if (unpricedCalls === calls) return 'unpriced';
  return 'partial';
}

/**
 * Adds `more` into `into`, as the gateway adds calls into totals (mindstone-core usage/ledger.ts):
 * costs stay null until something priced is added, and the pricing word is worked out again from
 * the calls and the unpriced calls.
 */
export function addTotals(into: UsageTotals, more: UsageTotals): UsageTotals {
  const sum = { ...into };
  for (const key of COUNTS) sum[key] = (into[key] ?? 0) + (more[key] ?? 0);
  const plus = (a: number | null, b: number | null) =>
    a === null && b === null ? null : Math.round(((a ?? 0) + (b ?? 0)) * 1e8) / 1e8;
  sum.cost = plus(into.cost, more.cost);
  sum.referenceCost = plus(into.referenceCost, more.referenceCost);
  sum.pricing = pricingOf(sum.calls, sum.unpricedCalls);
  return sum;
}

/** The Monday (UTC) of a day key "YYYY-MM-DD", as a day key. */
export function weekOf(day: string): string {
  const date = new Date(`${day}T00:00:00Z`);
  if (Number.isNaN(date.getTime())) return day;
  const back = (date.getUTCDay() + 6) % 7;
  date.setUTCDate(date.getUTCDate() - back);
  return date.toISOString().slice(0, 10);
}

/** Day groups rolled up into weeks (keyed by their Monday) or months ("YYYY-MM"), newest first. */
export function rollUp(days: UsageGroup[], by: 'week' | 'month'): UsageGroup[] {
  const buckets = new Map<string, UsageGroup>();
  for (const day of days) {
    if (day.key === null) continue;
    const key = by === 'week' ? weekOf(day.key) : day.key.slice(0, 7);
    const { key: _key, ...totals } = day;
    const current = buckets.get(key) ?? { ...emptyTotals(), key };
    buckets.set(key, { ...addTotals(current, totals), key });
  }
  // Keys are ISO dates or months, so they sort as text; newest first.
  return [...buckets.values()].sort((a, b) => (b.key ?? '').localeCompare(a.key ?? ''));
}

/** US dollars: cents for a dollar or more, otherwise enough places to show a small call's cost. */
export function money(value: number): string {
  const digits = value !== 0 && Math.abs(value) < 1 ? 4 : 2;
  return new Intl.NumberFormat('en-US', {
    style: 'currency',
    currency: 'USD',
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  }).format(value);
}

export function count(value: number): string {
  return new Intl.NumberFormat('en-US').format(value);
}

/**
 * How a total's cost reads, by its pricing: a figure when every call is priced; the figure and how
 * many calls aren't when some are; "unpriced" when none are; and a dash with no calls. The words
 * come from `words`, so the page's translations are used.
 */
export function costText(
  totals: Pick<UsageTotals, 'cost' | 'pricing' | 'unpricedCalls' | 'referenceCost'>,
  words: { unpriced: string; partial: (unpricedCalls: number) => string; none: string },
): string {
  if (totals.pricing === 'none') return words.none;
  if (totals.pricing === 'unpriced') return words.unpriced;
  // Every call priced, but only at reference prices: no metered cost to show.
  const figure = totals.cost === null ? null : money(totals.cost);
  if (totals.pricing === 'partial') {
    return figure === null
      ? words.partial(totals.unpricedCalls)
      : `${figure} ${words.partial(totals.unpricedCalls)}`;
  }
  return figure ?? words.none;
}
