/**
 * How a learned memory has been used (MindStone-Agent #188), on its row in "What I learned": read only,
 * from the gateway's own record, never a question to the owner.
 *
 * The row's numbers come with the learned list (each item's `weights` and `recentWeightChanges`); "Show
 * history" reads the memory's latest changes again from GET memory/weights?id=<memoryId>. Plain labels:
 * times used (hits), prevented a mistake (prevented), last used (last_applied), marked important
 * (critical), marked long-lasting (evergreen), fades by half every N days (half_life_days). A change
 * says who made it (the agent, automatically, or the owner's settings), what changed and why.
 *
 * An older gateway sends none of these fields: then nothing here is shown, never an error. A field the
 * gateway left out is left out here too.
 */
import { useState } from 'react';
import { request } from 'librechat-data-provider';
import type { TranslationKeys } from '~/hooks';
import { visibleText } from './visibleText';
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
};

/** One change from the gateway's weight log, as its admin routes show it. */
export type WeightChange = {
  at?: string;
  source?: string;
  changes?: Record<string, { delta?: number; total?: number; value?: unknown } | undefined>;
  turnId?: string;
  reason?: string;
};

const SOURCE_LABELS: Record<string, TranslationKeys> = {
  agent: 'com_mindstone_weights_source_agent',
  auto: 'com_mindstone_weights_source_auto',
  owner: 'com_mindstone_weights_source_owner',
};

const REASON_LABELS: Record<string, TranslationKeys> = {
  memory_read: 'com_mindstone_weights_reason_memory_read',
  decision_used_and_depended: 'com_mindstone_weights_reason_decision',
};

const isCount = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value) && value >= 0;

/** A stored time in the admin's own locale; anything that isn't a time is shown as it came. */
function shownTime(value: string): string {
  const time = new Date(value);
  return Number.isNaN(time.getTime()) ? visibleText(value) : time.toLocaleString();
}

