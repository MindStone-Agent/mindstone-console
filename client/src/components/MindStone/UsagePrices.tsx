/**
 * The price table on the admin Usage page (MindStone-Agent #323). Every model the ledger has seen, the
 * unpriced first, and each priced model's price, source and date. An admin prices a model, changes or
 * removes a price; the whole table is saved with PUT on the table's own route against the table as it
 * was read (its etag as If-Match), so a change made elsewhere in the meantime is refused, never
 * overwritten. The table is read there unmasked: a price source is a citation, and the gateway refuses
 * one that holds a credential. Costs are worked out when the report is read, so a new price costs past
 * calls too: the report reloads after.
 *
 * Saving a price needs no advanced-settings permission (the gateway's rule).
 */
import { useCallback, useEffect, useState } from 'react';
import { request } from 'librechat-data-provider';
import type { DraftProblem, PriceDraft, SeenModel, UsagePrice } from './priceTable';
import type { TranslationKeys } from '~/hooks';
import { draftFor, draftToPrice, priceRows, withPrice, withoutPrice } from './priceTable';
import { USAGE_BASE, count, isRateLimited, money } from './usageReport';
import { useLocalize } from '~/hooks';

/** The price table's own route: read and saved whole, unmasked (MindStone-Agent #323). */
const PRICES_URL = '/api/mindstone/admin/usage/prices';
const card = 'rounded-xl border border-border-medium bg-surface-primary p-4';
const input =
  'w-full rounded border border-border-medium bg-surface-primary px-2 py-1 text-sm text-text-primary';
const secondary =
  'rounded border border-accent-primary px-3 py-1 text-sm text-accent-primary hover:bg-surface-hover disabled:opacity-50';

const PROBLEM_LABELS: Record<DraftProblem, TranslationKeys> = {
  model: 'com_mindstone_prices_bad_model',
  input: 'com_mindstone_prices_bad_input',
  output: 'com_mindstone_prices_bad_output',
  cached: 'com_mindstone_prices_bad_cached',
  cacheWrite: 'com_mindstone_prices_bad_cache_write',
  source: 'com_mindstone_prices_bad_source',
  asOf: 'com_mindstone_prices_bad_as_of',
};

function errorText(error: unknown): string | undefined {
  const data = (error as { response?: { data?: { error?: unknown } } })?.response?.data;
  return typeof data?.error === 'string' ? data.error : undefined;
}

/** The gateway's reasons for a refused save (a 422's `errors`), each in its own words. */
function errorDetails(error: unknown): string[] {
  const errors = (error as { response?: { data?: { errors?: unknown } } })?.response?.data?.errors;
  if (!Array.isArray(errors)) return [];
  return errors
    .map((item) => (item as { error?: unknown })?.error)
    .filter((item): item is string => typeof item === 'string' && item !== '');
}

function statusOf(error: unknown): number | undefined {
  return (error as { response?: { status?: number } })?.response?.status;
}

/** Today in UTC, as the gateway's dates are. */
function today(): string {
  return new Date().toISOString().slice(0, 10);
}

