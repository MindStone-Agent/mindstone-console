/**
 * Learning from conversations on the Memory page (MindStone-Agent #317): first, always, that the agent
 * saves what the owner tells it (memory_save, no decision model needed); then the optional learning on
 * its own, whose switch writes memory.learning.enabled (an off switch for that background learning only;
 * it also needs memory.implicitLearning.enabled and a decision model); and "What I learned", the
 * memories kept from the owner's chats, each with an Undo.
 *
 * The switch saves at once through PATCH config/memory (with the etag read just
 * before). Turning it off is free; turning it back on from off needs advanced
 * settings, so a refusal that names memory.learning.enabled asks inline and,
 * once granted, saves "on" again (the one thing the prompt offers, so nothing
 * it saves can be stale). Any other refusal is shown as it came. Learning runs
 * only with a background decision model set on the Models page, which this says.
 *
 * The list is GET memory/learned, newest first, a page at a time (?before= the
 * last id shown). Undo is POST memory/learned/<id>/undo: on success the row
 * goes and a line says so; a 404 (no such memory) drops the row the same way,
 * with the gateway's words; any other failure, a 409 included (it can mean the
 * memory is still live but an undone copy already exists), keeps the row with
 * the gateway's reason.
 *
 * Each row also says how the memory has been used (MemoryWeights, MindStone-Agent #188), read only.
 */
import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { request } from 'librechat-data-provider';
import type { TranslationKeys } from '~/hooks';
import MemoryWeights, { type MemoryWeightFields, type WeightChange } from './MemoryWeights';
import AdvancedRetry, { refusalReason, unlocksWithAdvanced } from './AdvancedRetry';
import { CONFIRMATION } from './confirmation';
import { visibleText } from './visibleText';
import { useLocalize } from '~/hooks';

const BASE = '/api/mindstone/admin';
const card = 'rounded-xl border border-border-medium bg-surface-primary p-4';
const secondary =
  'rounded border border-accent-primary text-accent-primary hover:bg-surface-hover px-3 py-1 text-sm disabled:opacity-50';

/** One learned memory as the gateway lists it (mindstone-core memory/learning.ts LearnedMemoryItem). */
export type LearnedMemory = {
  id: string;
  kind: string;
  lesson?: boolean;
  importance?: number | null;
  excerpt: string;
  created?: string | null;
  conversationId?: string | null;
  /** Experiential weighting (MindStone-Agent #188); absent from an older gateway. */
  memoryId?: string;
  weights?: MemoryWeightFields;
  recentWeightChanges?: WeightChange[];
};

/**
 * Whether the gateway learns on the configured decision model (MindStone-Agent #317): only a model whose digest passed
 * learning's measurement. Absent from an older gateway.
 */
export type LearningSupport = {
  support?: string;
  digest?: string;
  measured?: string[];
  suggested?: string;
  reason?: string;
  /** The gateway's fix when learning doesn't run on the model (the same text as doctor's), shown as it is. */
  fix?: string;
};
type LearnedPage = {
  ok?: boolean;
  items?: LearnedMemory[];
  next?: string;
  decisionModel?: { learning?: LearningSupport };
};
type MemoryConfig = {
  memory?: { learning?: { enabled?: boolean }; implicitLearning?: { enabled?: boolean } };
  routing?: { backgroundDecisionModel?: string };
};
type Result = { ok: boolean; text: string };

/** The settings the inline prompt here can unlock. */
const LEARNING_PATHS = ['memory.learning.enabled'];

const KIND_LABELS: Record<string, TranslationKeys> = {
  fact: 'com_mindstone_learn_kind_fact',
  preference: 'com_mindstone_learn_kind_preference',
  decision: 'com_mindstone_learn_kind_decision',
  correction: 'com_mindstone_learn_kind_correction',
  lesson: 'com_mindstone_learn_kind_lesson',
  open_thread: 'com_mindstone_learn_kind_open_thread',
};

function errorText(error: unknown): string | undefined {
  const data = (error as { response?: { data?: { error?: unknown } } })?.response?.data;
  return typeof data?.error === 'string' ? data.error : undefined;
}

function statusOf(error: unknown): number | undefined {
  return (error as { response?: { status?: number } })?.response?.status;
}

/** A stored time in the admin's own locale; anything that isn't a time is shown as it came. */
function shownTime(value: string): string {
  const time = new Date(value);
  return Number.isNaN(time.getTime()) ? visibleText(value) : time.toLocaleString();
}

