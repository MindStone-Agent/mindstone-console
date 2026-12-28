/**
 * The Models page (MindStone-Agent #297, #534): the models agents may use
 * (routing.availableModels), the default model for new agents, the vision
 * model and how long conversations get before older messages are dropped or
 * summarized, as controls instead of raw config. Each agent's own model is
 * shown read only, flagged when it is outside the saved list, and the page
 * says which agents use the default.
 * Every save is a patch of one config section through the admin proxy
 * (PATCH config/<section>, with the etag read with the config), so the
 * gateway applies its own checks. The session reload size is the one setting
 * here that always needs advanced settings, so it sits under Advanced with the
 * unlock banner. The background models (MindStone-Agent #317) need them to be
 * set or changed, not cleared: a refused save asks inline and saves again.
 */
import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { request } from 'librechat-data-provider';
import type {
  LengthMode,
  ModelsList,
  ModelConfig,
  BackgroundKey,
  LengthSettings,
  AvailableChoice,
  BackgroundModels,
} from './modelSettings';
import type { TranslationKeys } from '~/hooks';
import {
  agentIds,
  readLength,
  imageModels,
  lengthPatch,
  modelAllowed,
  usableModels,
  withProvider,
  lengthProblem,
  newAgentModel,
  PERCENT_RANGE,
  providerLabel,
  readResumeCap,
  readBackground,
  BACKGROUND_KEYS,
  backgroundPatch,
  followsDefaultModel,
  readAvailableChoice,
  readAvailableModels,
  AVAILABLE_MODELS_MAX,
  BACKGROUND_MODEL_MAX,
  availableModelsNote,
  availableModelsPatch,
  backgroundModelProblem,
  availableModelsProblem,
} from './modelSettings';
import AdvancedRetry, { refusalReason, unlocksWithAdvanced } from './AdvancedRetry';
import { describedAgents, menuAgentName } from './AgentDescriptions';
import { modelsByProvider } from './agents/ModelChoice';
import { CONFIRMATION } from './confirmation';
import { agentsPageLink } from './agentsPage';
import { visibleText } from './visibleText';
import UnlockBanner from './UnlockBanner';
import { useLocalize } from '~/hooks';

const BASE = '/api/mindstone/admin';
const card = 'rounded-xl border border-border-medium bg-surface-primary p-4';
const field = 'w-full rounded border border-border-medium bg-surface-secondary p-2';
const primary = 'rounded bg-surface-submit px-4 py-2 text-white disabled:opacity-50';

type Result = { ok: boolean; text: string };
type SectionKey = 'available' | 'default' | 'vision' | 'background' | 'length' | 'resume';
const SECTIONS: SectionKey[] = ['available', 'default', 'vision', 'background', 'length', 'resume'];
/** An agent as GET /admin/status reports it: its id and the name from its identity file. */
type StatusAgent = { agentId?: unknown; name?: unknown };
/**
 * The sections whose 403 asks for advanced settings inline instead of pointing at the banner, and
 * the config paths a refusal must name for the prompt to help. The retry rebuilds its patch from
 * the fields as they are then, so an edit made while the prompt is open is what gets saved.
 */
const ASK_INLINE: Partial<Record<SectionKey, string[]>> = {
  background: ['routing.backgroundDecisionModel', 'routing.backgroundWriterModel'],
};
const BACKGROUND_LABELS: Record<BackgroundKey, { label: TranslationKeys; hint: TranslationKeys }> =
  {
    backgroundDecisionModel: {
      label: 'com_mindstone_models_bg_decision',
      hint: 'com_mindstone_models_bg_decision_hint',
    },
    backgroundWriterModel: {
      label: 'com_mindstone_models_bg_writer',
      hint: 'com_mindstone_models_bg_writer_hint',
    },
  };
type Refusal = {
  response?: {
    status?: number;
    data?: { error?: unknown; errors?: Array<{ path?: string; error?: string }> };
  };
};

/** What a changed config path is called on this page. */
const PATH_LABELS: Record<string, TranslationKeys> = {
  'routing.availableModels': 'com_mindstone_models_available',
  'routing.defaultModel': 'com_mindstone_models_default',
  'routing.visionModel': 'com_mindstone_models_vision',
  'routing.backgroundDecisionModel': 'com_mindstone_models_bg_decision',
  'routing.backgroundWriterModel': 'com_mindstone_models_bg_writer',
  'contextManagement.mode': 'com_mindstone_models_length_mode',
  'contextManagement.ceilingPercent': 'com_mindstone_models_window_start',
  'contextManagement.floorPercent': 'com_mindstone_models_window_target',
  'contextManagement.minRecentMessages': 'com_mindstone_models_window_min',
  'contextManagement.checkpointWarningPercent': 'com_mindstone_models_compact_warning',
  'contextManagement.compactTargetPercent': 'com_mindstone_models_compact_target',
  'contextManagement.keepRecentTokens': 'com_mindstone_models_compact_keep',
  'routing.pi.resumeCap.maxEntries': 'com_mindstone_models_resume_cap',
};

