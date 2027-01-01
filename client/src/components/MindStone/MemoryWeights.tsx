/**
 * How a learned memory has been used (MindStone-Agent #188), on its row in "What I learned": read only,
 * from the gateway's own record, never a question to the owner.
 *
 * The row's numbers come with the learned list (each item's `weights` and `recentWeightChanges`); "Show
 * history" reads the memory's latest changes again from GET memory/weights?id=<memoryId>. Plain labels:
 * times used (hits), prevented a mistake (prevented), last used (last_applied), marked important
 * (critical), marked long-lasting (evergreen), fades by half every N days (half_life_days), and "Last recalled: <how
 * long ago>, rank N, similarity S" from the memory's latest auto-recall (lastRecalled). A change
 * says who made it (the agent, automatically, the owner's settings, or the owner's own mark from a chat), what
 * changed and why.
 *
 * An older gateway sends none of these fields: then nothing here is shown, never an error. Once the gateway sends
 * weights, the two counts always show (an absent count is 0: the gateway writes one only on a use); any other field
 * the gateway left out is left out here too.
 */
import { Component, useId, useState, type ReactNode } from 'react';
import { request } from 'librechat-data-provider';
import type { TranslationKeys } from '~/hooks';
import { useLocalize } from '~/hooks';

const BASE = '/api/mindstone/admin';
const link =
  'text-sm text-text-secondary underline hover:text-text-primary disabled:opacity-50 disabled:no-underline';

/** The ranker's fields as the gateway reports them (mindstone-core memory/experiential-weights.ts). */
export type MemoryWeightFields = {
  hits?: number;
  prevented?: number;
  last_applied?: string;
  critical?: boolean;
  evergreen?: boolean;
  half_life_days?: number;
  /** Its latest auto-recall (MindStone-Agent #188 follow-up): when, its final rank, its similarity and score. */
  lastRecalled?: { at?: string; rank?: number; similarity?: number; score?: number };
};

/** One change from the gateway's weight log, as its admin routes show it. */
export type WeightChange = {
  at?: string;
  source?: string;
  changes?: Record<string, { delta?: number; total?: number; value?: unknown } | undefined>;
  turnId?: string;
  reason?: string;
};

const SOURCE_LABELS: Readonly<Record<string, TranslationKeys>> = {
  agent: 'com_mindstone_weights_source_agent',
  auto: 'com_mindstone_weights_source_auto',
  owner: 'com_mindstone_weights_source_owner',
};

const REASON_LABELS: Readonly<Record<string, TranslationKeys>> = {
  memory_read: 'com_mindstone_weights_reason_memory_read',
  decision_used_and_depended: 'com_mindstone_weights_reason_decision',
  owner_helped: 'com_mindstone_weights_reason_owner_helped',
  owner_prevented: 'com_mindstone_weights_reason_owner_prevented',
};

/**
 * A person's own mark from the chat (console #432): an `owner` change with one of these reasons reads "Your mark"
 * and says which mark it was. These reasons are named only on an `owner` change; an owner change with any other
 * reason, or none (a settings change), still reads "Your settings".
 */
const OWNER_MARK_REASONS: ReadonlySet<string> = new Set(['owner_helped', 'owner_prevented']);

/** Who made a change and why, as the history line names them. */
function changeLabels(change: WeightChange): {
  source: TranslationKeys;
  reason: TranslationKeys | undefined;
} {
  const reason = change.reason;
  const ownerMark = change.source === 'owner' && OWNER_MARK_REASONS.has(reason ?? '');
  // A source this page doesn't know is shown under a neutral label; a reason it doesn't know is left out.
  const source = ownerMark
    ? 'com_mindstone_weights_source_owner_mark'
    : (ownLabel(SOURCE_LABELS, change.source ?? '') ?? 'com_mindstone_weights_source_other');
  const named = reason && (ownerMark || !OWNER_MARK_REASONS.has(reason));
  return { source, reason: named ? ownLabel(REASON_LABELS, reason) : undefined };
}

/** A count as the page shows one: a whole number, 0 or more. Anything else is treated as absent. */
const isCount = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;

/** A similarity or score: a finite number, 0 or more. */
const isMeasure = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value) && value >= 0;