function LearnedRow({
  item,
  busy,
  error,
  onUndo,
}: {
  item: LearnedMemory;
  busy: boolean;
  error?: string;
  onUndo: () => void;
}) {
  const localize = useLocalize();
  const kind = KIND_LABELS[item.kind];
  return (
    <li
      className="flex flex-col gap-1 border-b border-border-light py-3 last:border-b-0"
      data-testid={`ms-learn-row-${item.id}`}
    >
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-text-secondary">
        <span className="rounded bg-surface-secondary px-2 py-0.5 font-medium text-text-primary">
          {kind ? localize(kind) : visibleText(item.kind)}
        </span>
        {typeof item.importance === 'number' && Number.isFinite(item.importance) && (
          <span data-testid="ms-learn-importance">
            {localize('com_mindstone_learn_importance', { 0: item.importance.toFixed(2) })}
          </span>
        )}
        {item.created && <span data-testid="ms-learn-created">{shownTime(item.created)}</span>}
        {item.conversationId && (
          <span className="break-all" data-testid="ms-learn-conversation">
            {localize('com_mindstone_learn_conversation', { 0: visibleText(item.conversationId) })}
          </span>
        )}
      </div>
      <p
        id={`ms-learn-text-${item.id}`}
        className="whitespace-pre-wrap break-words text-sm"
        data-testid="ms-learn-text"
      >
        {visibleText(item.excerpt)}
      </p>
      <MemoryWeights
        memoryId={item.memoryId}
        weights={item.weights}
        recentWeightChanges={item.recentWeightChanges}
      />
      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          className={secondary}
          disabled={busy}
          onClick={onUndo}
          data-testid={`ms-learn-undo-${item.id}`}
          aria-describedby={`ms-learn-text-${item.id}`}
        >
          {localize('com_mindstone_learn_undo')}
        </button>
        {error && (
          <p role="alert" className="text-sm text-status-error" data-testid="ms-learn-undo-error">
            {error}
          </p>
        )}
      </div>
    </li>
  );
}

