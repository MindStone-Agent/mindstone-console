import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Constants } from 'librechat-data-provider';
import { useQueryClient } from '@tanstack/react-query';
import { useLocation, useNavigate } from 'react-router-dom';
import {
  consumeSetupHello,
  setupHelloToSend,
  takeSetupHello,
} from '~/components/MindStone/setupHello';
import { setupChatReady } from '~/components/MindStone/setupChatReady';
import { useChatFormContext } from '~/Providers';
import useLocalize from '~/hooks/useLocalize';
import { logger } from '~/utils';

const NEW_CHAT_PATH = `/c/${Constants.NEW_CONVO}`;

/**
 * For the chat route: takes setup's Start a chat flag from the navigation state the route opened with,
 * at its first layout effect. That runs before the route's own effects move a new chat on to another
 * history entry, so the flag comes off the entry it arrived on.
 *
 * Nothing is held for later. If the chat is ready then (`setupChatReady`), the chat form that comes with
 * the route's new chat sends the hello; if no form has taken it by the route's next render, it goes into
 * the message box. If the chat isn't ready, the hello goes into the message box at once, through the
 * address's `prompt` (`useQueryParams` fills the box and never sends).
 *
 * The only input is the router's navigation state, which only script on this page can set: a link, a
 * typed address or a redirect always opens a page with none. Nothing here reads the address.
 */
export function useTakeSetupHello() {
  const location = useLocation();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const localize = useLocalize();
  const [opened] = useState(() => ({
    state: location.state as unknown,
    pathname: location.pathname,
    key: location.key,
  }));
  const current = useRef(location);
  current.current = location;

  /** The hello in the message box of the new chat the route is on, for the person to send. */
  const prefill = useCallback(() => {
    const { pathname, search } = current.current;
    if (pathname !== NEW_CHAT_PATH) {
      return;
    }
    const params = new URLSearchParams(search);
    params.set('prompt', localize('com_mindstone_onb_first_message'));
    navigate({ pathname, search: `?${params.toString()}` }, { replace: true, state: null });
  }, [navigate, localize]);

  useLayoutEffect(() => {
    const ready = setupChatReady(queryClient);
    if (takeSetupHello(opened.state, opened.pathname, opened.key, ready) === 'prefill') {
      prefill();
    }
  }, [opened, queryClient, prefill]);

  const renders = useRef(0);
  useEffect(() => {
    renders.current += 1;
    // By the route's next render, the chat form that came with the new chat has taken the hello.
    // If none has, nothing waits for one: the hello goes into the message box.
    if (renders.current >= 2 && setupHelloToSend()) {
      consumeSetupHello();
      prefill();
    }
  });
  useEffect(
    () => () => {
      if (setupHelloToSend()) {
        consumeSetupHello();
      }
    },
    [],
  );
}

/**
 * For the chat form: when the chat route took setup's hello for sending, sends it once at the form's
 * mount: the fixed `com_mindstone_onb_first_message`, through `submit`, the handler a Send click uses.
 * If the form can't send then (its box isn't there, or the conversation isn't a new one), the hello goes
 * into the box instead. Nothing waits.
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
  const localize = useLocalize();

  const [latest] = useState(() => ({ current: { conversationId, submit, localize } }));
  latest.current = { conversationId, submit, localize };

  useEffect(() => {
    if (index !== 0 || !consumeSetupHello()) {
      return;
    }
    const hello = latest.current.localize('com_mindstone_onb_first_message');
    methods.setValue('text', hello, { shouldValidate: true });
    const canSend =
      textAreaRef.current != null && latest.current.conversationId === Constants.NEW_CONVO;
    if (!canSend) {
      logger.log('conversation', 'Setup hello put in the message box');
      return;
    }
    methods.handleSubmit((data) => {
      latest.current.submit(data);
    })();
    logger.log('conversation', 'Setup hello sent from navigation state');
  }, [index, latest, methods, textAreaRef]);
}
