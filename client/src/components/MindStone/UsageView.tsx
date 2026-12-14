/**
 * Usage and cost (MindStone-Agent #323). Every signed-in user sees their own usage here ("My
 * usage"); an admin sees everyone's ("Usage"), with a user filter and a per-user grouping. Which one
 * is decided on the server (routes/mindstoneUsage.js), and the gateway holds a non-admin to their own
 * id; the page only reads the scope to know what to offer.
 *
 * Totals by day, week or month, by user (admins), agent, model or purpose, and the most expensive
 * chats; a group drills down (a user to their chats, a day to that day's chats, a chat to its turns
 * and their tool rounds and delegated work). Counts and metadata only: no message text is shown or
 * fetched. A model with no price reads as unpriced, never as $0.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type {
  ExportFormat,
  GroupBy,
  UsageFilter,
  UsageGroup,
  UsageTotals,
  View,
} from './usageReport';
import type { TranslationKeys } from '~/hooks';
import {
  PURPOSES,
  purposeLabelKey,
  costText,
  count,
  downloadExport,
  fetchAllDays,
  fetchScope,
  fetchSummary,
  isRateLimited,
  money,
  rollUp,
} from './usageReport';
import ConversationUsageView from './ConversationUsage';
import UsagePrices from './UsagePrices';
import { useLocalize } from '~/hooks';
import { cn } from '~/utils';

const card = 'rounded-xl border border-border-medium bg-surface-primary p-4';
const secondary =
  'rounded border border-accent-primary px-3 py-1 text-sm text-accent-primary hover:bg-surface-hover disabled:opacity-50';
const input =
  'rounded border border-border-medium bg-surface-primary px-2 py-1 text-sm text-text-primary';

type Range = '7d' | '30d' | 'month' | 'all' | 'custom';

/** "YYYY-MM-DD" for a date, in UTC: the gateway's days are UTC days. */
export function dayKey(date: Date): string {
  return date.toISOString().slice(0, 10);
}

/** The from/to of a range; `to` is a bare day, which the gateway reads as the end of that day. */
export function rangeDates(range: Range, now = new Date()): { from?: string; to?: string } {
  const today = dayKey(now);
  if (range === '7d' || range === '30d') {
    const start = new Date(now);
    start.setUTCDate(start.getUTCDate() - (range === '7d' ? 6 : 29));
    return { from: dayKey(start), to: today };
  }
  if (range === 'month') return { from: `${today.slice(0, 8)}01`, to: today };
  return {};
}

/** The last day of a week (keyed by its Monday) or month ("YYYY-MM"), as a day key. */
function lastDay(key: string, by: 'week' | 'month'): string {
  const date = by === 'week' ? new Date(`${key}T00:00:00Z`) : new Date(`${key}-01T00:00:00Z`);
  if (by === 'week') date.setUTCDate(date.getUTCDate() + 6);
  else {
    date.setUTCMonth(date.getUTCMonth() + 1);
    date.setUTCDate(0);
  }
  return dayKey(date);
}

const VIEWS: { view: View; label: TranslationKeys; adminOnly?: boolean }[] = [
  { view: 'day', label: 'com_mindstone_usage_by_day' },
  { view: 'week', label: 'com_mindstone_usage_by_week' },
  { view: 'month', label: 'com_mindstone_usage_by_month' },
  { view: 'user', label: 'com_mindstone_usage_by_user', adminOnly: true },
  { view: 'agent', label: 'com_mindstone_usage_by_agent' },
  { view: 'model', label: 'com_mindstone_usage_by_model' },
  { view: 'purpose', label: 'com_mindstone_usage_by_purpose' },
  { view: 'conversation', label: 'com_mindstone_usage_by_chat' },
];

/** How long a change of view, range or filter waits for the next one before it is read. */
export const LOAD_DEBOUNCE_MS = 250;

function errorText(error: unknown): string | undefined {
  const data = (error as { response?: { data?: { error?: unknown } } })?.response?.data;
  return typeof data?.error === 'string' ? data.error : undefined;
}

