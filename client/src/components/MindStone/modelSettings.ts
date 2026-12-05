/**
 * The Models page's settings (MindStone-Agent #297): what the gateway stores,
 * read into the page's controls and written back as config patches. Each
 * field is the gateway's own: routing.defaultModel, routing.visionModel,
 * agents.<id>.defaultModel, contextManagement (sliding_window or
 * auto_compact) and routing.pi.resumeCap.maxEntries. The defaults are the
 * gateway's (mindstone-core context/policy.ts and the resume cap's 800), so
 * an unset value shows what the gateway actually uses.
 */

/** A model as GET /admin/models lists it; `input` says whether it reads images (when the gateway says). */
export type ListedModel = {
  id: string;
  provider: string;
  name?: string;
  input?: Array<'text' | 'image'>;
};
export type ListedProvider = { id: string; configured: boolean };
export type ModelsList = { models?: ListedModel[]; providers?: ListedProvider[]; error?: string };

type AgentConfig = { id?: string; defaultModel?: string };
type ContextConfig = {
  mode?: string;
  ceilingPercent?: number;
  floorPercent?: number;
  minRecentMessages?: number;
  checkpointWarningPercent?: number;
  compactTargetPercent?: number;
  keepRecentTokens?: number;
};
export type ModelConfig = {
  routing?: {
    defaultModel?: string;
    visionModel?: string;
    pi?: { resumeCap?: { maxEntries?: number } };
  };
  agents?: Record<string, AgentConfig | undefined>;
  contextManagement?: ContextConfig;
};

export type LengthMode = 'sliding_window' | 'auto_compact';

export type LengthSettings = {
  mode: LengthMode;
  ceilingPercent: number;
  floorPercent: number;
  minRecentMessages: number;
  checkpointWarningPercent: number;
  compactTargetPercent: number;
  keepRecentTokens: number;
};

export const LENGTH_DEFAULTS: LengthSettings = {
  mode: 'sliding_window',
  ceilingPercent: 92,
  floorPercent: 70,
  minRecentMessages: 24,
  checkpointWarningPercent: 85,
  compactTargetPercent: 92,
  keepRecentTokens: 20_000,
};

export const RESUME_CAP_DEFAULT = 800;

/** The bounds the page offers; the gateway takes 1-99 % and clamps the rest. */
export const PERCENT_RANGE = { min: 10, max: 99 } as const;

const numberOr = (value: unknown, fallback: number): number =>
  typeof value === 'number' && Number.isFinite(value) ? value : fallback;

/** Models from providers that have a key, as setup lists them. */
export function usableModels(list: ModelsList | null): ListedModel[] {
  const configured = new Set(
    (list?.providers ?? []).filter((provider) => provider.configured).map((p) => p.id),
  );
  return (list?.models ?? []).filter((model) => configured.has(model.provider));
}

/** The usable models the gateway records as reading images. */
export function imageModels(list: ModelsList | null): ListedModel[] {
  return usableModels(list).filter((model) => model.input?.includes('image') === true);
}

/** The configured agents, the default one first. */
export function agentIds(config: ModelConfig | null): string[] {
  const ids = Object.keys(config?.agents ?? {}).sort((a, b) => a.localeCompare(b));
  return ids.includes('default') ? ['default', ...ids.filter((id) => id !== 'default')] : ids;
}

export function readLength(config: ModelConfig | null): LengthSettings {
  const stored = config?.contextManagement ?? {};
  return {
    mode: stored.mode === 'auto_compact' ? 'auto_compact' : 'sliding_window',
    ceilingPercent: numberOr(stored.ceilingPercent, LENGTH_DEFAULTS.ceilingPercent),
    floorPercent: numberOr(stored.floorPercent, LENGTH_DEFAULTS.floorPercent),
    minRecentMessages: numberOr(stored.minRecentMessages, LENGTH_DEFAULTS.minRecentMessages),
    checkpointWarningPercent: numberOr(
      stored.checkpointWarningPercent,
      LENGTH_DEFAULTS.checkpointWarningPercent,
    ),
    compactTargetPercent: numberOr(
      stored.compactTargetPercent,
      LENGTH_DEFAULTS.compactTargetPercent,
    ),
    keepRecentTokens: numberOr(stored.keepRecentTokens, LENGTH_DEFAULTS.keepRecentTokens),
  };
}

export function readResumeCap(config: ModelConfig | null): number {
  return numberOr(config?.routing?.pi?.resumeCap?.maxEntries, RESUME_CAP_DEFAULT);
}

/** Why the length settings can't be saved, if they can't: the gateway refuses a target at or above the start. */
export function lengthProblem(settings: LengthSettings): 'floor_above_ceiling' | undefined {
  return settings.mode === 'sliding_window' && settings.floorPercent >= settings.ceilingPercent
    ? 'floor_above_ceiling'
    : undefined;
}

/**
 * The contextManagement patch: the mode and that mode's own fields. The
 * recent-token budget is sent only when it is stored already or changed from
 * the gateway's default: the gateway's secret guard refuses a first write of
 * any key named like `...Tokens` (MindStone-Agent #297 follow-up), and leaving
 * it out keeps the default, which is the same value.
 */
export function lengthPatch(settings: LengthSettings, config?: ModelConfig | null): ContextConfig {
  if (settings.mode === 'auto_compact') {
    const storedKeep = config?.contextManagement?.keepRecentTokens;
    const sendKeep =
      storedKeep !== undefined || settings.keepRecentTokens !== LENGTH_DEFAULTS.keepRecentTokens;
    return {
      mode: 'auto_compact',
      checkpointWarningPercent: settings.checkpointWarningPercent,
      compactTargetPercent: settings.compactTargetPercent,
      ...(sendKeep ? { keepRecentTokens: settings.keepRecentTokens } : {}),
    };
  }
  return {
    mode: 'sliding_window',
    ceilingPercent: settings.ceilingPercent,
    floorPercent: settings.floorPercent,
    minRecentMessages: settings.minRecentMessages,
  };
}

/** The agents patch: a chosen model, or null to use the default (the key is removed). */
export function agentsPatch(
  config: ModelConfig | null,
  choices: Record<string, string>,
): Record<string, { defaultModel: string | null }> {
  const patch: Record<string, { defaultModel: string | null }> = {};
  for (const id of agentIds(config)) {
    const stored = config?.agents?.[id]?.defaultModel ?? '';
    const chosen = choices[id] ?? stored;
    if (chosen !== stored) {
      patch[id] = { defaultModel: chosen === '' ? null : chosen };
    }
  }
  return patch;
}
