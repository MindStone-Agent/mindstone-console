import { useRecoilCallback } from 'recoil';
import type { TMessage, TSubmission } from 'librechat-data-provider';
import type { AbortSavedRow, AbortStreamResponse } from '~/data-provider/SSE/mutations';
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
  const { preRunIds, parentIds } = getRunRowIds(messages, submission);
  let changed = false;
  const next = messages.map((msg) => {
    if (
      !isRunResponse(msg, preRunIds, parentIds) ||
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

/** Ids from before the run, and the user rows the run's response can hang off. */
function getRunRowIds(messages: TMessage[], submission: TSubmission) {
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
  return { preRunIds, parentIds };
}

const isRunResponse = (msg: TMessage, preRunIds: Set<string>, parentIds: Set<string>) =>
  msg.isCreatedByUser !== true &&
  msg.parentMessageId != null &&
  parentIds.has(msg.parentMessageId) &&
  !preRunIds.has(msg.messageId);

/** The stopped turn as the abort route saved it, from the abort response. */
export type TSavedAbortTurn = NonNullable<AbortStreamResponse['savedTurn']>;

const isSavedAbortRow = (value: unknown): value is AbortSavedRow =>
  value != null &&
  typeof value === 'object' &&
  typeof (value as AbortSavedRow).messageId === 'string' &&
  (value as AbortSavedRow).messageId.length > 0;

export const isSavedAbortTurn = (value: unknown): value is TSavedAbortTurn =>
  value != null &&
  typeof value === 'object' &&
  isSavedAbortRow((value as TSavedAbortTurn).requestMessage) &&
  isSavedAbortRow((value as TSavedAbortTurn).responseMessage);

/**
 * Stop, then send without a reload (#100): the abort FINAL is the only frame that
 * carries the stopped turn's saved ids, and the post-abort clear closes the
 * SSE before it is handled. The page then keeps the run's preliminary
 * `${userId}_` reply (no timestamps), which `ask` correctly refuses as a
 * parent, so a typed follow-up and an interrupt-and-send drain both fail
 * until a reload. The abort response now names the saved rows; swap the
 * run's in-memory rows onto them the way the dropped FINAL would have. Only
 * this run's rows are touched, only when exactly one reply without saved
 * timestamps is found, and only the timestamps are added when the page
 * already holds the saved reply id (the FINAL landed first, or the saved id
 * is the preliminary one). Returns the same array when nothing changes.
 */
export function applySavedAbortTurn(
  messages: TMessage[] | undefined,
  submission: TSubmission | null,
  saved: TSavedAbortTurn | undefined,
): TMessage[] | undefined {
  if (!messages?.length || submission?.userMessage == null || saved == null) {
    return messages;
  }
  const { requestMessage, responseMessage } = saved;
  const { preRunIds, parentIds } = getRunRowIds(messages, submission);
  const pending = messages.filter(
    (msg) => isRunResponse(msg, preRunIds, parentIds) && msg.createdAt == null,
  );
  if (pending.length !== 1) {
    return messages;
  }
  const [reply] = pending;
  /** The saved id can equal the preliminary one; then only the timestamps
   *  are missing. Any other row already holding it means the FINAL landed. */
  if (
    reply.messageId !== responseMessage.messageId &&
    messages.some((msg) => msg.messageId === responseMessage.messageId)
  ) {
    return messages;
  }
  const oldUserId = reply.parentMessageId as string;
  /** A regenerate hangs the reply off an existing user row, which keeps its id. */
  const renameUser =
    oldUserId !== requestMessage.messageId &&
    !preRunIds.has(oldUserId) &&
    !messages.some((msg) => msg.messageId === requestMessage.messageId);
  const userId = renameUser ? requestMessage.messageId : oldUserId;
  if (
    userId !== requestMessage.messageId ||
    (responseMessage.parentMessageId != null && responseMessage.parentMessageId !== userId)
  ) {
    return messages;
  }
  return messages.map((msg) => {
    if (msg === reply) {
      return {
        ...msg,
        messageId: responseMessage.messageId,
        parentMessageId: userId,
        unfinished: true,
        ...(responseMessage.createdAt != null && { createdAt: responseMessage.createdAt }),
        ...(responseMessage.updatedAt != null && { updatedAt: responseMessage.updatedAt }),
      };
    }
    if (renameUser && msg.messageId === oldUserId) {
      return {
        ...msg,
        messageId: requestMessage.messageId,
        ...(requestMessage.createdAt != null && { createdAt: requestMessage.createdAt }),
        ...(requestMessage.updatedAt != null && { updatedAt: requestMessage.updatedAt }),
      };
    }
    if (renameUser && msg.parentMessageId === oldUserId) {
      return { ...msg, parentMessageId: requestMessage.messageId };
    }
    return msg;
  });
}

/**
 * Stop before the run's `created` event (#100, early abort): the server saved
 * neither the user message nor a reply, and says so with `earlyAbort`. The
 * abort FINAL's handler drops the turn, but the post-abort clear can close the
 * SSE before that frame lands, leaving the run's unsaved user row and its
 * preliminary `${userId}_` reply in the page. A typed follow-up or an
 * interrupt-and-send drain would then parent on that reply and be refused.
 * Put the history back to what the server holds, as the FINAL's handler and
 * a reload would show it: the pre-run messages, or for a regenerate the
 * pre-regenerate set (else the current rows without this run's unsaved reply).
 * Returns the same array when nothing changes.
 */
export function dropEarlyAbortedTurn(
  messages: TMessage[] | undefined,
  submission: TSubmission | null,
): TMessage[] | undefined {
  if (submission?.userMessage == null) {
    return messages;
  }
  let next: TMessage[];
  if (submission.isRegenerate === true) {
    if (submission.regenerateMessages?.length) {
      next = [...submission.regenerateMessages];
    } else {
      const current = messages ?? [];
      const { preRunIds, parentIds } = getRunRowIds(current, submission);
      next = current.filter(
        (msg) => !(isRunResponse(msg, preRunIds, parentIds) && msg.createdAt == null),
      );
    }
  } else {
    next = [...(submission.messages ?? [])];
  }
  const unchanged =
    messages != null &&
    messages.length === next.length &&
    messages.every((msg, i) => msg === next[i]);
  return unchanged ? messages : next;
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