/** A label for a key, from the table's own entries only (never through the prototype: `__proto__`, `toString`). */
function ownLabel(
  table: Readonly<Record<string, TranslationKeys>>,
  key: string,
): TranslationKeys | undefined {
  return Object.hasOwn(table, key) ? table[key] : undefined;
}

const isPlainObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && Object.getPrototypeOf(value) === Object.prototype;

/**
 * A change as the page uses it, or undefined: a plain object whose `at` and `source` are strings, whose `reason` (when
 * there is one) is a string, and whose `changes` is a plain object of plain objects. Anything else (an older or newer
 * gateway's shape, or a corrupt log line) is dropped, so it can never break the row.
 */
function validChange(value: unknown): WeightChange | undefined {
  if (!isPlainObject(value)) return undefined;
  if (typeof value.at !== 'string' || typeof value.source !== 'string') return undefined;
  if (value.reason !== undefined && typeof value.reason !== 'string') return undefined;
  if (!isPlainObject(value.changes)) return undefined;
  // A null-prototype map, and never a prototype key: a field named __proto__ can't reach Object.prototype.
  const changes: NonNullable<WeightChange['changes']> = Object.create(null);
  for (const [field, change] of Object.entries(value.changes)) {
    if (field === '__proto__' || field === 'constructor' || field === 'prototype') continue;
    if (isPlainObject(change)) {
      changes[field] = change as { delta?: number; total?: number; value?: unknown };
    }
  }
  return {
    at: value.at,
    source: value.source,
    changes,
    ...(typeof value.reason === 'string' ? { reason: value.reason } : {}),
  };
}

function validChanges(value: unknown): WeightChange[] {
  return Array.isArray(value)
    ? value.map(validChange).filter((change): change is WeightChange => change !== undefined)
    : [];
}

/** A stored time in the admin's own locale; undefined for anything that isn't a time (then no time is shown). */
function shownTime(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const time = new Date(value);
  return Number.isNaN(time.getTime()) ? undefined : time.toLocaleString();
}

/** How long ago a time was, in the admin's own locale ("2 hours ago"); undefined for anything that isn't a time. */
export function relativeTime(value: string, now: number = Date.now()): string | undefined {
  const at = new Date(value).getTime();
  if (Number.isNaN(at)) return undefined;
  const seconds = Math.round((at - now) / 1000);
  const format = new Intl.RelativeTimeFormat(undefined, { numeric: 'auto' });
  const units: Array<[Intl.RelativeTimeFormatUnit, number]> = [
    ['day', 86_400],
    ['hour', 3_600],
    ['minute', 60],
  ];
  for (const [unit, size] of units) {
    if (Math.abs(seconds) >= size) return format.format(Math.round(seconds / size), unit);
  }
  return format.format(seconds, 'second');
}

/** The last-recall line, when the gateway sent a whole one: "Last recalled: <how long ago>, rank N, similarity S". */
function lastRecalledText(
  last: MemoryWeightFields['lastRecalled'],
  localize: ReturnType<typeof useLocalize>,
): string | undefined {
  if (!last || typeof last !== 'object' || typeof last.at !== 'string') return undefined;
  const when = relativeTime(last.at);
  const rank = last.rank;
  const similarity = last.similarity;
  // A similarity outside 0..1 isn't one the gateway gives: left out.
  if (
    when === undefined ||
    !isCount(rank) ||
    rank < 1 ||
    !isMeasure(similarity) ||
    similarity > 1
  ) {
    return undefined;
  }
  return localize('com_mindstone_weights_last_recalled', {
    0: when,
    1: String(Math.round(rank)),
    2: similarity.toFixed(2),
  });
}

