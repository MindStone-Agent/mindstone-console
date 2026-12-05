import { useRecoilCallback } from 'recoil';
import type { TSubmission } from 'librechat-data-provider';
import { getConversationDraftId, setDraft } from '~/utils/drafts';
import store from '~/store';

type StoppedSubmission = Pick<
  TSubmission,
  'userMessage' | 'isRegenerate' | 'isContinued' | 'isEdited'
>;

/** Only a plain send has a question of its own to give back: a regenerate,
 *  continue or edit re-runs an already-saved user message. */
export const isPlainSend = (submission: StoppedSubmission): boolean =>
  submission.isRegenerate !== true &&
  submission.isContinued !== true &&
  submission.isEdited !== true;

/**
 * An early abort drops a turn the server never saved (#100). Shared by the
 * Stop fallback (`useChatHelpers.stopGenerating`) and the abort FINAL's
 * handler (`useEventHandlers`), whichever handles the abort first. For a plain
 * send that was not an interrupt-and-send (whose queued message is what the
 * user wants sent instead), put the stopped text back: in the draft store and
 * in the live composer, which applies it only while empty
 * (`useStoppedTextRestore`), and merge its quotes with any staged since.
 *
 * `isInterruptArmed` reads the pane's interrupt arm now; the Stop fallback
 * passes the arm it captured at Stop time instead, because by the time the
 * abort response arrives the drain may already have consumed it.
 */
export default function useRestoreStoppedComposer(index: string | number) {
  const isInterruptArmed = useRecoilCallback(
    ({ snapshot }) =>
      (conversationId: string, generationCreatedAt?: number | null): boolean => {
        const armed = snapshot.getLoadable(store.drainAfterAbortByIndex(index)).getValue();
        return (
          armed !== false &&
          armed.conversationId === conversationId &&
          (generationCreatedAt == null || armed.generationCreatedAt === generationCreatedAt)
        );
      },
    [index],
  );

  const restoreStoppedComposer = useRecoilCallback(
    ({ set }) =>
      (convoId: string, submission: StoppedSubmission, interruptArmed: boolean) => {
        if (interruptArmed || !isPlainSend(submission)) {
          return;
        }
        const { text, quotes } = submission.userMessage ?? {};
        if (typeof text === 'string' && text.length > 0) {
          setDraft({
            id: getConversationDraftId(typeof index === 'number' ? index : 0, convoId),
            value: text,
          });
          set(store.stoppedComposerTextByConvoId(convoId), text);
        }
        if (Array.isArray(quotes) && quotes.length > 0) {
          set(store.pendingQuotesByConvoId(convoId), (prev) => [...new Set([...prev, ...quotes])]);
        }
      },
    [index],
  );

  return { isInterruptArmed, restoreStoppedComposer };
}