function useChangeLabel() {
  const localize = useLocalize();
  return useCallback(
    (path: string) => {
      const key = PATH_LABELS[path];
      return key ? localize(key) : visibleText(path);
    },
    [localize],
  );
}

/**
 * A model the config names that isn't in the list offered stays selectable, and says why: not
 * offered by the providers now, or (with `usable`) offered but not in the available models.
 */
function ModelOptions({
  ids,
  current,
  usable,
}: {
  ids: string[];
  current: string;
  usable?: string[];
}) {
  const localize = useLocalize();
  return (
    <>
      {current !== '' && !ids.includes(current) && (
        <option value={current}>
          {localize(
            usable?.includes(current)
              ? 'com_mindstone_models_not_available'
              : 'com_mindstone_models_not_listed',
            { 0: visibleText(current) },
          )}
        </option>
      )}
      {ids.map((id) => (
        <option key={id} value={id}>
          {visibleText(id)}
        </option>
      ))}
    </>
  );
}

function Percent({
  id,
  label,
  value,
  onChange,
}: {
  id: string;
  label: string;
  value: number;
  onChange: (value: number) => void;
}) {
  return (
    <label className="flex flex-col gap-1 text-sm" htmlFor={id}>
      <span className="flex justify-between">
        <span>{label}</span>
        <span className="font-mono" aria-hidden="true">
          {value}%
        </span>
      </span>
      <input
        id={id}
        type="range"
        aria-label={label}
        aria-valuetext={`${value}%`}
        min={PERCENT_RANGE.min}
        max={PERCENT_RANGE.max}
        step={1}
        value={value}
        onChange={(event) => onChange(Number(event.target.value))}
      />
    </label>
  );
}

/** A whole number. What is typed stays as typed until it is a number in range, so clearing the field to retype works. */
function Count({
  id,
  label,
  value,
  min,
  max,
  step,
  onChange,
}: {
  id: string;
  label: string;
  value: number;
  min: number;
  max: number;
  step?: number;
  onChange: (value: number) => void;
}) {
  const [text, setText] = useState(String(value));
  useEffect(() => {
    setText((current) => (Number(current) === value && current !== '' ? current : String(value)));
  }, [value]);
  return (
    <label className="flex flex-col gap-1 text-sm" htmlFor={id}>
      {label}
      <input
        id={id}
        type="number"
        className={field}
        min={min}
        max={max}
        step={step ?? 1}
        value={text}
        onChange={(event) => {
          setText(event.target.value);
          const next = Number(event.target.value);
          if (
            event.target.value.trim() !== '' &&
            Number.isInteger(next) &&
            next >= min &&
            next <= max
          ) {
            onChange(next);
          }
        }}
        onBlur={() => setText(String(value))}
      />
    </label>
  );
}

function SaveLine({ result, testId }: { result: Result | null; testId: string }) {
  return (
    <p
      role="status"
      data-testid={testId}
      className={result?.ok ? 'text-sm text-status-success' : 'text-sm text-status-error'}
    >
      {result?.text ?? ''}
    </p>
  );
}