/** The fields worth a line, in a fixed order; absent or malformed ones are left out. */
function weightLines(
  weights: MemoryWeightFields,
  localize: ReturnType<typeof useLocalize>,
): Array<{ key: string; text: string }> {
  const lines: Array<{ key: string; text: string }> = [];
  // The two counts always show once the gateway reports weights: the gateway writes them only on a use, so an
  // absent (or malformed) count is 0 times so far, and "0" says that more plainly than leaving the line out.
  lines.push({
    key: 'hits',
    text: localize('com_mindstone_weights_hits', {
      0: String(isCount(weights.hits) ? weights.hits : 0),
    }),
  });
  lines.push({
    key: 'prevented',
    text: localize('com_mindstone_weights_prevented', {
      0: String(isCount(weights.prevented) ? weights.prevented : 0),
    }),
  });
  const lastUsed = shownTime(weights.last_applied);
  if (lastUsed !== undefined) {
    lines.push({ key: 'last', text: localize('com_mindstone_weights_last_used', { 0: lastUsed }) });
  }
  if (weights.critical === true) {
    lines.push({ key: 'critical', text: localize('com_mindstone_weights_critical') });
  }
  if (weights.evergreen === true) {
    lines.push({ key: 'evergreen', text: localize('com_mindstone_weights_evergreen') });
  }
  if (isCount(weights.half_life_days) && weights.half_life_days > 0) {
    lines.push({
      key: 'half',
      text: localize('com_mindstone_weights_half_life', { 0: String(weights.half_life_days) }),
    });
  }
  return lines;
}

/** What one change did, in words: each changed field once (last_applied only when nothing else changed). */
function changeText(change: WeightChange, localize: ReturnType<typeof useLocalize>): string {
  const parts: string[] = [];
  const fields = change.changes ?? {};
  const signed = (delta: number) => (delta > 0 ? `+${delta}` : String(delta));
  const isDelta = (value: unknown): value is number =>
    typeof value === 'number' && Number.isSafeInteger(value) && value !== 0;
  const hits = fields.hits;
  if (hits && isDelta(hits.delta)) {
    parts.push(localize('com_mindstone_weights_change_hits', { 0: signed(hits.delta) }));
  }
  const prevented = fields.prevented;
  if (prevented && isDelta(prevented.delta)) {
    parts.push(localize('com_mindstone_weights_change_prevented', { 0: signed(prevented.delta) }));
  }
  if (fields.critical && typeof fields.critical.value === 'boolean') {
    parts.push(
      localize(
        fields.critical.value
          ? 'com_mindstone_weights_change_critical_on'
          : 'com_mindstone_weights_change_critical_off',
      ),
    );
  }
  if (fields.evergreen && typeof fields.evergreen.value === 'boolean') {
    parts.push(
      localize(
        fields.evergreen.value
          ? 'com_mindstone_weights_change_evergreen_on'
          : 'com_mindstone_weights_change_evergreen_off',
      ),
    );
  }
  if (fields.half_life_days) {
    // A number of days set it; null set it back to the default; anything else is left out.
    const value = fields.half_life_days.value;
    if (isCount(value) && value > 0) {
      parts.push(localize('com_mindstone_weights_change_half_life', { 0: String(value) }));
    } else if (value === null) {
      parts.push(localize('com_mindstone_weights_change_half_life_cleared'));
    }
  }
  if (parts.length === 0 && fields.last_applied) {
    parts.push(localize('com_mindstone_weights_change_last_used'));
  }
  return parts.join(', ');
}

function ChangeList({
  changes,
  testId,
  id,
}: {
  changes: WeightChange[];
  testId: string;
  id?: string;
}) {
  const localize = useLocalize();
  const rows = changes
    .map((change) => ({ change, what: changeText(change, localize) }))
    .filter((row) => row.what !== '');
  if (rows.length === 0) {
    return null;
  }
  return (
    <ul
      id={id}
      className="mt-1 flex flex-col gap-0.5 text-xs text-text-secondary"
      data-testid={testId}
    >
      {rows.map(({ change, what }, index) => {
        const when = shownTime(change.at);
        const { source, reason } = changeLabels(change);
        return (
          <li key={`${change.at ?? ''}-${index}`} data-testid="ms-weights-change">
            {when !== undefined && <span>{when}: </span>}
            <span>{localize(source)}: </span>
            <span>{what}</span>
            {reason && <span> ({localize(reason)})</span>}
          </li>
        );
      })}
    </ul>
  );
}

/** The row shows at most this many of its latest changes; "Show history" appears only when there are more. */
export const SHOWN_CHANGES = 2;

type MemoryWeightsProps = { memoryId?: unknown; weights?: unknown; recentWeightChanges?: unknown };

/**
 * Keeps a row's weights from ever taking the Memory page down: if rendering them throws (a shape no check above
 * foresaw), the row shows the memory without them, quietly (no alert: nothing here asks the owner anything).
 */
