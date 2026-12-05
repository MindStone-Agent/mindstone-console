import { QueryKeys, request } from 'librechat-data-provider';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { QueryClient } from '@tanstack/react-query';

/** The Console's gateway endpoint, as named in mindstone/librechat.yaml. */
export const MINDSTONE_ENDPOINT = 'MindStone';

/**
 * The models the menu lists for MindStone: its agents (mindstone/<agentId>).
 * The gateway's list also carries the provider ids its agents run on, for
 * clients configured against them; in the menu each would be a second row
 * that runs the default agent under a raw id (#63). If the list has no agent
 * at all it is left as it is, so the menu is never empty.
 */
export function mindStoneMenuModels(models: string[]): string[] {
  const agents = models.filter((model) => model.startsWith('mindstone/'));
  return agents.length > 0 ? agents : models;
}

/** Every endpoint's model list as fetched, with MindStone's cut to what its menu lists. */
export function withMindStoneMenuModels<T extends Record<string, string[]> | undefined>(
  config: T,
): T {
  const listed = config?.[MINDSTONE_ENDPOINT];
  if (!config || !Array.isArray(listed)) return config;
  return { ...config, [MINDSTONE_ENDPOINT]: mindStoneMenuModels(listed) };
}

/**
 * How a model reads in the "@" mention list and what it selects: a MindStone
 * agent by its name, as in the model menu, and still by its id underneath.
 * Any other model reads as its id.
 */
export function mentionModelLabel(
  endpoint: string | undefined,
  model: string,
  names: Record<string, string> | undefined,
  descriptions?: Record<string, string>,
): { label: string; model: string; description?: string } {
  const isMindStone = endpoint === MINDSTONE_ENDPOINT;
  const name = isMindStone ? names?.[model] : undefined;
  const description = isMindStone ? descriptions?.[model] : undefined;
  return description
    ? { label: name ?? model, model, description }
    : { label: name ?? model, model };
}

/**
 * The descriptions the model menu shows under its rows for an endpoint:
 * MindStone's agents have them, no other endpoint's models do.
 */
export function mindStoneMenuDescriptions(
  endpoint: string | undefined,
  descriptions: Record<string, string> | undefined,
): Record<string, string> | undefined {
  return endpoint === MINDSTONE_ENDPOINT ? descriptions : undefined;
}

/**
 * The one model MindStone lists, when it lists exactly one. Its row in the
 * model menu then selects that model: a menu of one inside it adds nothing.
 * No other endpoint has this, however many models it lists.
 */
export function mindStoneOnlyModel(
  endpoint: { value: string; models?: Array<{ name: string }> } | undefined,
): string | undefined {
  if (endpoint?.value !== MINDSTONE_ENDPOINT || endpoint.models?.length !== 1) return undefined;
  return endpoint.models[0].name;
}

/**
 * The description beside the name on the selected-model button: that of
 * MindStone's one agent while it is the selected model. With a single agent
 * its row in the menu has no menu of its own: the description is on that row
 * and, while the agent is selected, here.
 */
export function mindStoneOnlyModelDescription(
  endpoints: Array<{
    value: string;
    models?: Array<{ name: string }>;
    modelDescriptions?: Record<string, string>;
  }>,
  selected: { endpoint?: string | null; model?: string | null; modelSpec?: string | null },
): string | undefined {
  const endpoint = endpoints.find((entry) => entry.value === MINDSTONE_ENDPOINT);
  const only = mindStoneOnlyModel(endpoint);
  if (!only || selected.modelSpec || selected.endpoint !== MINDSTONE_ENDPOINT) return undefined;
  return selected.model === only ? endpoint?.modelDescriptions?.[only] : undefined;
}

/** The model id a mention row selects: its own id when it is shown by a display name, else its label. */
export function mentionOptionModel(option: { label?: string; model?: string }): string | undefined {
  return option.model ?? option.label;
}

/**
 * Display names for MindStone's models (#53): each agent is listed as
 * mindstone/<agentId>, and the model menu shows the agent's name instead.
 * Any signed-in user may read them; a failure just leaves the ids.
 */
export default function useMindStoneModelNames(enabled: boolean) {
  return useMindStoneModelInfo(enabled)?.names;
}

/**
 * The one-line description of each MindStone agent that has one, by model id.
 * It comes with the names, in the same request: asking for both costs one read.
 */
