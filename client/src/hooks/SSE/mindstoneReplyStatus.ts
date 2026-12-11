import { StepEvents } from 'librechat-data-provider';
import type { useStore } from 'jotai';
import { MINDSTONE_REPLY_STATUS_EVENT, mindstoneReplyStatusAtom } from '~/store/replyStatus';

type JotaiStore = ReturnType<typeof useStore>;

/**
 * Applies one stream event to the reply status line: a reply status sets it (and the event is consumed,
 * returning true); the reply's next text, a new reply, or the end clears it. Everything else is left alone.
 */
export function applyMindStoneReplyStatusEvent(store: JotaiStore, data: unknown): boolean {
  if (data == null || typeof data !== 'object') {
    return false;
  }
  const event = data as {
    event?: unknown;
    data?: { text?: unknown; conversationId?: unknown; messageId?: unknown };
    final?: unknown;
    created?: unknown;
  };
  if (event.event === MINDSTONE_REPLY_STATUS_EVENT) {
    const text = typeof event.data?.text === 'string' ? event.data.text.trim() : '';
    store.set(
      mindstoneReplyStatusAtom,
      text
        ? {
            text,
            conversationId:
              typeof event.data?.conversationId === 'string'
                ? event.data.conversationId
                : undefined,
            messageId: typeof event.data?.messageId === 'string' ? event.data.messageId : undefined,
          }
        : null,
    );
    return true;
  }
  const clears =
    event.event === StepEvents.ON_MESSAGE_DELTA || event.final != null || event.created != null;
  if (clears && store.get(mindstoneReplyStatusAtom) != null) {
    store.set(mindstoneReplyStatusAtom, null);
  }
  return false;
}

/** Clears the reply status line: a new submission, a stream error or transport failure, a cancel, an unmount. */
export function clearMindStoneReplyStatus(store: JotaiStore): void {
  if (store.get(mindstoneReplyStatusAtom) != null) {
    store.set(mindstoneReplyStatusAtom, null);
  }
}
