/**
 * One hook for the Agents page's reads and writes, in either scope (MindStone-Agent #534 §3.6):
 *
 * - `admin`: the configured agents, through the Console's admin proxy (/api/mindstone/admin/agents).
 * - `user`: a User's own agents (/api/mindstone/agents), for the User scope of the same components.
 *
 * Each scope has its own query keys, so the two never share a cache. Every write that succeeds reads
 * the scope's list and options again, and the chat's agent names and model list, so a new, renamed
 * or removed agent shows everywhere without a reload. A change or a removal carries the agent's own
 * etag as `?ifMatch=` (the proxy turns it into If-Match); a create carries none.
 */
import { useCallback, useMemo } from 'react';
import { QueryKeys, request } from 'librechat-data-provider';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { QueryClient } from '@tanstack/react-query';
import type {
  AgentOptions,
  AgentsScope,
  AnyAgentView,
  CreateAgentBody,
  UpdateAgentBody,
} from './types';

/**
 * Resolves once no read of the models list is in flight. The names read this hook starts can
 * start a models read of its own (refreshModelsWhenAgentsChange), which cancels the one started
 * here; that cancelled read resolves at once, before the list that names a new agent is in. The
 * query cache says when every models read has settled, so nothing waits on a timer.
 */
export function modelsReadsSettled(queryClient: QueryClient): Promise<void> {
  const settled = () => queryClient.isFetching([QueryKeys.models]) === 0;
  if (settled()) {
    return Promise.resolve();
  }
  return new Promise((resolve) => {
    const unsubscribe = queryClient.getQueryCache().subscribe(() => {
      if (settled()) {
        unsubscribe();
        resolve();
      }
    });
  });
}

export const AGENTS_BASE: Record<AgentsScope, string> = {
  admin: '/api/mindstone/admin/agents',
  user: '/api/mindstone/agents',
};

/** The query key of a scope's agent list. */
export function agentsListKey(scope: AgentsScope) {
  return ['mindstoneAgents', scope] as const;
}

/** The query key of a scope's New agent options. */
export function agentsOptionsKey(scope: AgentsScope) {
  return ['mindstoneAgentOptions', scope] as const;
}

/** The chat's agent names (useMindStoneModelNames). */
export const NAMES_KEY = ['mindstoneModelNames'] as const;

type ListAnswer = { ok?: boolean; agents?: AnyAgentView[]; removing?: unknown[] };

/** The path of one agent, with its etag as ifMatch when given. */
export function agentPath(scope: AgentsScope, id: string, etag?: string): string {
  const path = `${AGENTS_BASE[scope]}/${encodeURIComponent(id)}`;
  return etag === undefined ? path : `${path}?ifMatch=${encodeURIComponent(etag)}`;
}

export type AgentsApi = ReturnType<typeof useAgentsApi>;

export default function useAgentsApi(
  scope: AgentsScope,
  want: { list?: boolean; options?: boolean } = { list: true, options: true },
) {
  const queryClient = useQueryClient();
  const base = AGENTS_BASE[scope];

  const list = useQuery({
    queryKey: agentsListKey(scope),
    queryFn: async () => {
      const result = await request.get<ListAnswer>(base);
      return Array.isArray(result?.agents) ? result.agents : [];
    },
    enabled: want.list !== false,
    retry: false,
    refetchOnWindowFocus: false,
  });

  const options = useQuery({
    queryKey: agentsOptionsKey(scope),
    queryFn: async () => {
      const result = await request.get<AgentOptions>(`${base}/options`);
      return {
        ...result,
        models: Array.isArray(result?.models) ? result.models : [],
        defaultModelForNew: result?.defaultModelForNew ?? null,
        canCreate: result?.canCreate === true,
      } as AgentOptions;
    },
    enabled: want.options !== false,
    retry: false,
    refetchOnWindowFocus: false,
  });

  /** Everything a write can change, read again; the write's own answer doesn't wait on a failed read. */
  const refreshAfterWrite = useCallback(async () => {
    await Promise.all([
      queryClient.invalidateQueries(agentsListKey(scope)),
      queryClient.invalidateQueries(agentsOptionsKey(scope)),
      queryClient.invalidateQueries(NAMES_KEY),
      queryClient.invalidateQueries([QueryKeys.models]),
    ]);
    await modelsReadsSettled(queryClient);
  }, [queryClient, scope]);

  const create = useCallback(
    async (body: CreateAgentBody): Promise<AnyAgentView | undefined> => {
      const result = await request.post(base, body);
      await refreshAfterWrite();
      return (result as { agent?: AnyAgentView } | undefined)?.agent;
    },
    [base, refreshAfterWrite],
  );

  const update = useCallback(
    async (
      agent: { id: string; etag: string },
      body: UpdateAgentBody,
    ): Promise<AnyAgentView | undefined> => {
      const result = await request.patch(agentPath(scope, agent.id, agent.etag), body);
      await refreshAfterWrite();
      return (result as { agent?: AnyAgentView } | undefined)?.agent;
    },
    [scope, refreshAfterWrite],
  );

  const remove = useCallback(
    async (agent: { id: string; etag: string }): Promise<unknown> => {
      const result = await request.delete(agentPath(scope, agent.id, agent.etag));
      await refreshAfterWrite();
      return result;
    },
    [scope, refreshAfterWrite],
  );

  return useMemo(
    () => ({ scope, list, options, create, update, remove }),
    [scope, list, options, create, update, remove],
  );
}
