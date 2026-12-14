/**
 * One chat's usage (MindStone-Agent #323): each turn's tokens and cost, oldest first, opening to the
 * turn's own calls (its replies and tool rounds, and what ran for it) and its delegated work; then
 * the calls that belong to no turn (titles, summaries). Counts and metadata only: the chat's
 * messages are never read here. A user sees only their own chats; the gateway answers 404 for one
 * with none of their calls.
 */
import { useEffect, useState } from 'react';
import type {
  ConversationUsage,
  UsageCall,
  UsageChild,
  UsageFilter,
  UsageTotals,
} from './usageReport';
import { costText, count, fetchConversation, isRateLimited, money } from './usageReport';
import { useLocalize } from '~/hooks';

const card = 'rounded-xl border border-border-medium bg-surface-primary p-4';

type Words = Parameters<typeof costText>[1];

function errorText(error: unknown): string | undefined {
  const data = (error as { response?: { data?: { error?: unknown } } })?.response?.data;
  return typeof data?.error === 'string' ? data.error : undefined;
}

function when(iso: string): string {
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? iso : date.toLocaleString();
}

/** One call's cost: a figure, a labelled would-be cost at a reference price, or unpriced. */
function callCost(call: UsageCall, unpriced: string, wouldBe: (figure: string) => string): string {
  if (call.pricing === 'unpriced') return unpriced;
  if (call.pricing === 'reference') return wouldBe(money(call.referenceCost ?? 0));
  return money(call.cost ?? 0);
}