export default function MemoryLearning({
  config,
  onConfigSaved,
}: {
  config: MemoryConfig | null;
  /** The page reads the config again after a save. */
  onConfigSaved: () => void | Promise<void>;
}) {
  const localize = useLocalize();
  const learningOn = config?.memory?.learning?.enabled !== false;
  const decisionModel = config?.routing?.backgroundDecisionModel ?? '';
  // Learning on its own is also opt-in on the gateway (memory.implicitLearning.enabled, off by default, no
  // Console control yet): with it off, the switch below being on doesn't mean anything is learned on its own.
  const implicitOn = config?.memory?.implicitLearning?.enabled === true;

  const [saving, setSaving] = useState(false);
  const [switchResult, setSwitchResult] = useState<Result | null>(null);
  const [askToTurnOn, setAskToTurnOn] = useState(false);

  const [items, setItems] = useState<LearnedMemory[] | null>(null);
  const [next, setNext] = useState<string | undefined>(undefined);
  /** The gateway's reason when the list couldn't be read; localized at render, so loading never depends on it. */
  const [listError, setListError] = useState<{ reason?: string } | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const [undoing, setUndoing] = useState<string | null>(null);
  const [rowErrors, setRowErrors] = useState<Record<string, string>>({});
  const [undone, setUndone] = useState<string | null>(null);
  /** Whether the gateway learns on the configured decision model, from the first page. */
  const [support, setSupport] = useState<LearningSupport | null>(null);
  /** What the card says about it: nothing until the gateway has checked the model. */
  const supportLine = ((): string | null => {
    if (!support?.support || support.support === 'not_checked') {
      return null;
    }
    if (support.support === 'measured') {
      return localize('com_mindstone_learn_supported');
    }
    // The gateway's own fix, as it is: it never names the model already set as the one to switch to. A gateway that
    // sends no fix gets the line below.
    if (typeof support.fix === 'string' && support.fix) {
      return localize('com_mindstone_learn_not_measured_fix', { 0: visibleText(support.fix) });
    }
    if (typeof support.suggested === 'string' && support.suggested) {
      return localize('com_mindstone_learn_not_measured_suggest', {
        0: visibleText(support.suggested),
      });
    }
    return localize('com_mindstone_learn_not_measured');
  })();
  const measuredList: unknown = support?.measured;
  const supportMeasured = Array.isArray(measuredList)
    ? measuredList.map((m) => visibleText(String(m)))
    : [];

  const readPage = useCallback(async (before?: string) => {
    const query = before ? `?before=${encodeURIComponent(before)}` : '';
    const page = await request.get<LearnedPage>(`${BASE}/memory/learned${query}`);
    const learning = page?.decisionModel?.learning;
    return {
      items: Array.isArray(page?.items) ? page.items : [],
      next: typeof page?.next === 'string' ? page.next : undefined,
      support: learning && typeof learning === 'object' ? learning : null,
    };
  }, []);

  const loadFirst = useCallback(async () => {
    try {
      const page = await readPage();
      setItems(page.items);
      setNext(page.next);
      setSupport(page.support);
      setListError(null);
    } catch (error) {
      setItems(null);
      setListError({ reason: errorText(error) });
    }
  }, [readPage]);

  useEffect(() => {
    void loadFirst();
  }, [loadFirst]);

  const loadMore = async () => {
    if (!next) return;
    setLoadingMore(true);
    try {
      const page = await readPage(next);
      setItems((current) => {
        const shown = new Set((current ?? []).map((item) => item.id));
        return [...(current ?? []), ...page.items.filter((item) => !shown.has(item.id))];
      });
      setNext(page.next);
      setListError(null);
    } catch (error) {
      setListError({ reason: errorText(error) });
    } finally {
      setLoadingMore(false);
    }
  };

  const undo = async (item: LearnedMemory) => {
    setUndoing(item.id);
    setUndone(null);
    setRowErrors(({ [item.id]: _dropped, ...rest }) => rest);
    try {
      await request.post(`${BASE}/memory/learned/${encodeURIComponent(item.id)}/undo`, {});
      setItems((current) => (current ?? []).filter((row) => row.id !== item.id));
      setUndone(localize('com_mindstone_learn_undone'));
    } catch (error) {
      const status = statusOf(error);
      if (status === 404) {
        // No such memory: the row has nothing left to undo. A 409 is not this: the
        // memory can still be live (an undone copy is already kept), so its row stays.
        setItems((current) => (current ?? []).filter((row) => row.id !== item.id));
        setUndone(visibleText(errorText(error) ?? localize('com_mindstone_learn_undone')));
        return;
      }
      setRowErrors((current) => ({
        ...current,
        [item.id]: visibleText(errorText(error) ?? localize('com_mindstone_learn_undo_failed')),
      }));
    } finally {
      setUndoing(null);
    }
  };

  /** PATCH config/memory against the config as it is now (If-Match), as setup does. */
  const saveLearning = async (enabled: boolean) => {
    setSaving(true);
    setSwitchResult(null);
    setAskToTurnOn(false);
    try {
      const current = await request.get<{ etag?: string }>(`${BASE}/config`);
      const query = current?.etag ? `?ifMatch=${encodeURIComponent(current.etag)}` : '';
      await request.patch(`${BASE}/config/memory${query}`, { learning: { enabled } });
      setSwitchResult({
        ok: true,
        text: localize(
          enabled ? 'com_mindstone_learn_turned_on' : 'com_mindstone_learn_turned_off',
        ),
      });
      await onConfigSaved();
    } catch (error) {
      const status = statusOf(error);
      const reason = refusalReason(error);
      // Only turning it on needs advanced settings, and only a refusal that names the setting can
      // be helped by the prompt: ask inline, then save again.
      const ask = enabled && unlocksWithAdvanced(error, LEARNING_PATHS);
      let text = localize(
        status === 403 && !ask ? 'com_mindstone_not_changed' : 'com_mindstone_not_saved',
      );
      if (status === 412) {
        text = localize('com_mindstone_stale_save');
      } else if (reason) {
        text = `${text} ${visibleText(reason)}`;
      }
      setSwitchResult({ ok: false, text });
      if (ask) setAskToTurnOn(true);
    } finally {
      setSaving(false);
    }
  };

  return (
    <>
      <section className={card} aria-labelledby="ms-learn-title" data-testid="ms-learn">
        <h2 id="ms-learn-title" className="mb-1 text-lg font-medium">
          {localize('com_mindstone_learn_title')}
        </h2>
        {/* The agent's own saves (memory_save) need no decision model and are on by default: always said first. */}
        <p className="mb-2 text-sm" data-testid="ms-learn-saves">
          {localize('com_mindstone_learn_saves')}
        </p>
        <p className="mb-2 text-sm text-text-secondary">{localize('com_mindstone_learn_hint')}</p>
        <label className="flex items-center gap-2 text-sm">
          <input
            type="checkbox"
            role="switch"
            checked={learningOn}
            disabled={saving || config === null}
            onChange={(event) => void saveLearning(event.target.checked)}
            aria-describedby="ms-learn-switch-hint"
            data-testid="ms-learn-switch"
          />
          {localize('com_mindstone_learn_switch')}
        </label>
        <p id="ms-learn-switch-hint" className="mt-1 text-sm text-text-secondary">
          {localize('com_mindstone_learn_switch_hint')}
        </p>
        {learningOn && !implicitOn && (
          <p className="mt-2 text-sm" data-testid="ms-learn-not-opted-in">
            {localize('com_mindstone_learn_not_opted_in')}
          </p>
        )}
        {learningOn && implicitOn && decisionModel !== '' && supportLine && (
          <div className="mt-2 text-sm" data-testid="ms-learn-support">
            <p>{supportLine}</p>
            {(support?.digest || supportMeasured.length > 0 || support?.reason) && (
              <details className="mt-1 text-text-secondary" data-testid="ms-learn-support-details">
                <summary>{localize('com_mindstone_learn_support_details')}</summary>
                {support?.digest && (
                  <p>
                    {localize('com_mindstone_learn_support_digest', {
                      0: visibleText(support.digest),
                    })}
                  </p>
                )}
                {supportMeasured.length > 0 && (
                  <p>
                    {localize('com_mindstone_learn_support_measured', {
                      0: supportMeasured.join(', '),
                    })}
                  </p>
                )}
                {support?.reason && <p>{visibleText(support.reason)}</p>}
              </details>
            )}
          </div>
        )}
        {learningOn && decisionModel === '' && (
          <p className="mt-2 text-sm" data-testid="ms-learn-no-model">
            {localize('com_mindstone_learn_no_model')}{' '}
            <Link to="/mindstone/models" className="text-link underline hover:text-link-hover">
              {localize('com_mindstone_models_title')}
            </Link>
          </p>
        )}
        <p
          role="status"
          data-testid="ms-learn-switch-result"
          className={
            switchResult?.ok ? 'mt-2 text-sm text-status-success' : 'mt-2 text-sm text-status-error'
          }
        >
          {switchResult?.text ?? ''}
        </p>
        {askToTurnOn && (
          <AdvancedRetry
            testId="ms-learn-advanced"
            text={localize('com_mindstone_learn_needs_advanced', { 0: CONFIRMATION })}
            buttonLabel={localize('com_mindstone_turn_on_and_save')}
            disabled={saving}
            onGranted={() => saveLearning(true)}
            onCancel={() => setAskToTurnOn(false)}
          />
        )}
      </section>

      <section className={card} aria-labelledby="ms-learned-title" data-testid="ms-learned">
        <h2 id="ms-learned-title" className="mb-1 text-lg font-medium">
          {localize('com_mindstone_learned_title')}
        </h2>
        <p className="mb-2 text-sm text-text-secondary">{localize('com_mindstone_learned_hint')}</p>
        <p role="status" className="text-sm text-status-success" data-testid="ms-learned-undone">
          {undone ?? ''}
        </p>
        {listError && (
          <p role="alert" className="text-sm text-status-error" data-testid="ms-learned-error">
            {listError.reason !== undefined
              ? visibleText(listError.reason)
              : localize('com_mindstone_learn_list_failed')}
          </p>
        )}
        {items === null && !listError && (
          <p className="text-sm text-text-secondary">{localize('com_mindstone_loading')}</p>
        )}
        {items !== null && items.length === 0 && !next && (
          <p className="text-sm text-text-secondary" data-testid="ms-learned-empty">
            {localize('com_mindstone_learned_empty')}
            {!learningOn && ` ${localize('com_mindstone_learned_empty_off')}`}
            {learningOn && decisionModel === '' && (
              <>
                {' '}
                {localize('com_mindstone_learn_no_model')}{' '}
                <Link to="/mindstone/models" className="text-link underline hover:text-link-hover">
                  {localize('com_mindstone_models_title')}
                </Link>
              </>
            )}
          </p>
        )}
        {items !== null && items.length > 0 && (
          <ul data-testid="ms-learned-list">
            {items.map((item) => (
              <LearnedRow
                key={item.id}
                item={item}
                busy={undoing !== null}
                error={rowErrors[item.id]}
                onUndo={() => void undo(item)}
              />
            ))}
          </ul>
        )}
        {next && (
          <button
            type="button"
            className={`${secondary} mt-2`}
            disabled={loadingMore}
            onClick={() => void loadMore()}
            data-testid="ms-learned-more"
          >
            {localize('com_mindstone_learned_more')}
          </button>
        )}
      </section>
    </>
  );
}
