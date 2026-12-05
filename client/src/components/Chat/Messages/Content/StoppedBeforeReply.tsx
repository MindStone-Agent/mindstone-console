import { Constants, ContentTypes } from 'librechat-data-provider';
import type { TMessage, TMessageContentParts } from 'librechat-data-provider';
import { useLocalize } from '~/hooks';

/** A part that shows nothing: missing, or a TEXT part with no visible characters. */
const isBlankPart = (part: TMessageContentParts | undefined | null): boolean => {
  if (part == null) {
    return true;
  }
  if (part.type !== ContentTypes.TEXT) {
    return false;
  }
  const text = typeof part.text === 'string' ? part.text : (part.text?.value ?? '');
  return text.trim().length === 0;
};

/** True when none of the message's parts shows anything (an empty list counts). */
export const hasOnlyBlankContent = (message: Pick<TMessage, 'content'>): boolean =>
  ((message.content ?? []) as Array<TMessageContentParts | undefined | null>).every(isBlankPart);

/**
 * True for an assistant row the user stopped before the model sent anything.
 * The server persists that row (empty content, `unfinished`) so the next message
 * has a saved parent, which is why it is labelled here rather than dropped.
 * A stop after some output keeps its parts and is not matched; failures and the
 * tool-call limit have their own rendering.
 */
export function isStoppedBeforeReply(message: TMessage | undefined, isSubmitting: boolean) {
  if (message == null || isSubmitting || message.isCreatedByUser === true) {
    return false;
  }
  if (message.unfinished !== true || message.error === true) {
    return false;
  }
  if (message.finish_reason === Constants.TOOL_CALL_LIMIT_FINISH_REASON) {
    return false;
  }
  return hasOnlyBlankContent(message);
}

export default function StoppedBeforeReply() {
  const localize = useLocalize();
  return (
    <p className="text-sm text-text-secondary" data-testid="stopped-before-reply">
      {localize('com_ui_stopped_before_reply')}
    </p>
  );
}