export default function MindStoneModelsView() {
  const localize = useLocalize();
  const changeLabel = useChangeLabel();
  const [list, setList] = useState<ModelsList | null>(null);
  const [config, setConfig] = useState<ModelConfig | null>(null);
  const [etag, setEtag] = useState<string | null>(null);
  const [advanced, setAdvanced] = useState(false);
  const [loadError, setLoadError] = useState<TranslationKeys | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [results, setResults] = useState<Partial<Record<SectionKey, Result | null>>>({});
  /** The section whose save was refused for want of advanced settings, asking inline. */
  const [askAdvanced, setAskAdvanced] = useState<SectionKey | null>(null);

  const [statusAgents, setStatusAgents] = useState<StatusAgent[] | undefined>(undefined);
  const [available, setAvailable] = useState<AvailableChoice>(readAvailableChoice(null));
  const [defaultModel, setDefaultModel] = useState('');
  const [visionModel, setVisionModel] = useState('');
  const [background, setBackground] = useState<BackgroundModels>(readBackground(null));
  const [length, setLength] = useState<LengthSettings>(readLength(null));
  const [resumeCap, setResumeCap] = useState(readResumeCap(null));

  /** Each section's controls, from the stored config. */
  const resetSection = useCallback((section: SectionKey, next: ModelConfig) => {
    if (section === 'available') setAvailable(readAvailableChoice(next));
    if (section === 'default') setDefaultModel(next.routing?.defaultModel ?? '');
    if (section === 'vision') setVisionModel(next.routing?.visionModel ?? '');
    if (section === 'background') setBackground(readBackground(next));
    if (section === 'length') setLength(readLength(next));
    if (section === 'resume') setResumeCap(readResumeCap(next));
  }, []);

  const showConfig = useCallback(
    (next: ModelConfig, nextEtag: string | null, sections: SectionKey[] = SECTIONS) => {
      setConfig(next);
      setEtag(nextEtag);
      sections.forEach((section) => resetSection(section, next));
    },
    [resetSection],
  );

  const readPermissions = useCallback(async () => {
    const result = await request.get<{ permissions: { advancedSettings: boolean } }>(
      `${BASE}/permissions`,
    );
    setAdvanced(result.permissions.advancedSettings);
  }, []);

  const load = useCallback(async () => {
    // The agents' names, for saying which agents use the default model. Without them, ids are named.
    request
      .get<{ system?: { agents?: StatusAgent[] } }>(`${BASE}/status`)
      .then((status) => setStatusAgents(status?.system?.agents))
      .catch(() => undefined);
    try {
      const [models, current] = await Promise.all([
        request.get<ModelsList>(`${BASE}/models`),
        request.get<{ config: ModelConfig; etag?: string }>(`${BASE}/config`),
        readPermissions(),
      ]);
      setList(models);
      showConfig(current.config ?? {}, current.etag ?? null);
      setLoadError(null);
    } catch (error) {
      const status = (error as Refusal)?.response?.status;
      setLoadError(
        status === 403 ? 'com_mindstone_admin_only' : 'com_mindstone_gateway_unreachable',
      );
    }
  }, [readPermissions, showConfig]);

  useEffect(() => {
    void load();
  }, [load]);

  const usableListed = useMemo(() => usableModels(list), [list]);
  const usable = useMemo(() => usableListed.map((model) => model.id), [usableListed]);
  const readsImages = useMemo(() => imageModels(list).map((model) => model.id), [list]);
  /** The stored list: what the default model may be chosen from. */
  const allowedList = useMemo(() => readAvailableModels(config), [config]);
  const allowed = usable.filter((id) => modelAllowed(allowedList, id));
  const storedDefault = config?.routing?.defaultModel ?? '';
  const defaultOutsideList = storedDefault !== '' && !modelAllowed(allowedList, storedDefault);
  /** What a new agent starts on, as the gateway picks it, when the stored default can't be that. */
  const startModel = newAgentModel(allowed, storedDefault);
  /**
   * Each agent, by the name the model menu shows, with its own model, or null when it answers on
   * the default model; flagged when its own model is outside the saved list (it keeps working).
   */
  const agentModels = useMemo(() => {
    const described = describedAgents(config as Record<string, unknown> | null, statusAgents);
    const names = new Map(described.map((agent) => [agent.id, agent.name]));
    const ids = [...new Set([...described.map((agent) => agent.id), ...agentIds(config)])];
    return ids.map((id) => {
      const own = followsDefaultModel(config, id)
        ? null
        : (config?.agents?.[id]?.defaultModel ?? null);
      return {
        id,
        name: visibleText(menuAgentName(id, names.get(id))),
        own,
        outsideList: own !== null && !modelAllowed(allowedList, own),
      };
    });
  }, [config, statusAgents, allowedList]);
  const followers = agentModels.filter((agent) => agent.own === null).map((agent) => agent.name);
  /** The models the Available models card offers: the providers' own, then any others it lists. */
  const availableOptions = useMemo(
    () => [...new Set([...usable, ...(allowedList ?? []), ...available.ids])],
    [usable, allowedList, available.ids],
  );
  /** The lists grouped by provider, as the Agents page groups its model choice. */
  const everyGroups = useMemo(() => modelsByProvider(usableListed), [usableListed]);
  const checklistGroups = useMemo(
    () => modelsByProvider(availableOptions.map((id) => withProvider(id, list))),
    [availableOptions, list],
  );
  const agentsLink = agentsPageLink();

  const save = async (key: SectionKey, section: string, patch: Record<string, unknown>) => {
    setBusy(key);
    setResults((previous) => ({ ...previous, [key]: null }));
    setAskAdvanced(null);
    try {
      const query = etag ? `?ifMatch=${encodeURIComponent(etag)}` : '';
      const answer = (await request.patch(`${BASE}/config/${section}${query}`, patch)) as {
        changed?: string[];
        restartRequired?: boolean;
      };
      const changed = answer?.changed ?? [];
      const text =
        changed.length === 0
          ? localize('com_mindstone_models_nothing_changed')
          : `${localize('com_mindstone_models_saved', {
              0: changed.map(changeLabel).join(', '),
            })} ${localize(
              answer?.restartRequired
                ? 'com_mindstone_models_restart'
                : 'com_mindstone_models_no_restart',
            )}`;
      setResults((previous) => ({ ...previous, [key]: { ok: true, text } }));
      const current = await request.get<{ config: ModelConfig; etag?: string }>(`${BASE}/config`);
      // Only the saved section takes the stored values; edits not yet saved elsewhere stay.
      showConfig(current.config ?? {}, current.etag ?? null, [key]);
      if (key === 'available') {
        // An unsaved default the new list leaves out goes back to the stored one.
        const saved = readAvailableModels(current.config ?? {});
        setDefaultModel((chosen) =>
          modelAllowed(saved, chosen) ? chosen : (current.config?.routing?.defaultModel ?? ''),
        );
      }
    } catch (error) {
      const response = (error as Refusal)?.response;
      let text = localize('com_mindstone_models_not_saved');
      if (response?.status === 412) {
        text = localize('com_mindstone_stale_save');
      } else if (response?.status === 403 && ASK_INLINE[key]) {
        const reason = refusalReason(error);
        if (unlocksWithAdvanced(error, ASK_INLINE[key] ?? [])) {
          // Asked for inline, below the save; the gateway's own reason is shown with it.
          setAskAdvanced(key);
        } else {
          // A refusal the prompt can't help with (the Console's own, say): shown as it came.
          text = localize('com_mindstone_not_changed');
        }
        if (reason !== undefined) text = `${text} ${visibleText(reason)}`;
      } else if (response?.status === 403) {
        text = localize('com_mindstone_models_needs_unlock');
      } else if (typeof response?.data?.error === 'string') {
        const details = (response.data.errors ?? [])
          .map((item) => item.error)
          .filter((item): item is string => typeof item === 'string');
        text = `${text} ${visibleText([response.data.error, ...details].join(': '))}`;
      }
      setResults((previous) => ({ ...previous, [key]: { ok: false, text } }));
    } finally {
      setBusy(null);
    }
  };

  const setLengthField = <K extends keyof LengthSettings>(name: K, value: LengthSettings[K]) =>
    setLength((previous) => ({ ...previous, [name]: value }));
  const problem = lengthProblem(length);
  const pendingLength = lengthPatch(length, config);
  const lengthChanged =
    JSON.stringify(length) !== JSON.stringify(readLength(config)) &&
    Object.keys(pendingLength).length > 0;
  const pendingAvailable = availableModelsPatch(config, available);
  const availableProblem = availableModelsProblem(available);
  const availableNote = availableModelsNote(config);
  const pendingBackground = backgroundPatch(config, background);
  const backgroundProblems = BACKGROUND_KEYS.map((key) => backgroundModelProblem(background[key]));
  const backgroundBlocked =
    backgroundProblems.some((item) => item !== undefined) ||
    Object.keys(pendingBackground).length === 0;

  return (
    <div className="h-full overflow-y-auto p-6 text-text-primary">
      <div className="mx-auto flex max-w-3xl flex-col gap-4">
        <div className="flex items-center justify-between rounded-xl bg-surface-primary-alt px-5 py-4">
          <h1 className="text-2xl font-semibold">{localize('com_mindstone_models_title')}</h1>
          <Link to="/mindstone" className="text-sm text-link underline hover:text-link-hover">
            {localize('com_mindstone_sec_back')}
          </Link>
        </div>
        <p className="text-sm text-text-secondary">{localize('com_mindstone_models_intro')}</p>
        {loadError && (
          <p role="alert" className="text-status-error" data-testid="ms-models-error">
            {localize(loadError)}
          </p>
        )}
        {!loadError && !config && (
          <p className="text-text-secondary">{localize('com_mindstone_loading')}</p>
        )}

        {config && (
          <>
            {usable.length === 0 && (
              <p className="text-sm text-text-secondary" data-testid="ms-models-none">
                {list?.error
                  ? localize('com_mindstone_models_list_error', { 0: visibleText(list.error) })
                  : localize('com_mindstone_models_no_models')}{' '}
                <Link
                  to="/mindstone/providers"
                  className="text-link underline hover:text-link-hover"
                >
                  {localize('com_mindstone_prov_title')}
                </Link>
              </p>
            )}

            <section className={card} aria-labelledby="ms-models-available">
              <h2 id="ms-models-available" className="mb-1 text-lg font-medium">
                {localize('com_mindstone_models_available')}
              </h2>
              <p className="mb-2 text-sm text-text-secondary">
                {localize('com_mindstone_models_available_hint')}
              </p>
              <p className="mb-2 text-sm">
                <Link
                  to="/mindstone/providers"
                  data-testid="ms-models-providers-link"
                  className="text-link underline hover:text-link-hover"
                >
                  {localize('com_mindstone_models_providers_link')}
                </Link>
              </p>
              <fieldset className="mb-2 flex flex-col gap-1 text-sm">
                <legend className="sr-only">{localize('com_mindstone_models_available')}</legend>
                <label className="flex items-center gap-2">
                  <input
                    type="radio"
                    name="ms-models-available-mode"
                    data-testid="ms-models-available-every"
                    checked={available.every}
                    onChange={() => setAvailable((previous) => ({ ...previous, every: true }))}
                  />
                  {localize('com_mindstone_models_available_every')}
                </label>
                <label className="flex items-center gap-2">
                  <input
                    type="radio"
                    name="ms-models-available-mode"
                    data-testid="ms-models-available-chosen"
                    checked={!available.every}
                    onChange={() =>
                      setAvailable((previous) => ({
                        every: false,
                        // Starting from every model the providers offer: the admin takes some away.
                        ids: previous.ids.length > 0 ? previous.ids : [...usable],
                      }))
                    }
                  />
                  {localize('com_mindstone_models_available_chosen')}
                </label>
              </fieldset>
              {available.every && everyGroups.length > 0 && (
                // Every model: what agents can choose from with every model, read only, one closed group per
                // provider (a fully keyed install lists hundreds).
                <div
                  className="flex flex-col gap-1 text-sm"
                  data-testid="ms-models-available-every-list"
                >
                  <p className="text-text-secondary">
                    {localize('com_mindstone_models_available_every_intro')}
                  </p>
                  {everyGroups.map(([provider, models]) => (
                    <details key={provider} data-testid={`ms-models-available-group-${provider}`}>
                      <summary className="cursor-pointer">
                        {localize('com_mindstone_models_available_group', {
                          0: visibleText(providerLabel(provider, list)),
                          1: String(models.length),
                        })}
                      </summary>
                      <ul className="ml-4 mt-1 flex flex-col gap-0.5">
                        {models.map((model) => (
                          <li
                            key={model.id}
                            className="font-mono"
                            data-testid={`ms-models-available-every-${model.id}`}
                          >
                            {visibleText(model.id)}
                          </li>
                        ))}
                      </ul>
                    </details>
                  ))}
                </div>
              )}
              {!available.every && (
                <div className="flex flex-col gap-2 text-sm" data-testid="ms-models-available-list">
                  {checklistGroups.map(([provider, items]) => (
                    <div
                      key={provider}
                      role="group"
                      aria-label={visibleText(providerLabel(provider, list))}
                      data-testid={`ms-models-available-checkgroup-${provider}`}
                    >
                      <p className="text-xs text-text-secondary">
                        {visibleText(providerLabel(provider, list))}
                      </p>
                      <ul className="flex flex-col gap-1">
                        {items.map(({ id }) => (
                          <li key={id}>
                            <label className="flex items-center gap-2">
                              <input
                                type="checkbox"
                                data-testid={`ms-models-available-${id}`}
                                checked={available.ids.includes(id)}
                                onChange={(event) => {
                                  const on = event.target.checked;
                                  setAvailable((previous) => ({
                                    every: false,
                                    ids: on
                                      ? [...previous.ids.filter((item) => item !== id), id]
                                      : previous.ids.filter((item) => item !== id),
                                  }));
                                }}
                              />
                              <span className="font-mono">
                                {usable.includes(id)
                                  ? visibleText(id)
                                  : localize('com_mindstone_models_not_listed', {
                                      0: visibleText(id),
                                    })}
                              </span>
                            </label>
                          </li>
                        ))}
                      </ul>
                    </div>
                  ))}
                </div>
              )}
              {availableProblem && (
                <p
                  className="mt-1 text-sm text-status-error"
                  data-testid="ms-models-available-problem"
                >
                  {availableProblem === 'empty'
                    ? localize('com_mindstone_models_available_empty')
                    : localize('com_mindstone_models_available_too_many', {
                        0: String(AVAILABLE_MODELS_MAX),
                      })}
                </p>
              )}
              {availableNote && (
                <p
                  className="mt-1 text-sm text-text-secondary"
                  data-testid="ms-models-available-note"
                >
                  {localize(
                    availableNote === 'unreadable'
                      ? 'com_mindstone_models_available_unreadable'
                      : 'com_mindstone_models_available_duplicates',
                  )}
                </p>
              )}
              <button
                type="button"
                className={`${primary} mt-2`}
                data-testid="ms-models-available-save"
                disabled={
                  busy !== null || availableProblem !== undefined || pendingAvailable === undefined
                }
                onClick={() => {
                  if (pendingAvailable) void save('available', 'routing', pendingAvailable);
                }}
              >
                {localize('com_mindstone_models_save')}
              </button>
              <SaveLine result={results.available ?? null} testId="ms-models-available-result" />
            </section>

            <section className={card} aria-labelledby="ms-models-default">
              <h2 id="ms-models-default" className="mb-1 text-lg font-medium">
                {localize('com_mindstone_models_default')}
              </h2>
              <p className="mb-2 text-sm text-text-secondary">
                {localize('com_mindstone_models_default_hint')}
              </p>
              <select
                className={field}
                aria-label={localize('com_mindstone_models_default')}
                data-testid="ms-models-default-select"
                value={defaultModel}
                onChange={(event) => setDefaultModel(event.target.value)}
              >
                <option value="">{localize('com_mindstone_models_pick')}</option>
                <ModelOptions ids={allowed} current={storedDefault} usable={usable} />
              </select>
              {defaultOutsideList && (
                <p
                  className="mt-1 text-sm text-status-warning"
                  data-testid="ms-models-default-not-available"
                >
                  {localize('com_mindstone_models_default_not_available', {
                    0: visibleText(storedDefault),
                  })}
                </p>
              )}
              {startModel !== null && startModel !== storedDefault && (
                // The stored default is unset, or not one agents may use: the gateway starts a new
                // agent on the first available model instead (defaultModelForNew), named here.
                <p
                  className="mt-1 text-sm text-text-secondary"
                  data-testid="ms-models-default-new-agents"
                >
                  {localize('com_mindstone_models_default_new_agents', {
                    0: visibleText(startModel),
                  })}
                </p>
              )}
              <p
                className="mt-1 text-sm text-text-secondary"
                data-testid="ms-models-default-followers"
              >
                {followers.length === 0
                  ? localize('com_mindstone_models_default_no_followers')
                  : localize(
                      storedDefault === ''
                        ? 'com_mindstone_models_default_unset_followers'
                        : 'com_mindstone_models_default_followers',
                      { 0: followers.join(', ') },
                    )}
              </p>
              <div className="mt-2 flex items-center gap-3">
                <button
                  type="button"
                  className={primary}
                  data-testid="ms-models-default-save"
                  disabled={
                    busy !== null ||
                    defaultModel === storedDefault ||
                    // Only a model on the saved list: the gateway checks a default against it.
                    !allowed.includes(defaultModel)
                  }
                  onClick={() => void save('default', 'routing', { defaultModel })}
                >
                  {localize('com_mindstone_models_save')}
                </button>
              </div>
              <SaveLine result={results.default ?? null} testId="ms-models-default-result" />
            </section>

            <section
              className={card}
              aria-labelledby="ms-models-each-agent"
              data-testid="ms-models-each-agent"
            >
              <h2 id="ms-models-each-agent" className="mb-1 text-lg font-medium">
                {localize('com_mindstone_models_each_agent')}
              </h2>
              <p className="text-sm text-text-secondary">
                {localize('com_mindstone_models_each_agent_hint')}
              </p>
              <ul className="mt-2 flex flex-col gap-1 text-sm" data-testid="ms-models-agent-models">
                {agentModels.map((agent) => (
                  <li key={agent.id} data-testid={`ms-models-agent-line-${agent.id}`}>
                    {localize('com_mindstone_models_agent_line', {
                      0: agent.name,
                      1:
                        agent.own === null
                          ? localize(
                              storedDefault === ''
                                ? 'com_mindstone_models_agent_uses_unset_default'
                                : 'com_mindstone_models_agent_uses_default',
                            )
                          : visibleText(agent.own),
                    })}
                    {agent.outsideList && (
                      <span
                        className="ml-1 text-status-warning"
                        data-testid={`ms-models-agent-outside-${agent.id}`}
                      >
                        {localize('com_mindstone_models_agent_outside_list')}
                      </span>
                    )}
                  </li>
                ))}
              </ul>
              {agentsLink && (
                <Link
                  to={agentsLink}
                  data-testid="ms-models-agents-link"
                  className="mt-1 inline-block text-sm text-link underline hover:text-link-hover"
                >
                  {localize('com_mindstone_models_agents_link')}
                </Link>
              )}
            </section>

            <section className={card} aria-labelledby="ms-models-vision">
              <h2 id="ms-models-vision" className="mb-1 text-lg font-medium">
                {localize('com_mindstone_models_vision')}
              </h2>
              <p className="mb-2 text-sm text-text-secondary">
                {localize('com_mindstone_models_vision_hint')}
              </p>
              <select
                className={field}
                aria-label={localize('com_mindstone_models_vision')}
                data-testid="ms-models-vision-select"
                value={visionModel}
                onChange={(event) => setVisionModel(event.target.value)}
              >
                <option value="">{localize('com_mindstone_models_vision_none')}</option>
                <ModelOptions ids={readsImages} current={config.routing?.visionModel ?? ''} />
              </select>
              {readsImages.length === 0 && (
                <p
                  className="mt-1 text-sm text-text-secondary"
                  data-testid="ms-models-vision-empty"
                >
                  {localize('com_mindstone_models_vision_empty')}
                </p>
              )}
              <button
                type="button"
                className={`${primary} mt-2`}
                data-testid="ms-models-vision-save"
                disabled={busy !== null || visionModel === (config.routing?.visionModel ?? '')}
                onClick={() =>
                  void save('vision', 'routing', {
                    visionModel: visionModel === '' ? null : visionModel,
                  })
                }
              >
                {localize('com_mindstone_models_save')}
              </button>
              <SaveLine result={results.vision ?? null} testId="ms-models-vision-result" />
            </section>

            <section className={card} aria-labelledby="ms-models-background">
              <h2 id="ms-models-background" className="mb-1 text-lg font-medium">
                {localize('com_mindstone_models_bg')}
              </h2>
              <p className="mb-2 text-sm text-text-secondary">
                {localize('com_mindstone_models_bg_hint')}
              </p>
              <datalist id="ms-models-bg-options">
                {usable.map((id) => (
                  <option key={id} value={id} />
                ))}
              </datalist>
              <div className="flex flex-col gap-3">
                {BACKGROUND_KEYS.map((name, index) => {
                  const fieldProblem = backgroundProblems[index];
                  const problemId = `ms-models-${name}-problem`;
                  return (
                    <label key={name} className="flex flex-col gap-1 text-sm">
                      <span>{localize(BACKGROUND_LABELS[name].label)}</span>
                      <input
                        type="text"
                        className={field}
                        list="ms-models-bg-options"
                        data-testid={`ms-models-${name}`}
                        value={background[name]}
                        maxLength={BACKGROUND_MODEL_MAX + 50}
                        placeholder={localize('com_mindstone_models_bg_placeholder')}
                        aria-invalid={fieldProblem !== undefined}
                        aria-describedby={fieldProblem ? problemId : undefined}
                        autoCapitalize="none"
                        autoCorrect="off"
                        spellCheck={false}
                        onChange={(event) =>
                          setBackground((previous) => ({
                            ...previous,
                            [name]: event.target.value.replace(/[\r\n]/g, ''),
                          }))
                        }
                      />
                      <span className="text-text-secondary">
                        {localize(BACKGROUND_LABELS[name].hint)}
                      </span>
                      {fieldProblem && (
                        <span id={problemId} className="text-status-error" data-testid={problemId}>
                          {localize(
                            fieldProblem === 'too_long'
                              ? 'com_mindstone_models_bg_too_long'
                              : 'com_mindstone_models_bg_shape',
                            { 0: String(BACKGROUND_MODEL_MAX) },
                          )}
                        </span>
                      )}
                    </label>
                  );
                })}
              </div>
              <button
                type="button"
                className={`${primary} mt-3`}
                data-testid="ms-models-background-save"
                disabled={busy !== null || backgroundBlocked}
                onClick={() => void save('background', 'routing', pendingBackground)}
              >
                {localize('com_mindstone_models_save')}
              </button>
              <SaveLine result={results.background ?? null} testId="ms-models-background-result" />
              {askAdvanced === 'background' && (
                <AdvancedRetry
                  testId="ms-models-background-advanced"
                  text={localize('com_mindstone_models_bg_needs_advanced', { 0: CONFIRMATION })}
                  buttonLabel={localize('com_mindstone_turn_on_and_save')}
                  disabled={busy !== null || backgroundBlocked}
                  onGranted={async () => {
                    await readPermissions().catch(() => undefined);
                    // The fields as they are now, not as they were when the save was refused.
                    await save('background', 'routing', backgroundPatch(config, background));
                  }}
                  onCancel={() => setAskAdvanced(null)}
                />
              )}
            </section>

            <section className={card} aria-labelledby="ms-models-length">
              <h2 id="ms-models-length" className="mb-1 text-lg font-medium">
                {localize('com_mindstone_models_length')}
              </h2>
              <p className="mb-2 text-sm text-text-secondary">
                {localize('com_mindstone_models_length_hint')}
              </p>
              <fieldset className="mb-3 flex flex-col gap-1 text-sm">
                <legend className="sr-only">{localize('com_mindstone_models_length_mode')}</legend>
                {(
                  [
                    ['sliding_window', 'com_mindstone_models_mode_window'],
                    ['auto_compact', 'com_mindstone_models_mode_compact'],
                  ] as Array<[LengthMode, TranslationKeys]>
                ).map(([mode, label]) => (
                  <label key={mode} className="flex items-center gap-2">
                    <input
                      type="radio"
                      name="ms-models-length-mode"
                      value={mode}
                      data-testid={`ms-models-mode-${mode}`}
                      checked={length.mode === mode}
                      onChange={() => setLengthField('mode', mode)}
                    />
                    {localize(label)}
                  </label>
                ))}
              </fieldset>
              {length.mode === 'sliding_window' ? (
                <div className="flex flex-col gap-3" data-testid="ms-models-window">
                  <Percent
                    id="ms-models-window-start"
                    label={localize('com_mindstone_models_window_start')}
                    value={length.ceilingPercent}
                    onChange={(value) => setLengthField('ceilingPercent', value)}
                  />
                  <Percent
                    id="ms-models-window-target"
                    label={localize('com_mindstone_models_window_target')}
                    value={length.floorPercent}
                    onChange={(value) => setLengthField('floorPercent', value)}
                  />
                  <Count
                    id="ms-models-window-min"
                    label={localize('com_mindstone_models_window_min')}
                    value={length.minRecentMessages}
                    min={1}
                    max={10_000}
                    onChange={(value) => setLengthField('minRecentMessages', value)}
                  />
                  {problem && (
                    <p className="text-sm text-status-error" data-testid="ms-models-length-problem">
                      {localize('com_mindstone_models_window_order')}
                    </p>
                  )}
                </div>
              ) : (
                <div className="flex flex-col gap-3" data-testid="ms-models-compact">
                  <Percent
                    id="ms-models-compact-warning"
                    label={localize('com_mindstone_models_compact_warning')}
                    value={length.checkpointWarningPercent}
                    onChange={(value) => setLengthField('checkpointWarningPercent', value)}
                  />
                  <Percent
                    id="ms-models-compact-target"
                    label={localize('com_mindstone_models_compact_target')}
                    value={length.compactTargetPercent}
                    onChange={(value) => setLengthField('compactTargetPercent', value)}
                  />
                  <Count
                    id="ms-models-compact-keep"
                    label={localize('com_mindstone_models_compact_keep')}
                    value={length.keepRecentTokens}
                    min={1}
                    max={10_000_000}
                    step={1000}
                    onChange={(value) => setLengthField('keepRecentTokens', value)}
                  />
                </div>
              )}
              <button
                type="button"
                className={`${primary} mt-3`}
                data-testid="ms-models-length-save"
                disabled={busy !== null || problem !== undefined || !lengthChanged}
                onClick={() => void save('length', 'contextManagement', pendingLength)}
              >
                {localize('com_mindstone_models_save')}
              </button>
              <SaveLine result={results.length ?? null} testId="ms-models-length-result" />
            </section>

            <details className={card} data-testid="ms-models-advanced">
              <summary className="cursor-pointer select-none text-lg font-medium">
                {localize('com_mindstone_models_advanced')}
              </summary>
              <div className="mt-3 flex flex-col gap-3">
                <UnlockBanner onChange={readPermissions} disabled={busy !== null} />
                <Count
                  id="ms-models-resume-cap"
                  label={localize('com_mindstone_models_resume_cap')}
                  value={resumeCap}
                  min={1}
                  max={100_000}
                  onChange={setResumeCap}
                />
                <p className="text-sm text-text-secondary">
                  {localize('com_mindstone_models_resume_cap_hint')}
                </p>
                <button
                  type="button"
                  className={primary}
                  data-testid="ms-models-resume-save"
                  disabled={busy !== null || !advanced || resumeCap === readResumeCap(config)}
                  onClick={() =>
                    void save('resume', 'routing', { pi: { resumeCap: { maxEntries: resumeCap } } })
                  }
                >
                  {localize('com_mindstone_models_save')}
                </button>
                <SaveLine result={results.resume ?? null} testId="ms-models-resume-result" />
              </div>
            </details>
          </>
        )}
      </div>
    </div>
  );
}