function Calls({
  calls,
  purposeLabel,
  words,
}: {
  calls: UsageCall[];
  purposeLabel: (purpose: string) => string;
  words: Words;
}) {
  const localize = useLocalize();
  if (calls.length === 0) return null;
  return (
    <table className="mt-2 w-full text-xs" data-testid="ms-usage-calls">
      <thead>
        <tr className="text-left text-text-secondary">
          <th className="py-1 font-medium">{localize('com_mindstone_usage_purpose')}</th>
          <th className="py-1 font-medium">{localize('com_mindstone_usage_model')}</th>
          <th className="py-1 font-medium">{localize('com_mindstone_usage_tools')}</th>
          <th className="py-1 text-right font-medium">{localize('com_mindstone_usage_tokens')}</th>
          <th className="py-1 text-right font-medium">{localize('com_mindstone_usage_cost')}</th>
        </tr>
      </thead>
      <tbody>
        {calls.map((call) => (
          <tr key={call.id} className="border-t border-border-light align-top">
            <td className="py-1">{purposeLabel(call.purpose)}</td>
            <td className="break-all py-1">
              {call.model}
              {call.deployment ? ` (${call.deployment})` : ''}
            </td>
            <td className="break-all py-1">{(call.toolNames ?? []).join(', ') || '—'}</td>
            <td className="py-1 text-right">
              {count(call.totalTokens)}
              {call.estimated && (
                <span className="text-text-secondary">
                  {' '}
                  {localize('com_mindstone_usage_estimated_mark')}
                </span>
              )}
            </td>
            <td className="py-1 text-right">
              {callCost(call, words.unpriced, (figure) =>
                localize('com_mindstone_usage_would_be', { 0: figure }),
              )}
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function TotalsLine({ totals, words }: { totals: UsageTotals; words: Words }) {
  const localize = useLocalize();
  return (
    <span className="text-sm text-text-secondary">
      {localize('com_mindstone_usage_line', {
        0: count(totals.calls),
        1: count(totals.totalTokens),
        2: costText(totals, words),
      })}
      {totals.referenceCost !== null &&
        ` · ${localize('com_mindstone_usage_would_be', { 0: money(totals.referenceCost) })}`}
    </span>
  );
}

function Turn({
  turn,
  index,
  subRuns,
  isAdmin,
  purposeLabel,
  words,
}: {
  turn: UsageChild & { personaId?: string | null; userId?: string };
  index: number;
  subRuns: UsageChild[];
  isAdmin: boolean;
  purposeLabel: (purpose: string) => string;
  words: Words;
}) {
  const localize = useLocalize();
  const [open, setOpen] = useState(false);
  const panel = `ms-usage-turn-${index}`;
  return (
    <li className="border-t border-border-light py-2">
      <button
        type="button"
        className="flex w-full flex-wrap items-baseline justify-between gap-2 text-left"
        aria-expanded={open}
        aria-controls={panel}
        onClick={() => setOpen((o) => !o)}
      >
        <span className="font-medium">
          {open ? '▾' : '▸'} {localize('com_mindstone_usage_turn', { 0: String(index + 1) })}
          <span className="ml-2 font-normal text-text-secondary">
            {when(turn.at)}
            {turn.agentId ? ` · ${turn.agentId}` : ''}
            {isAdmin && turn.personaId ? ` · ${turn.personaId}` : ''}
          </span>
        </span>
        <TotalsLine totals={turn.totals} words={words} />
      </button>
      {open && (
        <div id={panel} className="mt-1 pl-4">
          <Calls calls={turn.calls} purposeLabel={purposeLabel} words={words} />
          {subRuns.map((child) => (
            <div key={child.runId} className="mt-3 border-l-2 border-border-medium pl-3">
              <div className="flex flex-wrap items-baseline justify-between gap-2 text-sm">
                <span>
                  {localize('com_mindstone_usage_child')}
                  {child.agentId ? ` · ${child.agentId}` : ''}
                </span>
                <TotalsLine totals={child.totals} words={words} />
              </div>
              <Calls calls={child.calls} purposeLabel={purposeLabel} words={words} />
            </div>
          ))}
        </div>
      )}
    </li>
  );
}

export default function ConversationUsageView({
  id,
  filter,
  isAdmin,
  purposeLabel,
  words,
  onBack,
}: {
  id: string;
  filter: UsageFilter;
  isAdmin: boolean;
  purposeLabel: (purpose: string) => string;
  words: Words;
  onBack: () => void;
}) {
  const localize = useLocalize();
  const [data, setData] = useState<ConversationUsage | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [limited, setLimited] = useState(false);

  useEffect(() => {
    let live = true;
    setData(null);
    setError(null);
    setLimited(false);
    // The chat's whole usage, whatever the page's date range: only its user filter applies.
    fetchConversation(id, isAdmin && filter.user ? { user: filter.user } : {})
      .then((body) => live && setData(body))
      .catch((e) => {
        if (!live) return;
        setLimited(isRateLimited(e));
        setError(errorText(e) ?? '');
      });
    return () => {
      live = false;
    };
  }, [id, isAdmin, filter.user]);

  return (
    <div className="h-full overflow-y-auto p-6 text-text-primary">
      <div className="mx-auto flex max-w-4xl flex-col gap-4">
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-surface-primary-alt px-5 py-4">
          <div>
            <h1 className="text-2xl font-semibold">{localize('com_mindstone_usage_chat_title')}</h1>
            <p className="mt-1 break-all text-sm text-text-secondary">{id}</p>
          </div>
          <button
            type="button"
            className="text-sm text-link underline hover:text-link-hover"
            onClick={onBack}
          >
            {localize('com_mindstone_usage_back')}
          </button>
        </div>
        {error !== null && (
          <p role="alert" className="text-status-error" data-testid="ms-usage-chat-error">
            {limited
              ? localize('com_mindstone_usage_rate_limited')
              : error || localize('com_mindstone_usage_load_failed')}
          </p>
        )}
        {error === null && !data && (
          <p className="text-text-secondary">{localize('com_mindstone_loading')}</p>
        )}
        {data && (
          <>
            <section className={card} data-testid="ms-usage-chat-totals">
              <TotalsLine totals={data.totals} words={words} />
            </section>
            <section className={card}>
              <h2 className="text-lg font-medium">{localize('com_mindstone_usage_turns')}</h2>
              {data.turns.length === 0 ? (
                <p className="text-text-secondary">{localize('com_mindstone_usage_no_turns')}</p>
              ) : (
                <ol data-testid="ms-usage-turns">
                  {data.turns.map((turn, index) => (
                    <Turn
                      key={turn.runId}
                      turn={turn}
                      index={index}
                      subRuns={turn.children ?? []}
                      isAdmin={isAdmin}
                      purposeLabel={purposeLabel}
                      words={words}
                    />
                  ))}
                </ol>
              )}
            </section>
            {data.other.length > 0 && (
              <section className={card} data-testid="ms-usage-other">
                <h2 className="text-lg font-medium">{localize('com_mindstone_usage_other')}</h2>
                <Calls calls={data.other} purposeLabel={purposeLabel} words={words} />
              </section>
            )}
          </>
        )}
      </div>
    </div>
  );
}