export default function UsagePrices({ onSaved }: { onSaved: () => void }) {
  const localize = useLocalize();
  const [seen, setSeen] = useState<SeenModel[] | null>(null);
  const [prices, setPrices] = useState<UsagePrice[]>([]);
  const [etag, setEtag] = useState<string | undefined>(undefined);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [loadLimited, setLoadLimited] = useState(false);
  const [editing, setEditing] = useState<PriceDraft | null>(null);
  const [problems, setProblems] = useState<DraftProblem[]>([]);
  const [saving, setSaving] = useState(false);
  const [result, setResult] = useState<{ ok: boolean; text: string; details?: string[] } | null>(
    null,
  );

  const load = useCallback(async () => {
    try {
      const [models, table] = await Promise.all([
        request.get<{ models?: SeenModel[] }>(`${USAGE_BASE}/models`),
        request.get<{ prices?: UsagePrice[]; etag?: string }>(PRICES_URL),
      ]);
      setSeen(Array.isArray(models?.models) ? models.models : []);
      setPrices(Array.isArray(table?.prices) ? table.prices : []);
      setEtag(table?.etag);
      setLoadError(null);
      setLoadLimited(false);
    } catch (error) {
      // The table and the models last read stay on screen: only the refusal is added.
      setLoadLimited(isRateLimited(error));
      setLoadError(errorText(error) ?? '');
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  /** Saves the whole table against the config as it was read; the gateway checks it entry by entry. */
  const save = async (next: UsagePrice[], done: string) => {
    setSaving(true);
    setResult(null);
    try {
      const query = etag ? `?ifMatch=${encodeURIComponent(etag)}` : '';
      await request.put(`${PRICES_URL}${query}`, { prices: next });
      setEditing(null);
      setResult({ ok: true, text: done });
      await load();
      onSaved();
    } catch (error) {
      const status = statusOf(error);
      let text: string;
      if (status === 412) text = localize('com_mindstone_prices_stale');
      else if (status === 403) text = localize('com_mindstone_prices_forbidden');
      else text = `${localize('com_mindstone_prices_not_saved')} ${errorText(error) ?? ''}`.trim();
      setResult({ ok: false, text, details: errorDetails(error) });
      // Changed elsewhere: read it again, so the next save is against the table as it is now.
      if (status === 412) void load();
    } finally {
      setSaving(false);
    }
  };

  const submit = () => {
    if (!editing) return;
    const { price, problems: found } = draftToPrice(editing);
    setProblems(found);
    if (!price) return;
    void save(withPrice(prices, price), localize('com_mindstone_prices_saved', { 0: price.model }));
  };

  const set = (field: keyof PriceDraft, value: string | boolean) =>
    setEditing((draft) => (draft ? { ...draft, [field]: value } : draft));

  const rows = seen ? priceRows(seen, prices) : [];

  return (
    <section className={card} aria-labelledby="ms-prices-title" data-testid="ms-prices">
      <h2 id="ms-prices-title" className="text-lg font-medium">
        {localize('com_mindstone_prices_title')}
      </h2>
      <p className="mb-3 text-sm text-text-secondary">{localize('com_mindstone_prices_hint')}</p>
      {loadError !== null && (
        <p role="alert" className="text-status-error" data-testid="ms-prices-error">
          {loadLimited
            ? localize('com_mindstone_usage_rate_limited')
            : loadError || localize('com_mindstone_prices_load_failed')}
        </p>
      )}
      {result && (
        <div
          role={result.ok ? 'status' : 'alert'}
          className={
            result.ok ? 'mb-2 text-sm text-status-success' : 'mb-2 text-sm text-status-error'
          }
          data-testid="ms-prices-result"
        >
          {result.text}
          {result.details && result.details.length > 0 && (
            <ul className="list-inside list-disc" data-testid="ms-prices-result-details">
              {result.details.map((detail, index) => (
                <li key={index}>{detail}</li>
              ))}
            </ul>
          )}
        </div>
      )}
      {seen && rows.length === 0 && (
        <p className="text-sm text-text-secondary">{localize('com_mindstone_prices_none')}</p>
      )}
      {rows.length > 0 && (
        <table className="w-full text-sm" data-testid="ms-prices-table">
          <thead>
            <tr className="text-left text-text-secondary">
              <th className="py-1 font-medium">{localize('com_mindstone_usage_model')}</th>
              <th className="py-1 text-right font-medium">
                {localize('com_mindstone_usage_calls')}
              </th>
              <th className="py-1 font-medium">{localize('com_mindstone_prices_price')}</th>
              <th className="py-1" />
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr key={row.model} className="border-t border-border-light align-top">
                <td className="break-all py-1.5">{row.model}</td>
                <td className="py-1.5 text-right">{count(row.calls)}</td>
                <td className="py-1.5" data-testid={`ms-prices-price-${row.model}`}>
                  {row.price ? (
                    <>
                      {localize('com_mindstone_prices_in_out', {
                        0: money(row.price.input),
                        1: money(row.price.output),
                      })}
                      {row.price.referencePrice && (
                        <span className="ml-1 text-text-secondary">
                          {localize('com_mindstone_prices_reference')}
                        </span>
                      )}
                      <div className="text-xs text-text-secondary">
                        {localize('com_mindstone_prices_from', {
                          0: row.price.source,
                          1: row.price.asOf,
                        })}
                      </div>
                    </>
                  ) : (
                    <span className="text-text-warning">
                      {localize('com_mindstone_usage_unpriced')}
                    </span>
                  )}
                </td>
                <td className="py-1.5 text-right">
                  <button
                    type="button"
                    className={secondary}
                    disabled={saving}
                    data-testid={`ms-prices-edit-${row.model}`}
                    onClick={() => {
                      setProblems([]);
                      setResult(null);
                      setEditing(draftFor(row.model, row.price, today()));
                    }}
                  >
                    {row.price
                      ? localize('com_mindstone_prices_change')
                      : localize('com_mindstone_prices_set')}
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}

      {editing && (
        <form
          className="mt-4 flex flex-col gap-3 rounded-lg border border-border-medium p-3"
          data-testid="ms-prices-form"
          onSubmit={(event) => {
            event.preventDefault();
            submit();
          }}
        >
          <h3 className="font-medium">
            {localize('com_mindstone_prices_form_title', { 0: editing.model })}
          </h3>
          <p className="text-xs text-text-secondary">{localize('com_mindstone_prices_units')}</p>
          <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
            {(
              [
                ['input', 'com_mindstone_prices_input'],
                ['output', 'com_mindstone_prices_output'],
                ['cached', 'com_mindstone_prices_cached'],
                ['cacheWrite', 'com_mindstone_prices_cache_write'],
              ] as const
            ).map(([field, label]) => (
              <label key={field} className="flex flex-col gap-1 text-sm">
                {localize(label)}
                <input
                  className={input}
                  inputMode="decimal"
                  value={editing[field]}
                  aria-invalid={problems.includes(field)}
                  onChange={(event) => set(field, event.target.value)}
                />
              </label>
            ))}
          </div>
          <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
            <label className="flex flex-col gap-1 text-sm md:col-span-2">
              {localize('com_mindstone_prices_source')}
              <input
                className={input}
                value={editing.source}
                aria-invalid={problems.includes('source')}
                onChange={(event) => set('source', event.target.value)}
              />
            </label>
            <label className="flex flex-col gap-1 text-sm">
              {localize('com_mindstone_prices_as_of')}
              <input
                type="date"
                className={input}
                value={editing.asOf}
                aria-invalid={problems.includes('asOf')}
                onChange={(event) => set('asOf', event.target.value)}
              />
            </label>
          </div>
          <label className="flex items-center gap-2 text-sm">
            <input
              type="checkbox"
              checked={editing.referencePrice}
              onChange={(event) => set('referencePrice', event.target.checked)}
            />
            {localize('com_mindstone_prices_reference_label')}
          </label>
          {problems.length > 0 && (
            <ul
              role="alert"
              className="list-inside list-disc text-sm text-status-error"
              data-testid="ms-prices-problems"
            >
              {problems.map((problem) => (
                <li key={problem}>{localize(PROBLEM_LABELS[problem])}</li>
              ))}
            </ul>
          )}
          <div className="flex flex-wrap gap-2">
            <button
              type="submit"
              className="rounded bg-surface-submit px-3 py-1 text-sm text-white disabled:opacity-50"
              disabled={saving}
              data-testid="ms-prices-save"
            >
              {localize('com_mindstone_prices_save')}
            </button>
            {prices.some((entry) => entry.model === editing.model) && (
              <button
                type="button"
                className={secondary}
                disabled={saving}
                data-testid="ms-prices-remove"
                onClick={() =>
                  void save(
                    withoutPrice(prices, editing.model),
                    localize('com_mindstone_prices_removed', { 0: editing.model }),
                  )
                }
              >
                {localize('com_mindstone_prices_remove')}
              </button>
            )}
            <button
              type="button"
              className={secondary}
              disabled={saving}
              onClick={() => setEditing(null)}
            >
              {localize('com_mindstone_prices_cancel')}
            </button>
          </div>
        </form>
      )}
    </section>
  );
}
