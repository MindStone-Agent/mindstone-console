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

/** How long setup's Start a chat waits for the chat's lists before it opens the chat anyway. */
export const SETUP_CHAT_WAIT_MS = 5_000;

/**
 * Whether a new chat can send its first message now: the lists the chat route waits for before it
 * makes a new chat are loaded (the startup config, the endpoints, the models, the person's role, and
 * the agent list when the default model spec needs it). Reads the query cache only, so it decides at
 * once, with no waiting. Setup's Start a chat and the chat route's take both ask this.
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

/** Whether loading the chat's endpoints or models has failed: nothing more is coming. */
export function setupChatListsFailed(queryClient: QueryClient): boolean {
  return (
    queryClient.getQueryState([QueryKeys.endpoints])?.status === 'error' ||
    queryClient.getQueryState([QueryKeys.models])?.status === 'error'
  );
}

/** Waits until the chat is ready, its lists fail, or `capMs` passes. */
export async function waitForSetupChat(
  queryClient: QueryClient,
  capMs: number = SETUP_CHAT_WAIT_MS,
): Promise<void> {
  const started = Date.now();
  while (
    !setupChatReady(queryClient) &&
    !setupChatListsFailed(queryClient) &&
    Date.now() - started < capMs
  ) {
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}

/** Loads the chat's lists from setup's page, so Start a chat can open a chat that's ready. */
export function useSetupChatLists(): void {
  useGetStartupConfig();
  useGetEndpointsQuery();
  // As the chat route asks for them: the cached placeholder (`initial`) doesn't count as loaded.
  useGetModelsQuery({ refetchOnMount: 'always' });
}