/** The fields worth a line, in a fixed order; absent or malformed ones are left out. */
function weightLines(
  weights: MemoryWeightFields,
  localize: ReturnType<typeof useLocalize>,
): Array<{ key: string; text: string }> {
  const lines: Array<{ key: string; text: string }> = [];
  if (isCount(weights.hits)) {
    lines.push({
      key: 'hits',
      text: localize('com_mindstone_weights_hits', { 0: String(weights.hits) }),
    });
  }
  if (isCount(weights.prevented)) {
    lines.push({
      key: 'prevented',
      text: localize('com_mindstone_weights_prevented', { 0: String(weights.prevented) }),
    });
  }
  if (typeof weights.last_applied === 'string' && weights.last_applied.trim()) {
    lines.push({
      key: 'last',
      text: localize('com_mindstone_weights_last_used', { 0: shownTime(weights.last_applied) }),
    });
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
  const hits = fields.hits;
  if (hits && typeof hits.delta === 'number' && Number.isFinite(hits.delta)) {
    parts.push(localize('com_mindstone_weights_change_hits', { 0: signed(hits.delta) }));
  }
  const prevented = fields.prevented;
  if (prevented && typeof prevented.delta === 'number' && Number.isFinite(prevented.delta)) {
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
    const value = fields.half_life_days.value;
    parts.push(
      isCount(value)
        ? localize('com_mindstone_weights_change_half_life', { 0: String(value) })
        : localize('com_mindstone_weights_change_half_life_cleared'),
    );
  }
  if (parts.length === 0 && fields.last_applied) {
    parts.push(localize('com_mindstone_weights_change_last_used'));
  }
  return parts.join(', ');
}

function ChangeList({ changes, testId }: { changes: WeightChange[]; testId: string }) {
  const localize = useLocalize();
  const rows = changes
    .map((change) => ({ change, what: changeText(change, localize) }))
    .filter((row) => row.what !== '');
  if (rows.length === 0) {
    return null;
  }
  return (
    <ul className="mt-1 flex flex-col gap-0.5 text-xs text-text-secondary" data-testid={testId}>
      {rows.map(({ change, what }, index) => {
        const source = change.source ? SOURCE_LABELS[change.source] : undefined;
        const reason = change.reason ? REASON_LABELS[change.reason] : undefined;
        return (
          <li key={`${change.at ?? ''}-${index}`} data-testid="ms-weights-change">
            {change.at && <span>{shownTime(change.at)}: </span>}
            {change.source && (
              <span>{source ? localize(source) : visibleText(change.source)}: </span>
            )}
            <span>{what}</span>
            {change.reason && (
              <span> ({reason ? localize(reason) : visibleText(change.reason)})</span>
            )}
          </li>
        );
      })}
    </ul>
  );
}

/** At most this many of the list's changes are shown before "Show history". */
const SHOWN_CHANGES = 3;

export default function MemoryWeights({
  memoryId,
  weights,
  recentWeightChanges,
}: {
  memoryId?: unknown;
  weights?: unknown;
  recentWeightChanges?: unknown;
}) {
  const localize = useLocalize();
  const [history, setHistory] = useState<WeightChange[] | null>(null);
  const [loading, setLoading] = useState(false);
  const [historyError, setHistoryError] = useState(false);

  // An older gateway: no weights on the item, so nothing at all is shown.
  if (!weights || typeof weights !== 'object' || Array.isArray(weights)) {
    return null;
  }
  const fields = weights as MemoryWeightFields;
  const lines = weightLines(fields, localize);
  const listed = Array.isArray(recentWeightChanges)
    ? (recentWeightChanges as WeightChange[]).filter(
        (change) => change && typeof change === 'object',
      )
    : [];
  const id = typeof memoryId === 'string' && memoryId ? memoryId : undefined;
  // A memory nothing has used yet has none of the three (the gateway writes them only on a use).
  const everUsed =
    isCount(fields.hits) ||
    isCount(fields.prevented) ||
    (typeof fields.last_applied === 'string' && fields.last_applied.trim() !== '');

  const showHistory = async () => {
    if (!id) return;
    setLoading(true);
    setHistoryError(false);
    try {
      const answer = await request.get<{ recentWeightChanges?: unknown }>(
        `${BASE}/memory/weights?id=${encodeURIComponent(id)}`,
      );
      setHistory(
        Array.isArray(answer?.recentWeightChanges)
          ? (answer.recentWeightChanges as WeightChange[]).filter(
              (change) => change && typeof change === 'object',
            )
          : [],
      );
    } catch {
      setHistoryError(true);
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="flex flex-col gap-0.5" data-testid="ms-weights">
      {!everUsed ? (
        <p className="text-xs text-text-secondary" data-testid="ms-weights-unused">
          {localize('com_mindstone_weights_not_used')}
          {lines.length > 0 && ` ${lines.map((line) => line.text).join(' · ')}`}
        </p>
      ) : (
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
      )}
      {history === null && listed.length > 0 && (
        <ChangeList changes={listed.slice(0, SHOWN_CHANGES)} testId="ms-weights-recent" />
      )}
      {history !== null &&
        (history.length > 0 ? (
          <ChangeList changes={history} testId="ms-weights-history" />
        ) : (
          <p className="text-xs text-text-secondary" data-testid="ms-weights-history-empty">
            {localize('com_mindstone_weights_history_empty')}
          </p>
        ))}
      {id && history === null && (
        <button
          type="button"
          className={`${link} self-start`}
          disabled={loading}
          onClick={() => void showHistory()}
          data-testid="ms-weights-show-history"
        >
          {localize('com_mindstone_weights_show_history')}
        </button>
      )}
      {historyError && (
        <p className="text-xs text-text-secondary" data-testid="ms-weights-history-unavailable">
          {localize('com_mindstone_weights_history_unavailable')}
        </p>
      )}
    </div>
  );
}
