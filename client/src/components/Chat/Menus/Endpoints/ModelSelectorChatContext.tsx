import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { useRecoilValue } from 'recoil';
import type { EModelEndpoint, TConversation } from 'librechat-data-provider';
import type { ConvoGenerator, NewConversationParams } from '~/common';
import { useGetConversation, useNewConvo } from '~/hooks';
import store from '~/store';

interface ModelSelectorChatContextValue {
  endpoint?: EModelEndpoint | null;
  model?: string | null;
  spec?: string | null;
  agent_id?: string | null;
  assistant_id?: string | null;
  getConversation: () => TConversation | null;
  newConversation: ConvoGenerator;
  /**
   * Starts a new chat once this provider has rendered again, so the new-chat path reads the
   * models list as it is now: a read that finished since the last render shows only then.
   */
  newConversationAfterRender: (params: NewConversationParams) => void;
}

const ModelSelectorChatContext = createContext<ModelSelectorChatContextValue | undefined>(
  undefined,
);

export function ModelSelectorChatProvider({ children }: { children: React.ReactNode }) {
  const getConversation = useGetConversation(0);
  const { newConversation: nextNewConversation } = useNewConvo();

  const spec = useRecoilValue(store.conversationSpecByIndex(0));
  const model = useRecoilValue(store.conversationModelByIndex(0));
  const agent_id = useRecoilValue(store.conversationAgentIdByIndex(0));
  const endpoint = useRecoilValue(store.conversationEndpointByIndex(0));
  const assistant_id = useRecoilValue(store.conversationAssistantIdByIndex(0));

  const newConversationRef = useRef(nextNewConversation);
  newConversationRef.current = nextNewConversation;
  const newConversation = useCallback<ConvoGenerator>(
    (params) => newConversationRef.current(params),
    [],
  );

  const [queuedNewChat, setQueuedNewChat] = useState<NewConversationParams | null>(null);
  useEffect(() => {
    if (queuedNewChat === null) {
      return;
    }
    setQueuedNewChat(null);
    newConversationRef.current(queuedNewChat);
  }, [queuedNewChat]);
  const newConversationAfterRender = useCallback(
    (params: NewConversationParams) => setQueuedNewChat(params),
    [],
  );

  /** Context value only created when relevant conversation properties change */
  const contextValue = useMemo<ModelSelectorChatContextValue>(
    () => ({
      model,
      spec,
      agent_id,
      endpoint,
      assistant_id,
      getConversation,
      newConversation,
      newConversationAfterRender,
    }),
    [
      endpoint,
      model,
      spec,
      agent_id,
      assistant_id,
      getConversation,
      newConversation,
      newConversationAfterRender,
    ],
  );

  return (
    <ModelSelectorChatContext.Provider value={contextValue}>
      {children}
    </ModelSelectorChatContext.Provider>
  );
}

export function useModelSelectorChatContext() {
  const context = useContext(ModelSelectorChatContext);
  if (!context) {
    throw new Error('useModelSelectorChatContext must be used within ModelSelectorChatProvider');
  }
  return context;
}
