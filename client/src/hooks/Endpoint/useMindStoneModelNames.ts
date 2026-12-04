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
): { label: string; model: string } {
  const name = endpoint === MINDSTONE_ENDPOINT ? names?.[model] : undefined;
  return { label: name ?? model, model };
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
  const { data } = useQuery({
    queryKey: ['mindstoneModelNames'],
    queryFn: () => request.get<{ names: Record<string, string> }>('/api/mindstone-model-names'),
    enabled,
    // With the server's ten seconds: a renamed agent shows within about twenty (#56).
    staleTime: 10_000,
    retry: false,
  });
  return data?.names;
}
