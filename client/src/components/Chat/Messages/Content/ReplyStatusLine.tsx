import { useAtomValue } from 'jotai';
import { Constants } from 'librechat-data-provider';
import { mindstoneReplyStatusAtom } from '~/store/replyStatus';

/**
 * The MindStone gateway's status about the reply being streamed ("Writing a proposal for your approval…"),
 * as a line under it. Mounted only on the latest reply while it streams; shown for this conversation's
 * status (or while the conversation has no id yet). The stream clears it when the reply's next text comes.
 */
export default function ReplyStatusLine({ conversationId }: { conversationId?: string | null }) {
  const status = useAtomValue(mindstoneReplyStatusAtom);
  if (status == null || !status.text) {
    return null;
  }
  const known =
    conversationId != null && conversationId !== '' && conversationId !== Constants.NEW_CONVO;
  if (known && status.conversationId != null && status.conversationId !== conversationId) {
    return null;
  }
  return (
    <p
      role="status"
      aria-live="polite"
      className="mt-1 animate-pulse text-sm text-text-secondary"
      data-testid="reply-status"
    >
      {status.text}
    </p>
  );
}
