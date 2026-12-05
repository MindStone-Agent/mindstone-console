import { useRecoilCallback } from 'recoil';
import type { TMessage, TSubmission } from 'librechat-data-provider';
import { hasOnlyBlankContent } from '~/components/Chat/Messages/Content/StoppedBeforeReply';
import store from '~/store';

/**
 * Stop before the first token (#93): the server saves the stopped turn as an
 * empty `unfinished` assistant row and publishes it on the abort FINAL, but
 * the post-abort `clearSubmissionsUnlessReplaced` tears the SSE down before
 * that frame is handled, so the run's in-memory placeholder (`unfinished:
 * false`, no parts) stays blank until a reload. Mark that placeholder the way
 * the dropped FINAL would have. Only rows this run created (not in the
 * submission's pre-run `messages`), still blank and not already settled are
 * touched, so a stop after some text, a FINAL that did land, and errors are
 * left as they are. Returns the same array when nothing changes.
 */
export function markStoppedBeforeReply(
  messages: TMessage[] | undefined,
  submission: TSubmission | null,
): TMessage[] | undefined {
  if (!messages?.length || submission?.userMessage == null) {
    return messages;
  }
  const preRunIds = new Set((submission.messages ?? []).map((msg) => msg.messageId));
  /** The `created` event swaps the client user id for the server-stamped one
   *  in the message cache but not in the stored submission, so the run's user
   *  row is found as a user row the run added, not by the submission's id. */
  const parentIds = new Set<string>([submission.userMessage.messageId]);
  if (submission.isRegenerate === true && submission.initialResponse?.parentMessageId) {
    parentIds.add(submission.initialResponse.parentMessageId);
  }
  for (const msg of messages) {
    if (msg.isCreatedByUser === true && !preRunIds.has(msg.messageId)) {
      parentIds.add(msg.messageId);
    }
  }
  let changed = false;
  const next = messages.map((msg) => {
    if (
      msg.isCreatedByUser === true ||
      msg.parentMessageId == null ||
      !parentIds.has(msg.parentMessageId) ||
      preRunIds.has(msg.messageId) ||
      msg.unfinished === true ||
      msg.error === true ||
      !hasOnlyBlankContent(msg)
    ) {
      return msg;
    }
    changed = true;
    return { ...msg, unfinished: true };
  });
  return changed ? next : messages;
}

/**
 * Identity-guarded post-abort cleanup: the abort HTTP response can resolve
 * AFTER the aborted run's final SSE already fired the interrupt drain and
 * started the NEXT submission — clearing unconditionally at that point tears
 * down the new run's stream before it ever attaches, so its placeholder
 * finalizes empty. Capture the submission before the abort round-trip and
 * only clear when it is still the current one.
 */
export function useAbortCleanup(index: string | number) {
  const clearAllSubmissions = store.useClearSubmissionState();

  const captureSubmission = useRecoilCallback(
    ({ snapshot }) =>
      (): TSubmission | null =>
        snapshot.getLoadable(store.submissionByIndex(index)).getValue(),
    [index],
  );

  const clearSubmissionsUnlessReplaced = useRecoilCallback(
    ({ snapshot }) =>
      (captured: TSubmission | null) => {
        const current = snapshot.getLoadable(store.submissionByIndex(index)).getValue();
        if (current != null && current !== captured) {
          return;
        }
        clearAllSubmissions();
      },
    [clearAllSubmissions, index],
  );

  return { captureSubmission, clearSubmissionsUnlessReplaced };
}