export default function UsageView() {
  const localize = useLocalize();
  const [scope, setScope] = useState<'all' | 'own' | null>(null);
  const [range, setRange] = useState<Range>('30d');
  const [custom, setCustom] = useState<{ from: string; to: string }>({ from: '', to: '' });
  const [filters, setFilters] = useState<Pick<UsageFilter, 'user' | 'agent' | 'model' | 'purpose'>>(
    {},
  );
  const [view, setView] = useState<View>('day');
  /**
   * The rows, with the grouping and filter they were loaded for. Only rows for the grouping and filter
   * on screen are shown: right after a change, the old rows are still in state for a render, and one
   * shown then would be drilled into as the new grouping's (a week's key opened as a chat).
   */
  const [loaded, setLoaded] = useState<{
    for: string;
    groups: UsageGroup[];
    totals: UsageTotals | null;
  }>({ for: '', groups: [], totals: null });
  const [next, setNext] = useState<string | null>(null);
  const [truncated, setTruncated] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  /** The failure shown was the per-user limit's refusal (429). */
  const [limited, setLimited] = useState(false);
  /** The scope read was refused by the limit: "own" is shown for now, and Try again reads it again. */
  const [scopeRefused, setScopeRefused] = useState(false);
  const [exportNote, setExportNote] = useState<string | null>(null);
  const [exportFailed, setExportFailed] = useState(false);
  const [conversation, setConversation] = useState<string | null>(null);

  const isAdmin = scope === 'all';

  const filter: UsageFilter = useMemo(() => {
    const dates = range === 'custom' ? { from: custom.from, to: custom.to } : rangeDates(range);
    return { ...dates, ...filters, user: isAdmin ? filters.user : undefined };
  }, [range, custom, filters, isAdmin]);

  /** What the rows on screen must have been loaded for. */
  const rowsKey = `${view}|${JSON.stringify(filter)}`;
  const groups = loaded.for === rowsKey ? loaded.groups : [];
  // The totals too: a previous filter's figures never sit beside this one's rows or an error.
  const totals = loaded.for === rowsKey ? loaded.totals : null;

  const words = useMemo(
    () => ({
      unpriced: localize('com_mindstone_usage_unpriced'),
      partial: (n: number) => localize('com_mindstone_usage_partial', { 0: count(n) }),
      none: '—',
    }),
    [localize],
  );

  const purposeLabel = useCallback(
    (purpose: string) => {
      const key = purposeLabelKey(purpose);
      return key ? localize(key) : purpose;
    },
    [localize],
  );

  /** Reads the scope. Only a refusal by the limit is told apart: any other failure is "own", as before. */
  const readScope = useCallback(
    () =>
      fetchScope()
        .then((read) => {
          setScopeRefused(false);
          setScope(read);
          return read;
        })
        .catch((e) => {
          setScopeRefused(isRateLimited(e));
          setScope('own');
          return 'own' as const;
        }),
    [],
  );

  useEffect(() => {
    void readScope();
  }, [readScope]);

  /** Each load's number: only the newest one's answer is shown, so a slow earlier one can't overwrite it. */
  const loadSeq = useRef(0);

  const load = useCallback(async () => {
    if (scope === null) return;
    const seq = ++loadSeq.current;
    const key = `${view}|${JSON.stringify(filter)}`;
    setLoading(true);
    setError(null);
    setLimited(false);
    // The old cursor goes with the old rows: it pages the previous grouping, not this one.
    setNext(null);
    try {
      if (view === 'week' || view === 'month') {
        const all = await fetchAllDays(filter, () => seq !== loadSeq.current, pageStarts.current);
        if (seq !== loadSeq.current || all === null) return;
        setLoaded({ for: key, groups: rollUp(all.groups, view), totals: all.summary.totals });
        setTruncated(all.truncated);
        setNext(null);
      } else {
        const summary = await fetchSummary(filter, view, {
          sort: view === 'day' ? 'key' : 'cost',
          limit: 50,
        });
        if (seq !== loadSeq.current) return;
        setLoaded({ for: key, groups: summary.groups ?? [], totals: summary.totals });
        setNext(summary.next ?? null);
        setTruncated(false);
      }
    } catch (e) {
      if (seq === loadSeq.current) {
        setLimited(isRateLimited(e));
        setError(errorText(e) ?? '');
      }
    } finally {
      if (seq === loadSeq.current) setLoading(false);
    }
  }, [scope, view, filter]);

  /** The first read is at once; a later change of view, range or filter waits, so a burst is one read. */
  const firstLoad = useRef(true);
  /** Set by Try again: the next run of the effect reads at once, with the view and scope as they are now. */
  const readNow = useRef(false);
  const [retryTick, setRetryTick] = useState(0);
  /** The latest `load`, for a reload (the price table's) that is called after a wait. */
  const loadRef = useRef(load);
  loadRef.current = load;
  /** When the day pages of any read on this page were started: one pace for the page. */
  const pageStarts = useRef<number[]>([]);
  // Leaving the page ends a read that is still paging: no page is asked for after it.
  useEffect(
    () => () => {
      loadSeq.current += 1;
    },
    [],
  );
  useEffect(() => {
    if (scope === null) return;
    if (firstLoad.current || readNow.current) {
      firstLoad.current = false;
      readNow.current = false;
      void load();
      return;
    }
    // Rows from before are not shown, and an answer still on its way is dropped: this change is the
    // one that is read.
    loadSeq.current += 1;
    setLoading(true);
    setError(null);
    setLimited(false);
    const timer = setTimeout(() => void load(), LOAD_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [load, scope, retryTick]);

  /** Try again after a refusal: the scope again if that was refused, then the rows. */
  const retrying = useRef(false);
  const retry = async () => {
    // A second click while the scope is read again asks nothing more.
    if (retrying.current) return;
    const seq = loadSeq.current;
    if (scopeRefused) {
      retrying.current = true;
      try {
        await readScope();
      } finally {
        retrying.current = false;
      }
      // A view, range or filter chosen meanwhile has its own read, and this one would be for the old.
      if (seq !== loadSeq.current) return;
    }
    // Read at once, by the effect, which holds the view and scope as they are now.
    readNow.current = true;
    setRetryTick((tick) => tick + 1);
  };

  const loadMore = async () => {
    if (!next || view === 'week' || view === 'month') return;
    // A page for the grouping on screen: dropped if the grouping or filter changed while it loaded.
    const seq = loadSeq.current;
    setLoading(true);
    setError(null);
    setLimited(false);
    try {
      const page = await fetchSummary(filter, view as GroupBy, {
        sort: view === 'day' ? 'key' : 'cost',
        limit: 50,
        cursor: next,
      });
      if (seq !== loadSeq.current) return;
      setLoaded((current) =>
        current.for === rowsKey
          ? { ...current, groups: [...current.groups, ...(page.groups ?? [])] }
          : current,
      );
      setNext(page.next ?? null);
    } catch (e) {
      if (seq === loadSeq.current) {
        setLimited(isRateLimited(e));
        setError(errorText(e) ?? '');
      }
    } finally {
      if (seq === loadSeq.current) setLoading(false);
    }
  };

  /** A group's drill-down: narrow the filter to it and show what is inside. */
  const drill = (group: UsageGroup) => {
    const key = group.key;
    // A group with no user, agent or chat can't be named by a filter: it isn't offered as a link.
    if (key === null) return;
    if (view === 'conversation') {
      setConversation(key);
      return;
    }
    if (view === 'day' || view === 'week' || view === 'month') {
      // The days the row counted: its own span, held inside the range on screen (the oldest week or month
      // of a range is usually partial, and must not open wider than the row).
      let from = key.length === 7 ? `${key}-01` : key;
      let to = view === 'day' ? key : lastDay(key, view);
      if (filter.from && filter.from > from) from = filter.from;
      if (filter.to && filter.to < to) to = filter.to;
      setRange('custom');
      setCustom({ from, to });
      setView('conversation');
      return;
    }
    setFilters((current) => ({ ...current, [view]: key }));
    setView(view === 'user' ? 'conversation' : 'day');
  };

  const groupLabel = (key: string | null) => {
    if (key === null) {
      if (view === 'user') return localize('com_mindstone_usage_none_user');
      if (view === 'agent') return localize('com_mindstone_usage_none_agent');
      if (view === 'conversation') return localize('com_mindstone_usage_none_chat');
      return localize('com_mindstone_usage_none');
    }
    if (view === 'purpose') return purposeLabel(key);
    if (view === 'week') return localize('com_mindstone_usage_week_of', { 0: key });
    return key;
  };

  const runExport = async (format: ExportFormat) => {
    setExportNote(null);
    setExportFailed(false);
    try {
      if (format === 'csv') {
        const groupBy = view === 'week' || view === 'month' ? undefined : (view as GroupBy);
        const result = await downloadExport('csv', filter, groupBy);
        setExportNote(
          result.truncated
            ? localize('com_mindstone_usage_export_truncated', { 0: count(result.rows ?? 0) })
            : localize('com_mindstone_usage_export_done'),
        );
        return;
      }
      // The report as Word or PDF, grouped as the page is (weeks and months too).
      const result = await downloadExport(format, filter, view);
      setExportNote(
        result.truncated
          ? localize('com_mindstone_usage_report_truncated')
          : localize('com_mindstone_usage_report_done'),
      );
    } catch (e) {
      setExportFailed(true);
      setExportNote(
        isRateLimited(e)
          ? localize('com_mindstone_usage_rate_limited')
          : (errorText(e) ??
              localize(
                format === 'csv'
                  ? 'com_mindstone_usage_export_failed'
                  : 'com_mindstone_usage_report_failed',
              )),
      );
    }
  };

  if (conversation) {
    return (
      <ConversationUsageView
        id={conversation}
        filter={filter}
        isAdmin={isAdmin}
        purposeLabel={purposeLabel}
        words={words}
        onBack={() => setConversation(null)}
      />
    );
  }

  const title = isAdmin
    ? localize('com_mindstone_usage_title')
    : localize('com_mindstone_usage_my_title');
  const activeFilters = (['user', 'agent', 'model', 'purpose'] as const).filter(
    (key) => filters[key] && (key !== 'user' || isAdmin),
  );

  return (
    <div className="h-full overflow-y-auto p-6 text-text-primary">
      <div className="mx-auto flex max-w-4xl flex-col gap-4">
        <div className="rounded-xl bg-surface-primary-alt px-5 py-4">
          <h1 className="text-2xl font-semibold">{scope === null ? '' : title}</h1>
          <p className="mt-1 text-sm text-text-secondary">
            {isAdmin
              ? localize('com_mindstone_usage_hint_admin')
              : localize('com_mindstone_usage_hint_own')}
          </p>
        </div>

        <section className={card} aria-label={localize('com_mindstone_usage_filters')}>
          <div className="flex flex-wrap items-end gap-3">
            <label className="flex flex-col gap-1 text-sm">
              {localize('com_mindstone_usage_range')}
              <select
                className={input}
                value={range}
                data-testid="ms-usage-range"
                onChange={(e) => setRange(e.target.value as Range)}
              >
                <option value="7d">{localize('com_mindstone_usage_range_7d')}</option>
                <option value="30d">{localize('com_mindstone_usage_range_30d')}</option>
                <option value="month">{localize('com_mindstone_usage_range_month')}</option>
                <option value="all">{localize('com_mindstone_usage_range_all')}</option>
                <option value="custom">{localize('com_mindstone_usage_range_custom')}</option>
              </select>
            </label>
            {range === 'custom' && (
              <>
                <label className="flex flex-col gap-1 text-sm">
                  {localize('com_mindstone_usage_from')}
                  <input
                    type="date"
                    className={input}
                    value={custom.from}
                    onChange={(e) => setCustom((c) => ({ ...c, from: e.target.value }))}
                  />
                </label>
                <label className="flex flex-col gap-1 text-sm">
                  {localize('com_mindstone_usage_to')}
                  <input
                    type="date"
                    className={input}
                    value={custom.to}
                    onChange={(e) => setCustom((c) => ({ ...c, to: e.target.value }))}
                  />
                </label>
              </>
            )}
            <label className="flex flex-col gap-1 text-sm">
              {localize('com_mindstone_usage_purpose')}
              <select
                className={input}
                value={filters.purpose ?? ''}
                data-testid="ms-usage-purpose"
                onChange={(e) =>
                  setFilters((f) => ({ ...f, purpose: e.target.value || undefined }))
                }
              >
                <option value="">{localize('com_mindstone_usage_any')}</option>
                {PURPOSES.map((p) => (
                  <option key={p} value={p}>
                    {purposeLabel(p)}
                  </option>
                ))}
              </select>
            </label>
            <button type="button" className={secondary} onClick={() => void runExport('csv')}>
              {localize('com_mindstone_usage_export_csv')}
            </button>
            <button
              type="button"
              className={secondary}
              data-testid="ms-usage-export-docx"
              onClick={() => void runExport('docx')}
            >
              {localize('com_mindstone_usage_export_docx')}
            </button>
            <button
              type="button"
              className={secondary}
              data-testid="ms-usage-export-pdf"
              onClick={() => void runExport('pdf')}
            >
              {localize('com_mindstone_usage_export_pdf')}
            </button>
          </div>
          {activeFilters.length > 0 && (
            <div className="mt-3 flex flex-wrap gap-2" data-testid="ms-usage-active-filters">
              {activeFilters.map((key) => (
                <button
                  key={key}
                  type="button"
                  className="rounded-full border border-border-medium px-3 py-0.5 text-sm hover:bg-surface-hover"
                  aria-label={localize('com_mindstone_usage_clear_filter', {
                    0: `${key}: ${filters[key]}`,
                  })}
                  onClick={() => setFilters((f) => ({ ...f, [key]: undefined }))}
                >
                  {key === 'purpose' ? purposeLabel(filters[key] ?? '') : filters[key]} ×
                </button>
              ))}
            </div>
          )}
          {exportNote && (
            <p
              className={cn(
                'mt-2 text-sm',
                exportFailed ? 'text-status-error' : 'text-text-secondary',
              )}
              role={exportFailed ? 'alert' : 'status'}
              data-testid="ms-usage-export-note"
            >
              {exportNote}
            </p>
          )}
        </section>

        {(error !== null || scopeRefused) && (
          <div role="alert" className="flex flex-wrap items-center gap-3 text-status-error">
            <p data-testid="ms-usage-error">
              {/* The rows' own failure decides the words; the scope's refusal speaks alone. */}
              {limited || error === null
                ? localize('com_mindstone_usage_rate_limited')
                : error || localize('com_mindstone_usage_load_failed')}
            </p>
            <button
              type="button"
              className={secondary}
              data-testid="ms-usage-retry"
              disabled={loading}
              onClick={() => void retry()}
            >
              {localize('com_mindstone_usage_try_again')}
            </button>
          </div>
        )}

        {totals && (
          <section
            className="grid grid-cols-2 gap-3 md:grid-cols-4"
            aria-label={localize('com_mindstone_usage_totals')}
            data-testid="ms-usage-totals"
          >
            <div className={card}>
              <div className="text-sm text-text-secondary">
                {localize('com_mindstone_usage_cost')}
              </div>
              <div className="text-xl font-semibold" data-testid="ms-usage-cost">
                {costText(totals, words)}
              </div>
            </div>
            <div className={card}>
              <div className="text-sm text-text-secondary">
                {localize('com_mindstone_usage_reference_cost')}
              </div>
              <div className="text-xl font-semibold" data-testid="ms-usage-reference-cost">
                {totals.referenceCost === null ? '—' : money(totals.referenceCost)}
              </div>
            </div>
            <div className={card}>
              <div className="text-sm text-text-secondary">
                {localize('com_mindstone_usage_tokens')}
              </div>
              <div className="text-xl font-semibold">{count(totals.totalTokens)}</div>
              <div className="text-xs text-text-secondary">
                {localize('com_mindstone_usage_tokens_split', {
                  0: count(totals.inputTokens),
                  1: count(totals.outputTokens),
                  2: count(totals.cachedTokens),
                })}
              </div>
            </div>
            <div className={card}>
              <div className="text-sm text-text-secondary">
                {localize('com_mindstone_usage_calls')}
              </div>
              <div className="text-xl font-semibold" data-testid="ms-usage-calls-total">
                {count(totals.calls)}
              </div>
              {totals.estimatedCalls > 0 && (
                <div className="text-xs text-text-secondary">
                  {localize('com_mindstone_usage_estimated', { 0: count(totals.estimatedCalls) })}
                </div>
              )}
            </div>
          </section>
        )}
        {totals && (totals.pricing === 'partial' || totals.pricing === 'unpriced') && (
          <p className="text-sm text-text-warning" data-testid="ms-usage-unpriced-note">
            {localize('com_mindstone_usage_unpriced_note')}
          </p>
        )}
        {totals && totals.referenceCost !== null && (
          <p className="text-sm text-text-secondary">
            {localize('com_mindstone_usage_reference_note')}
          </p>
        )}

        <section className={card}>
          <div className="mb-3 flex flex-wrap gap-1" role="tablist">
            {VIEWS.filter((v) => !v.adminOnly || isAdmin).map((v) => (
              <button
                key={v.view}
                type="button"
                role="tab"
                aria-selected={view === v.view}
                data-testid={`ms-usage-view-${v.view}`}
                className={cn(
                  'rounded-lg px-3 py-1 text-sm hover:bg-surface-hover',
                  view === v.view &&
                    'bg-surface-active-alt font-medium shadow-[inset_3px_0_0_rgb(var(--accent-primary))]',
                )}
                onClick={() => setView(v.view)}
              >
                {localize(v.label)}
              </button>
            ))}
          </div>
          {view === 'conversation' && (
            <p className="mb-2 text-sm text-text-secondary">
              {localize('com_mindstone_usage_top_chats')}
            </p>
          )}
          {loading && groups.length === 0 && (
            <p className="text-text-secondary">{localize('com_mindstone_loading')}</p>
          )}
          {/* A refused or failed read is the banner's to say; it is never "no data". */}
          {!loading && groups.length === 0 && error === null && !scopeRefused && (
            <p className="text-text-secondary" data-testid="ms-usage-empty">
              {localize('com_mindstone_usage_empty')}
            </p>
          )}
          {groups.length > 0 && (
            <table className="w-full text-sm" data-testid="ms-usage-groups">
              <thead>
                <tr className="text-left text-text-secondary">
                  <th className="py-1 font-medium">
                    {localize(VIEWS.find((v) => v.view === view)!.label)}
                  </th>
                  <th className="py-1 text-right font-medium">
                    {localize('com_mindstone_usage_calls')}
                  </th>
                  <th className="py-1 text-right font-medium">
                    {localize('com_mindstone_usage_tokens')}
                  </th>
                  <th className="py-1 text-right font-medium">
                    {localize('com_mindstone_usage_cost')}
                  </th>
                </tr>
              </thead>
              <tbody>
                {groups.map((group) => (
                  <tr key={group.key ?? '(none)'} className="border-t border-border-light">
                    <td className="py-1.5">
                      {group.key === null ? (
                        <span className="text-text-secondary" data-testid="ms-usage-none">
                          {groupLabel(null)}
                        </span>
                      ) : (
                        <button
                          type="button"
                          className="break-all text-left text-link underline hover:text-link-hover"
                          onClick={() => drill(group)}
                        >
                          {groupLabel(group.key)}
                        </button>
                      )}
                    </td>
                    <td className="py-1.5 text-right">{count(group.calls)}</td>
                    <td className="py-1.5 text-right">{count(group.totalTokens)}</td>
                    <td className="py-1.5 text-right">
                      {costText(group, words)}
                      {group.referenceCost !== null && (
                        <div className="text-xs text-text-secondary">
                          {localize('com_mindstone_usage_would_be', {
                            0: money(group.referenceCost),
                          })}
                        </div>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          {truncated && (
            <p className="mt-2 text-sm text-text-secondary">
              {localize('com_mindstone_usage_days_truncated')}
            </p>
          )}
          {next && loaded.for === rowsKey && (
            <button
              type="button"
              className={cn(secondary, 'mt-3')}
              disabled={loading}
              onClick={() => void loadMore()}
            >
              {localize('com_mindstone_usage_more')}
            </button>
          )}
        </section>
        {isAdmin && <UsagePrices onSaved={() => void loadRef.current()} />}
      </div>
    </div>
  );
}
