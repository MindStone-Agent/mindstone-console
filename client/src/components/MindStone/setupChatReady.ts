import { useSetRecoilState } from 'recoil';
import { useGetModelsQuery } from 'librechat-data-provider/react-query';
import { QueryKeys, PermissionBits, SystemRoles } from 'librechat-data-provider';
import type {
  TEndpointsConfig,
  TModelsConfig,
  TStartupConfig,
  AgentListResponse,
} from 'librechat-data-provider';
import type { QueryClient } from '@tanstack/react-query';
import { startupConfigKey, useGetEndpointsQuery, useGetStartupConfig } from '~/data-provider';
import { defaultSpecAwaitsAgents } from '~/utils';
import store from '~/store';

/**
 * Whether a new chat can send its first message now: the lists the chat route waits for before it
 * makes a new chat are loaded (the startup config, the endpoints, the models, the person's role, and
 * the agent list when the default model spec needs it). Reads the query cache only, so it decides at
 * once, with no waiting. The chat route's take asks this.
 */
export function setupChatReady(queryClient: QueryClient): boolean {
  const startupConfig = queryClient.getQueryData<TStartupConfig>(startupConfigKey(true));
  const endpoints = queryClient.getQueryData<TEndpointsConfig>([QueryKeys.endpoints]);
  const models = queryClient.getQueryData<TModelsConfig>([QueryKeys.models]);
  const userRole = queryClient.getQueryData([QueryKeys.roles, SystemRoles.USER]);
  if (!startupConfig || !endpoints || !models || models.initial != null || userRole == null) {
    return false;
  }
  if (defaultSpecAwaitsAgents(startupConfig, endpoints, true)) {
    return (
      queryClient.getQueryData<AgentListResponse>([
        QueryKeys.agents,
        { requiredPermission: PermissionBits.VIEW },
      ]) != null
    );
  }
  return true;
}

/** Loads the chat's lists from setup's page, so Start a chat can open a chat that's ready. */
export function useSetupChatLists(): void {
  useGetStartupConfig();
  useGetEndpointsQuery();
  // As the chat route asks for them: the cached placeholder (`initial`) doesn't count as loaded.
  useGetModelsQuery({ refetchOnMount: 'always' });
}

/**
 * Clears the chat page's own conversation, so the chat Start a chat opens is a new one: from a chat the
 * person had open, the chat route would otherwise show that chat and make no new one.
 */
export function useClearSetupChat(): () => void {
  const setConversation = useSetRecoilState(store.conversationByIndex(0));
  return () => setConversation(null);
}
