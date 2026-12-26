import { useEffect, useLayoutEffect, useState } from 'react';
import { useLocation } from 'react-router-dom';
import { Constants } from 'librechat-data-provider';
import { useQueryClient } from '@tanstack/react-query';
import type { TStartupConfig } from 'librechat-data-provider';
import {
  consumeSetupHello,
  dropSetupHello,
  setupHelloWaiting,
  takeSetupHello,
} from '~/components/MindStone/setupHello';
import { startupConfigKey } from '~/data-provider';
import { useChatFormContext } from '~/Providers';
import useLocalize from '~/hooks/useLocalize';
import { logger } from '~/utils';

const NEW_CHAT_PATH = `/c/${Constants.NEW_CONVO}`;
const RETRY_MS = 100;
const MAX_ATTEMPTS = 50;

/**
 * For the chat route: takes setup's Start a chat flag from the navigation state the route opened with,
 * at its first layout effect. That runs before the route's own effects move a new chat on to another
 * history entry, so the flag comes off the entry it arrived on. The hold lasts only while this route
 * stays mounted on the new chat: it's dropped when the route unmounts or the page leaves `/c/new`.
 *
 * The only input is the router's navigation state, which only script on this page can set: a link, a
 * typed address or a redirect always opens a page with none. Nothing here reads the address.
 */
export function useTakeSetupHello() {
  const location = useLocation();
  const [opened] = useState(() => ({
    state: location.state as unknown,
    pathname: location.pathname,
    key: location.key,
  }));
  useLayoutEffect(() => {
    takeSetupHello(opened.state, opened.pathname, opened.key);
    return () => dropSetupHello(opened.key);
  }, [opened]);
  const { pathname } = location;
  useEffect(() => {
    if (pathname !== NEW_CHAT_PATH) {
      dropSetupHello(opened.key);
    }
  }, [pathname, opened]);
}

/**
 * For the chat form: sends setup's first hello, the fixed `com_mindstone_onb_first_message`, once the
 * new chat is ready, through `submit`, the handler a Send click uses. It sends only what the chat route
 * took (`useTakeSetupHello`), and only once: the taken hello is used up by the send.
 */
export default function useSetupHello({
  index,
  textAreaRef,
  conversationId,
  submit,
}: {
  /** The chat pane: only the primary one (0) sends. */
  index: number;
  textAreaRef: React.RefObject<HTMLTextAreaElement>;
  conversationId: string | null | undefined;
  submit: (data: { text: string }) => unknown;
}) {
  const methods = useChatFormContext();
  const queryClient = useQueryClient();
  const localize = useLocalize();

  const [latest] = useState(() => ({ current: { conversationId, submit, localize } }));
  latest.current = { conversationId, submit, localize };

  useEffect(() => {
    if (index !== 0 || !setupHelloWaiting()) {
      return;
    }
    let attempts = 0;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const trySend = () => {
      timer = null;
      attempts += 1;
      const ready =
        textAreaRef.current != null &&
        queryClient.getQueryData<TStartupConfig>(startupConfigKey(true)) != null &&
        latest.current.conversationId === Constants.NEW_CONVO;
      if (!ready) {
        if (attempts < MAX_ATTEMPTS) {
          timer = setTimeout(trySend, RETRY_MS);
        } else {
          consumeSetupHello();
          logger.warn('conversation', 'The chat page was not ready: setup hello not sent');
        }
        return;
      }
      // Used up here: no other mount, pane or effect run sends it again.
      if (!consumeSetupHello()) {
        return;
      }
      const hello = latest.current.localize('com_mindstone_onb_first_message');
      methods.setValue('text', hello, { shouldValidate: true });
      methods.handleSubmit((data) => {
        latest.current.submit(data);
      })();
      logger.log('conversation', 'Setup hello sent from navigation state');
    };
    trySend();

    return () => {
      if (timer != null) {
        clearTimeout(timer);
      }
    };
  }, [index, latest, methods, queryClient, textAreaRef]);
}
