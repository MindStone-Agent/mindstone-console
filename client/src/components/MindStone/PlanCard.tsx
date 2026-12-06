/**
 * The conversation's plan (MindStone-Agent #342 item 3): the steps the agent wrote with its `todo` tool,
 * shown above the message box while the conversation has a plan. Read again after each turn (when the
 * reply finishes), never polled. Collapsible; "Clear plan" removes it.
 *
 * It reads /api/mindstone-plan/conversations/<id>, which reaches only the signed-in user's own
 * conversation. A 404 (no plan, or the tool is off) shows nothing; so does any other failure.
 */
import { useCallback, useEffect, useState } from 'react';
import { Constants, request } from 'librechat-data-provider';
import { useLocalize } from '~/hooks';

type PlanItem = { text: string; status: 'pending' | 'in_progress' | 'done' };
type Plan = { items: PlanItem[]; counts: { total: number; done: number } };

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
}: {
  conversationId: string | undefined | null;
  isSubmitting: boolean;
}) {
  const localize = useLocalize();
  const id = planConversationId(conversationId);
  const [plan, setPlan] = useState<Plan | null>(null);
  const [open, setOpen] = useState(true);
  const [clearing, setClearing] = useState(false);
  const [error, setError] = useState(false);

  const load = useCallback(
    async (signal: { cancelled: boolean }) => {
      if (!id) {
        setPlan(null);
        return;
      }
      try {
        const answer = await request.get<{
          ok?: boolean;
          items?: PlanItem[];
          counts?: Plan['counts'];
        }>(`${BASE}/${encodeURIComponent(id)}`);
        if (signal.cancelled) return;
        const items = Array.isArray(answer?.items) ? answer.items : [];
        setPlan(
          items.length
            ? {
                items,
                counts: {
                  total: items.length,
                  done: items.filter((i) => i.status === 'done').length,
                },
              }
            : null,
        );
      } catch {
        // No plan (404), the tool off, or the gateway unreachable: nothing to show.
        if (!signal.cancelled) setPlan(null);
      }
    },
    [id],
  );

  // On opening a conversation, and again when a reply finishes.
  useEffect(() => {
    if (isSubmitting) return;
    const signal = { cancelled: false };
    void load(signal);
    return () => {
      signal.cancelled = true;
    };
  }, [id, isSubmitting, load]);

  const clear = async () => {
    if (!id) return;
    setClearing(true);
    setError(false);
    try {
      await request.delete(`${BASE}/${encodeURIComponent(id)}`);
      setPlan(null);
    } catch {
      setError(true);
    } finally {
      setClearing(false);
    }
  };

  if (!id || !plan) return null;
  const summary = localize('com_mindstone_plan_summary', {
    0: String(plan.counts.done),
    1: String(plan.counts.total),
  });
  return (
    <section
      className="mx-auto mb-2 w-full max-w-3xl rounded-xl border border-border-medium bg-surface-primary px-3 py-2 text-sm xl:max-w-4xl"
      aria-labelledby="ms-plan-title"
      data-testid="ms-plan"
    >
      <div className="flex items-center justify-between gap-2">
        <button
          type="button"
          className="flex items-center gap-2 font-medium text-text-primary"
          aria-expanded={open}
          aria-controls="ms-plan-items"
          onClick={() => setOpen((value) => !value)}
          data-testid="ms-plan-toggle"
        >
          <span id="ms-plan-title">{localize('com_mindstone_plan_title')}</span>
          <span className="font-normal text-text-secondary" data-testid="ms-plan-summary">
            {summary}
          </span>
        </button>
        <button
          type="button"
          className="text-xs text-text-secondary underline hover:text-text-primary disabled:opacity-50"
          onClick={() => void clear()}
          disabled={clearing}
          data-testid="ms-plan-clear"
        >
          {localize('com_mindstone_plan_clear')}
        </button>
      </div>
      {open && (
        <ol id="ms-plan-items" className="mt-1 flex flex-col gap-0.5" data-testid="ms-plan-items">
          {plan.items.map((item, index) => (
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
        {error ? localize('com_mindstone_plan_clear_failed') : ''}
      </p>
    </section>
  );
}