export function useMindStoneModelDescriptions(enabled: boolean) {
  return useMindStoneModelInfo(enabled)?.descriptions;
}

type MindStoneModelInfo = {
  names: Record<string, string>;
  /** Absent from a server that does not send descriptions yet. */
  descriptions?: Record<string, string>;
};

/** The agents the names last gave, when they gave any: one memory per page (per query client). */
const lastAgents = new WeakMap<QueryClient, string>();
/** Set when the names came empty after a set was remembered: the gateway may have been unreadable. */
const maybeUnreadable = new WeakSet<QueryClient>();
/** Set while a re-read of the models is in flight. */
const rereading = new WeakSet<QueryClient>();

/**
 * An agent added or removed on the gateway shows in the model menu without a
 * reload: the names are read again every ten seconds, the models only once.
 * The agent ids (mindstone/<agentId>) of each names answer are compared with
 * a set remembered per query client. Only the ids count: a renamed agent or a
 * changed description does nothing here. A failed read of the names does not
 * get here at all. The rule, for each names answer:
 *
 * - Empty or missing names (a gateway that can't be read gives none): if a set
 *   is remembered, it is noted that the gateway may have been unreadable.
 *   Nothing else is done.
 * - Names with agents and nothing remembered: the set is remembered. Nothing
 *   else is done.
 * - The same set as remembered, and no note: nothing is done.
 * - Otherwise (the set changed, or the names came back after being empty) the
 *   models are marked stale so they are read again. The names coming back
 *   count because the server answers a models read with a default list while
 *   it can't read the gateway, and a page that took that list has to read
 *   again once the gateway is back.
 *
 * The new set is remembered, and the note dropped, only after that re-read
 * answered. If it failed, the old memory and the note stay, so the next names
 * answer asks again: a failing /api/models is retried at most once per names
 * answer, which is once every ten seconds, and that is acceptable. A models
 * query nothing is using is only marked stale, and that counts as answered:
 * it is read when something uses it. While a re-read is in flight further
 * names answers start no other. An empty answer during the flight is still
 * noted and the note outlives that re-read, since the re-read may have got the
 * default list.
 *
 * The names are not compared with the models list, because the two differ for
 * good reasons and can stay different: a regular user's models hold only the
 * agents that user may address while the names hold every agent, and the
 * models can hold mindstone/ ids that are not agents (a routing default, or
 * mindstone/default when no agents are configured). A comparison would ask
 * for the models again for as long as the page is open.
 */
export function refreshModelsWhenAgentsChange(
  queryClient: QueryClient,
  names: Record<string, string> | undefined,
): void {
  const agents = Object.keys(names ?? {})
    .filter((model) => model.startsWith('mindstone/'))
    .sort();
  if (agents.length === 0) {
    if (lastAgents.has(queryClient)) maybeUnreadable.add(queryClient);
    return;
  }
  const seen = JSON.stringify(agents);
  const last = lastAgents.get(queryClient);
  if (last === undefined) {
    lastAgents.set(queryClient, seen);
    return;
  }
  const cameBack = maybeUnreadable.has(queryClient);
  if (last === seen && !cameBack) return;
  if (rereading.has(queryClient)) return;
  rereading.add(queryClient);
  // The note is taken down for the flight and put back if the re-read fails, so that one
  // made during the flight is told apart from the one this re-read answers.
  maybeUnreadable.delete(queryClient);
  // With throwOnError a failed read of a models query in use rejects here.
  void queryClient
    .invalidateQueries([QueryKeys.models], undefined, { throwOnError: true })
    .then(
      () => {
        lastAgents.set(queryClient, seen);
      },
      () => {
        if (cameBack) maybeUnreadable.add(queryClient);
      },
    )
    .finally(() => {
      rereading.delete(queryClient);
    });
}

function useMindStoneModelInfo(enabled: boolean) {
  const queryClient = useQueryClient();
  const { data } = useQuery({
    queryKey: ['mindstoneModelNames'],
    // The check runs here, once for each read of the names, however many components use them.
    queryFn: async () => {
      const info = await request.get<MindStoneModelInfo>('/api/mindstone-model-names');
      refreshModelsWhenAgentsChange(queryClient, info?.names);
      return info;
    },
    enabled,
    // With the server's ten seconds: a renamed agent shows within about twenty (#56),
    // in a page that stays open too. The interval waits while the tab is hidden.
    staleTime: 10_000,
    refetchInterval: 10_000,
    retry: false,
  });
  return data;
}
