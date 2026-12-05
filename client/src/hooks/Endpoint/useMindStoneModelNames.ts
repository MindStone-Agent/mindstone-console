import { useQuery } from '@tanstack/react-query';
import { request } from 'librechat-data-provider';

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

function useMindStoneModelInfo(enabled: boolean) {
  const { data } = useQuery({
    queryKey: ['mindstoneModelNames'],
    queryFn: () => request.get<MindStoneModelInfo>('/api/mindstone-model-names'),
    enabled,
    // With the server's ten seconds: a renamed agent shows within about twenty (#56),
    // in a page that stays open too. The interval waits while the tab is hidden.
    staleTime: 10_000,
    refetchInterval: 10_000,
    retry: false,
  });
  return data;
}
