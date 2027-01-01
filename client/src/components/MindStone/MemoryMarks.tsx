/**
 * "Memories in this chat" (console #432; MindStone-Agent #188): the memories that came up in the open conversation,
 * above the message box, each with "This helped" and "This prevented a mistake". A mark counts once of each per
 * memory, chat and day; a second click says it's already counted. There is no undo.
 *
 * Which routes it uses is decided in memoryMarks.ts (the Admin pages' proxy for an Admin on MindStone's agents, the
 * user agents router on one's own agent, nothing otherwise). Like the plan card, it reads once the conversation's
 * messages have loaded and again when a reply finishes, never polled; a read for another conversation is dropped.
 * Nothing shows when nothing came up, or when the read fails (an older gateway answers 404).
 *
 * What reaches the page from the gateway: each memory's title, how it came up and when, and from a mark's answer
 * only whether it counted and, for an Admin, the one count it moved. A memory's id is sent back, never shown. A
 * User's panel shows no count: the list holds shared memories too, and a shared memory's count includes other
 * people's use.
 */
import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { request, SystemRoles } from 'librechat-data-provider';
import type { TranslationKeys } from '~/hooks';
import type { ListedMemory, MarkFailure, MarkRoute, Outcome } from './memoryMarks';
import { listedMemories, markFailure, markResult, markRoute } from './memoryMarks';
import { useAuthContext } from '~/hooks/AuthContext';
import { relativeTime } from './MemoryWeights';
import { isRateLimited } from './usageReport';
import { useLocalize } from '~/hooks';

const HOW_LABELS: Readonly<Record<string, TranslationKeys>> = {
  injected: 'com_mindstone_marks_how_injected',
  searched: 'com_mindstone_marks_how_searched',
  read: 'com_mindstone_marks_how_read',
};

const FAILURE_LABELS: Readonly<Record<MarkFailure, TranslationKeys>> = {
  gone: 'com_mindstone_marks_gone',
  forbidden: 'com_mindstone_marks_forbidden',
  busy: 'com_mindstone_marks_busy',
  failed: 'com_mindstone_marks_failed',
};

/** One memory's row state: the last count line, and the latest notice (already counted, or a failure). */
type RowState = {
  sending?: boolean;
  counted?: string;
  notice?: { kind: 'capped' | 'failed'; text: string };
};

/** The list as read, with the conversation it was read for: shown only while that conversation is open. */
type Listed = { id: string; items: ListedMemory[] };

/**
 * The panel as the chat mounts it: the routes decided from the open conversation's agent and the signed-in user's
 * role. No route (a User on MindStone's own agents, another endpoint, a new conversation): nothing is asked or shown.
 */
export default function MemoryMarksPanel({
  conversationId,
  endpoint,
  model,
  isSubmitting,
  messagesLoaded = true,
}: {
  conversationId: string | null | undefined;
  endpoint: string | null | undefined;
  model: string | null | undefined;
  isSubmitting: boolean;
  messagesLoaded?: boolean;
}) {
  const { user } = useAuthContext();
  const route = markRoute({
    conversationId,
    endpoint,
    model,
    isAdmin: user?.role === SystemRoles.ADMIN,
  });
  if (!route || !conversationId) {
    return null;
  }
  return (
    <MemoryMarks
      conversationId={conversationId}
      route={route}
      isSubmitting={isSubmitting}
      messagesLoaded={messagesLoaded}
    />
  );
}

