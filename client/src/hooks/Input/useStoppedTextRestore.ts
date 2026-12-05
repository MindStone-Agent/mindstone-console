import { useEffect } from 'react';
import { useRecoilState } from 'recoil';
import type { RefObject } from 'react';
import { forceResize } from '~/utils';
import store from '~/store';

/**
 * Puts the text of a message stopped before the server saved it (#100) back
 * in this conversation's composer. The draft store alone only shows it after a
 * reload, so the stopped question looked lost. Applied only while the composer
 * is empty: anything the user has typed since is left as it is. The pending
 * text is cleared either way, so it is offered once.
 */
export default function useStoppedTextRestore({
  conversationId,
  textAreaRef,
  setValue,
}: {
  conversationId: string;
  textAreaRef: RefObject<HTMLTextAreaElement>;
  setValue: (
    name: 'text',
    value: string,
    options?: { shouldDirty?: boolean; shouldValidate?: boolean },
  ) => void;
}) {
  const [stoppedText, setStoppedText] = useRecoilState(
    store.stoppedComposerTextByConvoId(conversationId),
  );

  useEffect(() => {
    if (stoppedText == null) {
      return;
    }
    const textarea = textAreaRef.current;
    if (!textarea) {
      return;
    }
    if (stoppedText !== '' && textarea.value.trim() === '') {
      setValue('text', stoppedText, { shouldDirty: true, shouldValidate: true });
      forceResize(textarea);
    }
    setStoppedText(undefined);
  }, [stoppedText, textAreaRef, setValue, setStoppedText]);
}
