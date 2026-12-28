/**
 * The conversation's plan (MindStone-Agent #342 item 3): the steps the agent wrote with its `todo` tool,
 * shown above the message box while the conversation has a plan. Read again after each turn (when the
 * reply finishes), never polled. Collapsible; "Clear plan" removes it.
 *
 * It reads /api/mindstone-plan/conversations/<id>, which reaches only the signed-in user's own
 * conversation. An empty plan shows nothing; so does any failure.
 *
 * On opening a conversation it waits for the conversation's messages to load first (#131): read at the
 * same time, it took a connection the messages needed and held back the page's largest paint.
 */
import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { Constants, request } from 'librechat-data-provider';
import { isRateLimited } from './usageReport';
import { useLocalize } from '~/hooks';

type PlanItem = { text: string; status: 'pending' | 'in_progress' | 'done' };
/** A plan with the conversation it was read for: shown only while that conversation is the open one. */
type Plan = { id: string; items: PlanItem[]; counts: { total: number; done: number } };

const BASE = '/api/mindstone-plan/conversations';
const MARK: Record<PlanItem['status'], string> = { pending: '○', in_progress: '◐', done: '●' };
const STATUS_KEY = {
  pending: 'com_mindstone_plan_status_pending',
  in_progress: 'com_mindstone_plan_status_in_progress',
  done: 'com_mindstone_plan_status_done',
} as const;

/** A conversation the gateway knows by id: not a new or pending one. */
export function planConversationId(id: string | undefined | null): string | undefined {
  if (!id || id === Constants.NEW_CONVO || id === Constants.PENDING_CONVO || id === 'new')
    return undefined;
  return id;
}

export default function PlanCard({
  conversationId,
  isSubmitting,
  messagesLoaded = true,
}: {
  conversationId: string | undefined | null;
  isSubmitting: boolean;
  /** False while the conversation's messages are still loading: the plan is read after them. */
  messagesLoaded?: boolean;
}) {
  const localize = useLocalize();
  const id = planConversationId(conversationId);
  const [plan, setPlan] = useState<Plan | null>(null);
  const [open, setOpen] = useState(true);
  const [clearing, setClearing] = useState(false);
  const [error, setError] = useState(false);
  /** The last read was refused by the per-user limit: the plan on screen is what was read before. */
  const [refreshFailed, setRefreshFailed] = useState(false);
  /** Bumped by each successful Clear: a read that started before it is stale and dropped. */
  const generation = useRef(0);
  const titleId = useId();
  const itemsId = useId();

  const load = useCallback(
    async (signal: { cancelled: boolean }) => {
      if (!id) {
        setPlan(null);
        return;
      }
      const startedAt = generation.current;
      try {
        setRefreshFailed(false);
        const answer = await request.get<{
          ok?: boolean;
          items?: PlanItem[];
          counts?: Plan['counts'];
        }>(`${BASE}/${encodeURIComponent(id)}`);
        if (signal.cancelled || generation.current !== startedAt) return;
        const items = Array.isArray(answer?.items) ? answer.items : [];
        setPlan(
          items.length
            ? {
                id,
                items,
                counts: {
                  total: items.length,
                  done: items.filter((i) => i.status === 'done').length,
                },
              }
            : null,
        );
      } catch (failure) {
        if (signal.cancelled) return;
        // Refused by the limit: the plan read before stays, with a line to say it wasn't refreshed.
        if (isRateLimited(failure)) {
          setRefreshFailed(true);
          return;
        }
        // The gateway unreachable, or a 404 from an older Console server: nothing to show.
        setPlan(null);
      }
    },
    [id],
  );

  // On opening a conversation (once its messages have loaded), and again when a reply finishes.
  useEffect(() => {
    if (isSubmitting || !messagesLoaded) return;
    const signal = { cancelled: false };
    void load(signal);
    return () => {
      signal.cancelled = true;
    };
  }, [id, isSubmitting, messagesLoaded, load]);

  /** Clears the plan on screen: its own conversation's, whichever is open when the answer comes. */
  const clear = async (target: string) => {
    setClearing(true);
    setError(false);
    try {
      await request.delete(`${BASE}/${encodeURIComponent(target)}`);
      generation.current += 1;
      setPlan((shown) => (shown?.id === target ? null : shown));
    } catch (failure) {
      // A 404 means there was nothing to clear (the gateway clears whatever there is, the tool on or off): the card goes.
      if ((failure as { response?: { status?: number } })?.response?.status === 404) {
        generation.current += 1;
        setPlan((shown) => (shown?.id === target ? null : shown));
        return;
      }
      setError(true);
    } finally {
      setClearing(false);
    }
  };

  // A plan read for another conversation (the one just left, its new one still loading) is never shown.
  if (!id || !plan || plan.id !== id) return null;
  const shown = plan;
  let notice = '';
  if (error) notice = localize('com_mindstone_plan_clear_failed');
  else if (refreshFailed) notice = localize('com_mindstone_plan_refresh_failed');
  const summary = localize('com_mindstone_plan_summary', {
    0: String(shown.counts.done),
    1: String(shown.counts.total),
  });
  return (
    <section
      className="mx-auto mb-2 w-full max-w-3xl rounded-xl border border-border-medium bg-surface-primary px-3 py-2 text-sm xl:max-w-4xl"
      aria-labelledby={titleId}
      data-testid="ms-plan"
    >
      <div className="flex items-center justify-between gap-2">
        <button
          type="button"
          className="flex items-center gap-2 font-medium text-text-primary"
          aria-expanded={open}
          aria-controls={open ? itemsId : undefined}
          onClick={() => setOpen((value) => !value)}
          data-testid="ms-plan-toggle"
        >
          <span id={titleId}>{localize('com_mindstone_plan_title')}</span>
          <span className="font-normal text-text-secondary" data-testid="ms-plan-summary">
            {summary}
          </span>
        </button>
        <button
          type="button"
          className="text-xs text-text-secondary underline hover:text-text-primary disabled:opacity-50"
          onClick={() => void clear(shown.id)}
          disabled={clearing}
          data-testid="ms-plan-clear"
        >
          {localize('com_mindstone_plan_clear')}
        </button>
      </div>
      {open && (
        <ol
          id={itemsId}
          className="mt-1 flex max-h-40 flex-col gap-0.5 overflow-y-auto"
          data-testid="ms-plan-items"
        >
          {shown.items.map((item, index) => (
            <li
              key={index}
              className={
                item.status === 'done' ? 'text-text-secondary line-through' : 'text-text-primary'
              }
              data-status={item.status}
            >
              <span aria-hidden="true" className="mr-2">
                {MARK[item.status]}
              </span>
              <span className="sr-only">{localize(STATUS_KEY[item.status])}: </span>
              {item.text}
            </li>
          ))}
        </ol>
      )}
      <p role="alert" className="text-xs text-status-error" data-testid="ms-plan-error">
        {notice}
      </p>
    </section>
  );
}