export function MemoryMarks({
  conversationId,
  route,
  isSubmitting,
  messagesLoaded = true,
}: {
  conversationId: string;
  /** The routes for this conversation (memoryMarks.ts markRoute); undefined asks nothing and shows nothing. */
  route: MarkRoute | undefined;
  isSubmitting: boolean;
  /** False while the conversation's messages are still loading: the list is read after them. */
  messagesLoaded?: boolean;
}) {
  const localize = useLocalize();
  const [listed, setListed] = useState<Listed | null>(null);
  const [open, setOpen] = useState(false);
  const [rows, setRows] = useState<Record<string, RowState>>({});
  /** Marks on their way, by memory: a second click before the answer sends nothing. */
  const sending = useRef(new Set<string>());
  const titleId = useId();
  const listId = useId();
  const listUrl = route?.list;

  const load = useCallback(
    async (signal: { cancelled: boolean }) => {
      if (!listUrl) {
        setListed(null);
        return;
      }
      try {
        const answer = await request.get<unknown>(listUrl);
        if (signal.cancelled) return;
        setListed({ id: conversationId, items: listedMemories(answer) });
      } catch (failure) {
        if (signal.cancelled) return;
        // Refused by the per-user limit: what was read before stays.
        if (isRateLimited(failure)) return;
        // An older gateway (404), a route this person can't use (403), or no answer: nothing to show.
        setListed(null);
      }
    },
    [listUrl, conversationId],
  );

  // A new conversation starts over: no row keeps another conversation's lines.
  useEffect(() => {
    setRows({});
    sending.current = new Set();
  }, [conversationId]);

  // On opening a conversation (once its messages have loaded), and again when a reply finishes.
  useEffect(() => {
    if (isSubmitting || !messagesLoaded) return;
    const signal = { cancelled: false };
    void load(signal);
    return () => {
      signal.cancelled = true;
    };
  }, [isSubmitting, messagesLoaded, load]);

  const update = (memoryId: string, next: (row: RowState) => RowState) =>
    setRows((all) => ({ ...all, [memoryId]: next(all[memoryId] ?? {}) }));

  const markOne = async (memoryId: string, outcome: Outcome) => {
    if (!route || sending.current.has(memoryId)) return;
    sending.current.add(memoryId);
    const forConversation = conversationId;
    update(memoryId, (row) => ({ ...row, sending: true }));
    try {
      const answer = await request.post(route.mark, {
        memoryId,
        conversationId: forConversation,
        outcome,
      });
      const result = markResult(answer, outcome);
      if (!result) throw new Error('not a mark answer');
      if (result.result === 'capped') {
        update(memoryId, (row) => ({
          ...row,
          sending: false,
          notice: { kind: 'capped', text: localize('com_mindstone_marks_capped') },
        }));
        return;
      }
      // An Admin's answer shows the count it moved; a User's shows none (a shared memory's count includes other
      // people's use).
      let counted = localize('com_mindstone_marks_counted');
      if (route.kind === 'admin' && result.count !== undefined) {
        counted = localize(
          outcome === 'helped'
            ? 'com_mindstone_marks_counted_hits'
            : 'com_mindstone_marks_counted_prevented',
          { 0: String(result.count) },
        );
      }
      update(memoryId, () => ({ sending: false, counted }));
    } catch (failure) {
      update(memoryId, (row) => ({
        ...row,
        sending: false,
        notice: { kind: 'failed', text: localize(FAILURE_LABELS[markFailure(failure)]) },
      }));
    } finally {
      sending.current.delete(memoryId);
    }
  };

  // Nothing came up, or what was read belongs to another conversation (the one just left).
  if (!route || !listed || listed.id !== conversationId || listed.items.length === 0) {
    return null;
  }
  const items = listed.items;
  return (
    <section
      className="mx-auto mb-2 w-full max-w-3xl rounded-xl border border-border-medium bg-surface-primary px-3 py-2 text-sm xl:max-w-4xl"
      aria-labelledby={titleId}
      data-testid="ms-marks"
    >
      <button
        type="button"
        className="flex items-center gap-2 font-medium text-text-primary"
        aria-expanded={open}
        aria-controls={open ? listId : undefined}
        onClick={() => setOpen((value) => !value)}
        data-testid="ms-marks-toggle"
      >
        <span id={titleId}>{localize('com_mindstone_marks_title')}</span>
        <span className="font-normal text-text-secondary" data-testid="ms-marks-count">
          {localize('com_mindstone_marks_count', { 0: String(items.length) })}
        </span>
      </button>
      {open && (
        <div id={listId} data-testid="ms-marks-list">
          <p className="mt-1 text-xs text-text-secondary" data-testid="ms-marks-cap">
            {localize('com_mindstone_marks_cap')}
          </p>
          <ul className="mt-1 flex max-h-60 flex-col gap-2 overflow-y-auto">
            {items.map((item) => (
              <MemoryRow
                key={item.memoryId}
                item={item}
                row={rows[item.memoryId] ?? {}}
                onMark={(outcome) => void markOne(item.memoryId, outcome)}
              />
            ))}
          </ul>
        </div>
      )}
    </section>
  );
}

function MemoryRow({
  item,
  row,
  onMark,
}: {
  item: ListedMemory;
  row: RowState;
  onMark: (outcome: Outcome) => void;
}) {
  const localize = useLocalize();
  const title = item.title ?? localize('com_mindstone_marks_untitled');
  const how = item.how
    .map((value) => (Object.hasOwn(HOW_LABELS, value) ? localize(HOW_LABELS[value]) : ''))
    .filter(Boolean)
    .join(', ');
  const when = item.lastAt ? relativeTime(item.lastAt) : undefined;
  const button =
    'rounded-md border border-border-medium px-2 py-0.5 text-xs text-text-primary hover:bg-surface-hover focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 aria-disabled:cursor-wait aria-disabled:opacity-60';
  return (
    <li data-testid="ms-marks-row" aria-busy={row.sending ? true : undefined}>
      <p className="break-words text-text-primary" data-testid="ms-marks-title">
        {title}
      </p>
      <p className="text-xs text-text-secondary" data-testid="ms-marks-meta">
        {[how, when].filter(Boolean).join(' · ')}
      </p>
      <div role="group" aria-label={title} className="mt-1 flex flex-wrap gap-2">
        {(['helped', 'prevented'] as const).map((outcome) => (
          <button
            key={outcome}
            type="button"
            className={button}
            // aria-disabled, not disabled: the button keeps focus while its mark is on its way. A click meanwhile
            // sends nothing (markOne keeps the marks on their way).
            aria-disabled={row.sending ? true : undefined}
            onClick={() => onMark(outcome)}
            data-testid={`ms-marks-${outcome}`}
          >
            {localize(
              outcome === 'helped' ? 'com_mindstone_marks_helped' : 'com_mindstone_marks_prevented',
            )}
          </button>
        ))}
      </div>
      <p role="status" className="text-xs text-text-secondary">
        <span data-testid="ms-marks-counted">{row.counted ?? ''}</span>
        {row.counted && row.notice?.kind === 'capped' ? ' ' : ''}
        <span data-testid="ms-marks-capped">
          {row.notice?.kind === 'capped' ? row.notice.text : ''}
        </span>
      </p>
      <p role="alert" className="text-xs text-status-error" data-testid="ms-marks-error">
        {row.notice?.kind === 'failed' ? row.notice.text : ''}
      </p>
    </li>
  );
}
