/**
 * The Models page's settings (MindStone-Agent #297, #534): what the gateway
 * stores, read into the page's controls and written back as config patches.
 * Each field is the gateway's own: routing.availableModels,
 * routing.defaultModel, routing.visionModel, routing.backgroundDecisionModel
 * and routing.backgroundWriterModel, contextManagement (sliding_window or
 * auto_compact) and routing.pi.resumeCap.maxEntries. An agent's own model
 * (agents.<id>.defaultModel) is read only, to say which agents use the
 * default. The defaults are the gateway's (mindstone-core context/policy.ts
 * and the resume cap's 800), so an unset value shows what the gateway
 * actually uses.
 */

/** A model as GET /admin/models lists it; `input` says whether it reads images (when the gateway says). */
export type ListedModel = {
  id: string;
  provider: string;
  name?: string;
  input?: Array<'text' | 'image'>;
};
/** A provider as GET /admin/models lists it; `name` is the one the gateway shows (Pi's provider name). */
export type ListedProvider = { id: string; configured: boolean; name?: string };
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
    defaultAgentId?: string;
    availableModels?: unknown;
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

/**
 * A model id with its provider: the provider the listing gives it, or, for an id the providers
 * don't list (one a saved list still names), the part before its first slash.
 */
export function withProvider(
  id: string,
  list: ModelsList | null,
): { id: string; provider: string } {
  const listed = (list?.models ?? []).find((model) => model.id === id);
  return { id, provider: listed?.provider ?? id.slice(0, Math.max(0, id.indexOf('/'))) };
}

/** A provider's name as the listing gives it, or its id when the listing gives none. */
export function providerLabel(providerId: string, list: ModelsList | null): string {
  const name = (list?.providers ?? []).find((provider) => provider.id === providerId)?.name;
  return typeof name === 'string' && name.trim() !== '' ? name : providerId;
}

/**
 * The model a new agent starts on, as the gateway picks it (GET /admin/agents/options,
 * defaultModelForNew): the stored default when agents may use it, else the first model they may
 * use, in listing order; null when there is none. `allowed` is the usable models on the saved list.
 */
export function newAgentModel(allowed: string[], storedDefault: string): string | null {
  if (storedDefault !== '' && allowed.includes(storedDefault)) return storedDefault;
  return allowed[0] ?? null;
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

/** The gateway's limits on routing.availableModels (mindstone-core config/model-allowlist.ts). */
export const AVAILABLE_MODELS_MAX = 500;
const AVAILABLE_MODEL_ID_MAX = 200;
const AVAILABLE_MODEL_ID = /^[^/\s\p{Cc}\p{Cf}]+\/[^\s\p{Cc}\p{Cf}]+$/u;

/**
 * The models agents may use (routing.availableModels), read as the gateway reads it: a list of
 * provider/model ids, or null for every model. Unset, and a value the gateway can't read as a
 * list (empty, too long, or holding something that isn't a model id), allow every model.
 */
export function readAvailableModels(config: ModelConfig | null): string[] | null {
  const value = config?.routing?.availableModels;
  if (!Array.isArray(value) || value.length === 0 || value.length > AVAILABLE_MODELS_MAX) {
    return null;
  }
  const ids = value.filter(
    (id): id is string =>
      typeof id === 'string' && id.length <= AVAILABLE_MODEL_ID_MAX && AVAILABLE_MODEL_ID.test(id),
  );
  return ids.length === value.length ? ids : null;
}

/** Whether a model may be chosen: every model when there is no list, else exactly the ids listed. */
export function modelAllowed(list: string[] | null, id: string): boolean {
  return list === null || list.includes(id);
}

/** What the Available models card shows: every model, or only the ones checked. */
export type AvailableChoice = { every: boolean; ids: string[] };

export function readAvailableChoice(config: ModelConfig | null): AvailableChoice {
  const list = readAvailableModels(config);
  return list === null ? { every: true, ids: [] } : { every: false, ids: list };
}

/**
 * Why the Available models card can't be saved as it is: the gateway refuses an empty list and
 * one of more than AVAILABLE_MODELS_MAX models (mindstone-core config/model-allowlist.ts).
 */
export function availableModelsProblem(choice: AvailableChoice): 'empty' | 'too_many' | undefined {
  if (choice.every) return undefined;
  const count = new Set(choice.ids).size;
  if (count === 0) return 'empty';
  return count > AVAILABLE_MODELS_MAX ? 'too_many' : undefined;
}

/**
 * Why Save is offered for a list nobody changed on the page: the stored value isn't a list the
 * gateway can read (so every model is allowed now), or it names a model more than once.
 */
export function availableModelsNote(
  config: ModelConfig | null,
): 'unreadable' | 'duplicates' | undefined {
  if (config?.routing?.availableModels === undefined) return undefined;
  const list = readAvailableModels(config);
  if (list === null) return 'unreadable';
  return new Set(list).size !== list.length ? 'duplicates' : undefined;
}

/**
 * The routing patch for the list: null removes it (every model), or the chosen ids. Undefined when
 * nothing changed: the same ids in another order are the same list.
 */
export function availableModelsPatch(
  config: ModelConfig | null,
  choice: AvailableChoice,
): { availableModels: string[] | null } | undefined {
  const stored = config?.routing?.availableModels;
  if (choice.every) return stored === undefined ? undefined : { availableModels: null };
  const list = readAvailableModels(config);
  const ids = [...new Set(choice.ids)];
  const same = list !== null && list.length === ids.length && ids.every((id) => list.includes(id));
  return same ? undefined : { availableModels: ids };
}

/**
 * "mindstone/<agentId>" names an agent, not a model, when <agentId> is "default", the routing
 * default agent or a configured agent (mindstone-core chat/run.ts, isAgentModelAlias).
 */
export function isAgentModelAlias(id: string, config: ModelConfig | null): boolean {
  const match = /^mindstone\/([A-Za-z0-9_.-]+)$/.exec(id);
  if (!match) return false;
  const agentId = match[1];
  return (
    agentId === 'default' ||
    agentId === config?.routing?.defaultAgentId ||
    Object.prototype.hasOwnProperty.call(config?.agents ?? {}, agentId)
  );
}

/**
 * Whether an agent answers on routing.defaultModel: it has no model of its own, or only an agent
 * alias, which setup writes as a placeholder (mindstone-core chat/run.ts, resolveAgentModelId).
 */
export function followsDefaultModel(config: ModelConfig | null, agentId: string): boolean {
  const own = config?.agents?.[agentId]?.defaultModel;
  return !own || isAgentModelAlias(own, config);
}
