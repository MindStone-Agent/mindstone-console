/**
 * The Models page's settings (MindStone-Agent #297): what the gateway stores,
 * read into the page's controls and written back as config patches. Each
 * field is the gateway's own: routing.defaultModel, routing.visionModel,
 * routing.backgroundDecisionModel and routing.backgroundWriterModel,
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
    backgroundDecisionModel?: string;
    backgroundWriterModel?: string;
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

/**
 * Why the length settings shouldn't be saved as they are: with the target at or
 * above the start, the gateway would quietly lower the target to one below the
 * start, which isn't what the sliders show.
 */
export function lengthProblem(settings: LengthSettings): 'floor_above_ceiling' | undefined {
  return settings.mode === 'sliding_window' && settings.floorPercent >= settings.ceilingPercent
    ? 'floor_above_ceiling'
    : undefined;
}

const MODE_FIELDS: Record<LengthMode, Array<keyof LengthSettings>> = {
  sliding_window: ['mode', 'ceilingPercent', 'floorPercent', 'minRecentMessages'],
  auto_compact: ['mode', 'checkpointWarningPercent', 'compactTargetPercent', 'keepRecentTokens'],
};

/**
 * The contextManagement patch: of the chosen mode's fields, those the admin
 * changed and those already stored. A default nobody touched stays unset, so
 * it follows the gateway's default.
 */
export function lengthPatch(settings: LengthSettings, config: ModelConfig | null): ContextConfig {
  const stored = (config?.contextManagement ?? {}) as Record<string, unknown>;
  const shown = readLength(config);
  const patch: Record<string, unknown> = {};
  for (const key of MODE_FIELDS[settings.mode]) {
    if (stored[key] !== undefined || settings[key] !== shown[key]) {
      patch[key] = settings[key];
    }
  }
  return patch as ContextConfig;
}

/** The background models (MindStone-Agent #317): the decision model and the writer. */
export type BackgroundKey = 'backgroundDecisionModel' | 'backgroundWriterModel';
export type BackgroundModels = Record<BackgroundKey, string>;
export const BACKGROUND_KEYS: BackgroundKey[] = [
  'backgroundDecisionModel',
  'backgroundWriterModel',
];
export const BACKGROUND_MODEL_MAX = 200;
/** The gateway's own check (mindstone-core wizard/config.ts): provider/model, no spaces. */
const BACKGROUND_MODEL = /^[^/\s]+\/\S+$/;

export function readBackground(config: ModelConfig | null): BackgroundModels {
  return {
    backgroundDecisionModel: config?.routing?.backgroundDecisionModel ?? '',
    backgroundWriterModel: config?.routing?.backgroundWriterModel ?? '',
  };
}

/** Why a typed background model won't be accepted; empty is fine (it clears the setting). */
export function backgroundModelProblem(value: string): 'too_long' | 'shape' | undefined {
  const text = value.trim();
  if (text === '') return undefined;
  if (text.length > BACKGROUND_MODEL_MAX) return 'too_long';
  return BACKGROUND_MODEL.test(text) ? undefined : 'shape';
}

/** The routing patch for the background models: each changed one, or null to clear it. */
export function backgroundPatch(
  config: ModelConfig | null,
  typed: BackgroundModels,
): Partial<Record<BackgroundKey, string | null>> {
  const stored = readBackground(config);
  const patch: Partial<Record<BackgroundKey, string | null>> = {};
  for (const key of BACKGROUND_KEYS) {
    const next = typed[key].trim();
    if (next !== stored[key]) {
      patch[key] = next === '' ? null : next;
    }
  }
  return patch;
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
