import { useAtomValue } from 'jotai';
import { Constants } from 'librechat-data-provider';
import { mindstoneReplyStatusAtom } from '~/store/replyStatus';
import type { MindStoneReplyStatus } from '~/store/replyStatus';

/** The status is this row's: the same conversation (or this one has no id yet), and the same reply when both are known. */
function isThisRows(
  status: MindStoneReplyStatus,
  conversationId: string | null | undefined,
  messageId: string | null | undefined,
): boolean {
  const knownConversation =
    conversationId != null && conversationId !== '' && conversationId !== Constants.NEW_CONVO;
  if (
    knownConversation &&
    status.conversationId != null &&
    status.conversationId !== conversationId
  ) {
    return false;
  }
  // The row's id before the server names the reply is the client's placeholder (`<user message id>_`): it can't be
  // compared yet. Once the row has a real id, a status for another reply is not this row's.
  const knownMessage = messageId != null && messageId !== '' && !messageId.endsWith('_');
  if (knownMessage && status.messageId != null && status.messageId !== messageId) {
    return false;
  }
  return true;
}

/**
 * The MindStone gateway's status about the reply being streamed ("Writing a proposal for your approval…"),
 * as a line under it. Mounted only on the latest reply while it streams. The live region is always there while
 * mounted and only its text changes, so a screen reader announces the first status too (a region that arrives
 * with its text is often not announced). The pulse runs only when the user allows motion.
 */
export default function ReplyStatusLine({
  conversationId,
  messageId,
}: {
  conversationId?: string | null;
  messageId?: string | null;
}) {
  const status = useAtomValue(mindstoneReplyStatusAtom);
  const text =
    status != null && status.text && isThisRows(status, conversationId, messageId)
      ? status.text
      : '';
  return (
    <p
      role="status"
      aria-live="polite"
      className="mt-1 text-sm text-text-secondary"
      data-testid="reply-status-region"
    >
      {text ? (
        <span className="motion-safe:animate-pulse" data-testid="reply-status">
          {text}
        </span>
      ) : null}
    </p>
  );
}