export class WeightsErrorBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  componentDidCatch(error: Error) {
    console.error("[mindstone] a memory's weights could not be shown:", error);
  }

  render() {
    return this.state.failed ? null : this.props.children;
  }
}

/** What the boundary is keyed on, so it starts over (a failed row tries again) when the row's data changes. */
function dataSignature(props: MemoryWeightsProps): string {
  try {
    return `${String(props.memoryId)}|${JSON.stringify([props.weights, props.recentWeightChanges])}`;
  } catch {
    return String(props.memoryId);
  }
}

export default function MemoryWeights(props: MemoryWeightsProps) {
  return (
    <WeightsErrorBoundary key={dataSignature(props)}>
      <MemoryWeightsView {...props} />
    </WeightsErrorBoundary>
  );
}

function MemoryWeightsView({ memoryId, weights, recentWeightChanges }: MemoryWeightsProps) {
  const localize = useLocalize();
  const historyId = useId();
  const [history, setHistory] = useState<WeightChange[] | null>(null);
  const [expanded, setExpanded] = useState(false);
  const [loading, setLoading] = useState(false);
  const [historyError, setHistoryError] = useState(false);

  // An older gateway: no weights on the item, so nothing at all is shown.
  if (!isPlainObject(weights)) {
    return null;
  }
  const fields = weights as MemoryWeightFields;
  const lines = weightLines(fields, localize);
  // Only changes the page can say something about count: they are what's shown, and what decides the toggle.
  const listed = validChanges(recentWeightChanges).filter(
    (change) => changeText(change, localize) !== '',
  );
  const id = typeof memoryId === 'string' && memoryId ? memoryId : undefined;
  const lastRecalled = lastRecalledText(fields.lastRecalled, localize);

  /** Show history reads the latest changes again; Hide history goes back to the row's own few. */
  const toggleHistory = async () => {
    if (!id) return;
    if (expanded) {
      setExpanded(false);
      return;
    }
    setExpanded(true);
    setLoading(true);
    setHistoryError(false);
    // A list from an earlier opening never shows beside this opening's error.
    setHistory(null);
    try {
      const answer = await request.get<{ recentWeightChanges?: unknown }>(
        `${BASE}/memory/weights?id=${encodeURIComponent(id)}`,
      );
      setHistory(validChanges(answer?.recentWeightChanges));
    } catch {
      setHistoryError(true);
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="flex flex-col gap-0.5" data-testid="ms-weights">
      <p
        className="flex flex-wrap gap-x-3 text-xs text-text-secondary"
        data-testid="ms-weights-fields"
      >
        {lines.map((line) => (
          <span key={line.key} data-testid={`ms-weights-${line.key}`}>
            {line.text}
          </span>
        ))}
      </p>
      {lastRecalled && (
        <p className="text-xs text-text-secondary" data-testid="ms-weights-last-recalled">
          {lastRecalled}
        </p>
      )}
      {!expanded && listed.length > 0 && (
        <ChangeList changes={listed.slice(0, SHOWN_CHANGES)} testId="ms-weights-recent" />
      )}
      {expanded && (
        // Always there while expanded (loading, error, empty or the list), so aria-controls points at it.
        <div id={historyId} data-testid="ms-weights-history-region">
          {history !== null &&
            (history.length > 0 ? (
              <ChangeList changes={history} testId="ms-weights-history" />
            ) : (
              <p className="text-xs text-text-secondary" data-testid="ms-weights-history-empty">
                {localize('com_mindstone_weights_history_empty')}
              </p>
            ))}
          {historyError && (
            <p className="text-xs text-text-secondary" data-testid="ms-weights-history-unavailable">
              {localize('com_mindstone_weights_history_unavailable')}
            </p>
          )}
        </div>
      )}
      {id && listed.length > SHOWN_CHANGES && (
        <button
          type="button"
          className={`${link} self-start`}
          disabled={loading}
          aria-expanded={expanded}
          aria-controls={historyId}
          onClick={() => void toggleHistory()}
          data-testid="ms-weights-show-history"
        >
          {localize(
            expanded ? 'com_mindstone_weights_hide_history' : 'com_mindstone_weights_show_history',
          )}
        </button>
      )}
    </div>
  );
}
