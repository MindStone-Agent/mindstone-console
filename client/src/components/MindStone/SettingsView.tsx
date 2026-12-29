/**
 * MindStone settings (MindStone-Agent #38, P2): the Console's view of the
 * gateway admin API, through the server-side proxy at /api/mindstone/admin.
 * Onboarding checklist, per-section config editing (secrets masked), secret
 * storage, and the advanced-settings permission. The raw agents section is
 * offered only with advanced settings on (MindStone-Agent #534); the Models
 * page shows each agent's model and sets the available models.
 */
import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { request } from 'librechat-data-provider';
import type { TranslationKeys } from '~/hooks';
import type { StatusSteps } from './steps';
import { CONFIRMATION, confirmationMatches, normalizeConfirmation } from './confirmation';
import TeamsConnector, { type TeamsStatusRow } from './TeamsConnector';
import SystemStatus, { type SystemStatusData } from './SystemStatus';
import { useAuthContext, useLocalize } from '~/hooks';
import AgentDescriptions from './AgentDescriptions';
import UsersAgentsCard from './UsersAgentsCard';
import RestartGateway from './RestartGateway';
import { changedOnly } from './configPatch';
import UpdatesCard from './UpdatesCard';
import { linkableStep } from './steps';
import ShellTools from './ShellTools';
import YourSetup from './YourSetup';
import AboutYou from './AboutYou';
import WebTools from './WebTools';
import PlanTool from './PlanTool';

type Status = { onboarded: boolean; steps: StatusSteps; system?: SystemStatusData };
type Permissions = {
  advancedSettings: boolean;
  grantedBy?: string;
  grantedAt?: string;
  expiresAt?: string;
};
type FieldError = { path?: string; error: string };

const BASE = '/api/mindstone/admin';
const SECTIONS = [
  'routing',
  'sandbox',
  'agents',
  'memory',
  'channels',
  'session',
  'contextManagement',
  'personas',
  'workflows',
  'knowledgebases',
  'observability',
  'onboarding',
  'gateway',
  'skills',
  'packs',
  'workspace',
  'tools',
];
/** The raw sections shown only with advanced settings on. */
const ADVANCED_SECTIONS = new Set(['agents']);

/** Checklist names; a step the gateway adds later shows its own name. */
const STEP_LABELS: Partial<Record<string, TranslationKeys>> = {
  provider: 'com_mindstone_step_provider',
  persona: 'com_mindstone_step_persona',
  memory: 'com_mindstone_step_memory',
  connectors: 'com_mindstone_step_connectors',
  identity: 'com_mindstone_step_identity',
};
/** Where guided setup picks up a checklist step that isn't done, once it can be opened. */
const STEP_LINKS: Partial<Record<string, { step: string; label: TranslationKeys }>> = {
  memory: { step: 'memory', label: 'com_mindstone_step_set_up_memory' },
  identity: { step: 'about', label: 'com_mindstone_step_set_up_identity' },
};

function errorBody(error: unknown): { error?: string; errors?: FieldError[] } {
  const data = (error as { response?: { data?: unknown } })?.response?.data;
  return data && typeof data === 'object'
    ? (data as { error?: string; errors?: FieldError[] })
    : { error: String(error) };
}

export default function MindStoneSettingsView() {
  const { user } = useAuthContext();
  const localize = useLocalize();
  const [status, setStatus] = useState<Status | null>(null);
  const [config, setConfig] = useState<Record<string, unknown> | null>(null);
  const [etag, setEtag] = useState<string | null>(null);
  const [permissions, setPermissions] = useState<Permissions | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [section, setSection] = useState('routing');
  const [draft, setDraft] = useState('');
  const [saveResult, setSaveResult] = useState<{
    ok: boolean;
    text: string;
    errors?: FieldError[];
  } | null>(null);
  const [restartNeeded, setRestartNeeded] = useState(false);
  // The disclosure with the system details, configuration, secrets and restart (#286): closed by
  // default, opened when a change needs a restart, so the restart control is in view.
  const [advancedOpen, setAdvancedOpen] = useState(false);
  useEffect(() => {
    if (restartNeeded) setAdvancedOpen(true);
  }, [restartNeeded]);
  const [secretName, setSecretName] = useState('');
  const [secretValue, setSecretValue] = useState('');
  const [secretResult, setSecretResult] = useState<string | null>(null);
  const [confirmText, setConfirmText] = useState('');

  const load = useCallback(async () => {
    try {
      const [s, c, p] = await Promise.all([
        request.get<Status>(`${BASE}/status`),
        request.get<{ config: Record<string, unknown>; etag?: string }>(`${BASE}/config`),
        request.get<{ permissions: Permissions }>(`${BASE}/permissions`),
      ]);
      setStatus(s);
      setConfig(c.config);
      setEtag(c.etag ?? null);
      setPermissions(p.permissions);
      setLoadError(null);
    } catch (error) {
      // The proxy refuses non-admins (403) before the gateway is ever asked.
      const forbidden = (error as { response?: { status?: number } })?.response?.status === 403;
      setLoadError(
        forbidden
          ? localize('com_mindstone_admin_only')
          : (errorBody(error).error ?? localize('com_mindstone_gateway_unreachable')),
      );
    }
  }, [localize]);

  useEffect(() => {
    void load();
  }, [load]);

  const advancedOn = permissions?.advancedSettings === true;
  const sections = useMemo(
    () => SECTIONS.filter((name) => advancedOn || !ADVANCED_SECTIONS.has(name)),
    [advancedOn],
  );
  // The last permissions read found advanced settings off (turned off here, say) while the agents
  // section was open: back to routing. An expiry shows only at the next read (a save or a reload).
  useEffect(() => {
    if (!sections.includes(section)) setSection('routing');
  }, [sections, section]);

  useEffect(() => {
    setDraft(JSON.stringify(config?.[section] ?? {}, null, 2));
  }, [config, section]);

  // Clear the last save's message when the admin switches section, not when
  // the page reloads the config after a save (that would hide "Saved").
  useEffect(() => {
    setSaveResult(null);
  }, [section]);

  const draftError = useMemo(() => {
    try {
      const parsed = JSON.parse(draft);
      return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
        ? null
        : localize('com_mindstone_section_not_object');
    } catch (error) {
      return localize('com_mindstone_invalid_json', { 0: (error as Error).message });
    }
  }, [draft, localize]);

  const save = async () => {
    if (draftError) return;
    try {
      // The gateway refuses the save (412) if the config changed since this page read it. Only what the admin
      // changed is sent (configPatch.ts), so the host's own settings shown in the section aren't sent back.
      const query = etag ? `?ifMatch=${encodeURIComponent(etag)}` : '';
      const result = (await request.patch(
        `${BASE}/config/${section}${query}`,
        changedOnly(config?.[section], JSON.parse(draft)),
      )) as {
        changed: string[];
        restartRequired: boolean;
      };
      if (result.restartRequired) setRestartNeeded(true);
      setSaveResult({
        ok: true,
        text: result.changed.length
          ? `${localize('com_mindstone_saved', { 0: result.changed.join(', ') })} ${localize(
              result.restartRequired
                ? 'com_mindstone_saved_restart'
                : 'com_mindstone_saved_next_message',
            )}`
          : localize('com_mindstone_no_changes'),
      });
      await load();
    } catch (error) {
      const body = errorBody(error);
      const stale = (error as { response?: { status?: number } })?.response?.status === 412;
      setSaveResult({
        ok: false,
        text: stale
          ? localize('com_mindstone_stale_save')
          : (body.error ?? localize('com_mindstone_not_saved')),
        errors: body.errors,
      });
    }
  };

  const storeSecret = async () => {
    try {
      const result = (await request.post(`${BASE}/secrets/${encodeURIComponent(secretName)}`, {
        value: secretValue,
      })) as {
        tokenFile: string;
      };
      setSecretValue('');
      setSecretResult(localize('com_mindstone_secret_stored', { 0: result.tokenFile }));
    } catch (error) {
      setSecretResult(errorBody(error).error ?? localize('com_mindstone_secret_not_stored'));
    }
  };

  const setAdvanced = async (enabled: boolean) => {
    try {
      await request.post(
        `${BASE}/permissions/advanced`,
        enabled ? { enabled, confirm: normalizeConfirmation(confirmText) } : { enabled },
      );
      setConfirmText('');
      await load();
    } catch (error) {
      setSaveResult({
        ok: false,
        text: errorBody(error).error ?? localize('com_mindstone_not_changed'),
      });
    }
  };

  const card = 'rounded-xl border border-border-medium bg-surface-primary p-4';
  const confirmOk = confirmationMatches(confirmText);
  const confirmHint = confirmText !== '' && !confirmOk;
  return (
    <div className="h-full overflow-y-auto">
      <div className="mx-auto flex max-w-4xl flex-col gap-4 p-6 text-text-primary">
        <h1 className="text-2xl font-semibold">{localize('com_mindstone_settings_title')}</h1>
        {loadError && (
          <div role="alert" className="rounded-lg border border-status-error p-3 text-status-error">
            {loadError}
          </div>
        )}

        {!status && !loadError && (
          <p role="status" className="text-text-secondary">
            {localize('com_mindstone_loading')}
          </p>
        )}

        {/* Overview (MindStone-Agent #286): where setup stands, the choices it made, and the pages. */}
        {status && (
          <h2 id="ms-overview" className="text-xl font-semibold">
            {localize('com_mindstone_overview')}
          </h2>
        )}
        {status && (
          <section className={card} aria-labelledby="ms-onboarding">
            <h2 id="ms-onboarding" className="mb-2 text-lg font-medium">
              {localize(
                status.onboarded ? 'com_mindstone_set_up' : 'com_mindstone_getting_started',
              )}
            </h2>
            <ul className="flex flex-col gap-1">
              {Object.entries(status.steps).map(([name, step]) => {
                const label = STEP_LABELS[name];
                const target = step.done ? undefined : STEP_LINKS[name];
                const link = target && linkableStep(target.step, status.steps) ? target : undefined;
                return (
                  <li key={name} data-testid={`ms-step-${name}`}>
                    <span
                      aria-hidden="true"
                      className={step.done ? 'text-status-success' : 'text-text-tertiary'}
                    >
                      {step.done ? '✓' : '○'}
                    </span>{' '}
                    <strong className="capitalize">{label ? localize(label) : name}</strong>:{' '}
                    {/* A connector is optional, so none is not a gap. */}
                    {name === 'connectors' && !step.done
                      ? localize('com_mindstone_step_optional')
                      : step.detail}
                    {link && (
                      <>
                        {' '}
                        <Link
                          to={`/mindstone/onboarding?step=${link.step}`}
                          className="text-sm text-link underline hover:text-link-hover"
                        >
                          {localize(link.label)}
                        </Link>
                      </>
                    )}
                  </li>
                );
              })}
            </ul>
            <Link
              to="/mindstone/onboarding"
              className={
                status.onboarded
                  ? 'mt-2 inline-block text-sm text-link underline hover:text-link-hover'
                  : 'mt-3 inline-block rounded bg-surface-submit px-4 py-2 text-white'
              }
            >
              {localize(status.onboarded ? 'com_mindstone_onb_rerun' : 'com_mindstone_onb_start')}
            </Link>{' '}
            <Link
              to="/mindstone/diagnostics"
              className="ml-3 mt-2 inline-block text-sm text-link underline hover:text-link-hover"
            >
              {localize('com_mindstone_diag_title')}
            </Link>{' '}
            <Link
              to="/mindstone/approvals"
              className="ml-3 mt-2 inline-block text-sm text-link underline hover:text-link-hover"
            >
              {localize('com_mindstone_appr_title')}
            </Link>{' '}
            <Link
              to="/mindstone/skills"
              className="ml-3 mt-2 inline-block text-sm text-link underline hover:text-link-hover"
            >
              {localize('com_mindstone_skill_manage')}
            </Link>{' '}
            <Link
              to="/mindstone/personas"
              className="ml-3 mt-2 inline-block text-sm text-link underline hover:text-link-hover"
            >
              {localize('com_mindstone_per_title')}
            </Link>{' '}
            <Link
              to="/mindstone/documents"
              className="ml-3 mt-2 inline-block text-sm text-link underline hover:text-link-hover"
            >
              {localize('com_mindstone_docs_title')}
            </Link>{' '}
            <Link
              to="/mindstone/providers"
              className="ml-3 mt-2 inline-block text-sm text-link underline hover:text-link-hover"
            >
              {localize('com_mindstone_prov_title')}
            </Link>
          </section>
        )}

        {status && <YourSetup config={config} steps={status.steps} />}

        {status && <AboutYou advanced={permissions?.advancedSettings === true} />}

        {status && config && (
          <AgentDescriptions
            config={config}
            etag={etag}
            agents={status.system?.agents}
            onSaved={load}
          />
        )}

        {/* Microsoft Teams (MindStone-Agent #405): the connector's settings, its switch and its status. */}
        {status && config && (
          <TeamsConnector
            config={config}
            etag={etag}
            status={
              (status.system?.connectors ?? []).find(
                (row) => row && typeof row === 'object' && row.connectorId === 'teams',
              ) as TeamsStatusRow | undefined
            }
            onSaved={async ({ restartRequired }) => {
              if (restartRequired) setRestartNeeded(true);
              await load();
            }}
          />
        )}

        {/* Web tools (MindStone-Agent #342): on for the owner by default; the switch turns them off. */}
        {status && (
          <WebTools
            config={config}
            etag={etag}
            advanced={permissions?.advancedSettings === true}
            onSaved={load}
          />
        )}

        {/* The plan tool (MindStone-Agent #342 item 3): on for the owner by default; the switch turns it off or on. */}
        {status && <PlanTool config={config} etag={etag} onSaved={load} />}
        {status && (
          <ShellTools
            advanced={permissions ? permissions.advancedSettings === true : undefined}
            onUnlocked={load}
          />
        )}
        {/* Users' agents (MindStone-Agent #555): on or off and each person's limit; changes need advanced settings. */}
        {status && (
          <UsersAgentsCard
            advanced={permissions ? permissions.advancedSettings === true : undefined}
            onUnlocked={load}
          />
        )}

        {/* Updates (MindStone-Agent #322): versions, the newest release and its notes. */}
        {status && <UpdatesCard className={card} />}

        {/* Advanced (MindStone-Agent #286): what an administrator tunes. The access card stays in view;
            the system details, raw configuration, secrets and restart are behind a disclosure, opened
            when a change needs a restart. */}
        <h2 id="ms-advanced-area" className="mt-4 text-xl font-semibold">
          {localize('com_mindstone_advanced_area')}
        </h2>
        <p className="-mt-2 text-sm text-text-secondary">
          {localize('com_mindstone_advanced_area_hint')}
        </p>

        {permissions && (
          <section className={card} aria-labelledby="ms-advanced">
            <h2 id="ms-advanced" className="mb-2 text-lg font-medium">
              {localize('com_mindstone_advanced_settings')}
            </h2>
            <p className="mb-2 text-sm text-text-secondary">
              {localize('com_mindstone_advanced_hint')}
            </p>
            {permissions.advancedSettings ? (
              <div className="flex items-center gap-3">
                <span data-testid="ms-advanced-state">
                  {localize('com_mindstone_advanced_on')}
                  {permissions.grantedBy
                    ? localize(
                        permissions.grantedBy === user?.id
                          ? 'com_mindstone_granted_by_you'
                          : 'com_mindstone_granted_by_other',
                      )
                    : ''}
                  {permissions.expiresAt
                    ? localize('com_mindstone_until', {
                        0: new Date(permissions.expiresAt).toLocaleTimeString(),
                      })
                    : ''}
                  {'.'}
                </span>
                <button
                  type="button"
                  className="rounded border border-accent-primary px-3 py-1 text-accent-primary hover:bg-surface-hover"
                  onClick={() => void setAdvanced(false)}
                >
                  {localize('com_mindstone_turn_off')}
                </button>
              </div>
            ) : (
              <div className="flex flex-wrap items-center gap-2">
                <span data-testid="ms-advanced-state">
                  {localize('com_mindstone_advanced_off')}
                </span>
                <label className="flex items-center gap-2 text-sm">
                  {localize('com_mindstone_type_to_turn_on', { 0: CONFIRMATION })}
                  <input
                    className="rounded border border-border-medium bg-surface-secondary p-1"
                    value={confirmText}
                    onChange={(e) => setConfirmText(e.target.value)}
                    aria-label={localize('com_mindstone_confirmation')}
                    aria-describedby={confirmHint ? 'ms-confirm-hint' : undefined}
                    autoCapitalize="none"
                    autoCorrect="off"
                    spellCheck={false}
                  />
                </label>
                <button
                  type="button"
                  className="rounded bg-red-600 px-3 py-1 text-white disabled:opacity-50"
                  disabled={!confirmOk}
                  onClick={() => void setAdvanced(true)}
                >
                  {localize('com_mindstone_turn_on')}
                </button>
                {confirmHint && (
                  <p id="ms-confirm-hint" className="w-full text-sm text-text-secondary">
                    {localize('com_mindstone_confirmation_hint', { 0: CONFIRMATION })}
                  </p>
                )}
              </div>
            )}
          </section>
        )}

        <details
          className={card}
          open={advancedOpen}
          onToggle={(e) => setAdvancedOpen(e.currentTarget.open)}
          data-testid="ms-advanced-details"
        >
          <summary className="cursor-pointer text-base font-medium">
            {localize('com_mindstone_advanced_details')}
          </summary>
          <div className="mt-4 flex flex-col gap-4">
            {status && (
              <section className={card} aria-labelledby="ms-system">
                <h2 id="ms-system" className="mb-2 text-lg font-medium">
                  {localize('com_mindstone_system_status')}
                </h2>
                <SystemStatus system={status.system} />
              </section>
            )}

            {config && (
              <section className={card} aria-labelledby="ms-config">
                <h2 id="ms-config" className="mb-2 text-lg font-medium">
                  {localize('com_mindstone_configuration')}
                </h2>
                <label className="mb-2 flex items-center gap-2">
                  {localize('com_mindstone_section')}
                  <select
                    className="rounded border border-border-medium bg-surface-secondary p-1"
                    value={section}
                    onChange={(e) => setSection(e.target.value)}
                    aria-label={localize('com_mindstone_config_section')}
                  >
                    {sections.map((name) => (
                      <option key={name} value={name}>
                        {name}
                      </option>
                    ))}
                  </select>
                </label>
                {permissions && !advancedOn && (
                  <p
                    className="mb-2 text-sm text-text-secondary"
                    data-testid="ms-config-agents-locked"
                  >
                    {localize('com_mindstone_config_agents_locked')}
                  </p>
                )}
                <p className="mb-2 text-sm text-text-secondary">
                  {localize('com_mindstone_secrets_hint', { 0: '{ "set": true }' })}
                </p>
                <textarea
                  className="h-72 w-full rounded border border-border-medium bg-surface-secondary p-2 font-mono text-sm"
                  value={draft}
                  onChange={(e) => setDraft(e.target.value)}
                  aria-label={localize('com_mindstone_section_json', { 0: section })}
                  spellCheck={false}
                />
                {draftError && <p className="text-sm text-status-error">{draftError}</p>}
                <button
                  type="button"
                  className="mt-2 rounded bg-surface-submit px-4 py-2 text-white disabled:opacity-50"
                  onClick={() => void save()}
                  disabled={Boolean(draftError)}
                >
                  {localize('com_mindstone_save_section', { 0: section })}
                </button>
                {saveResult && (
                  <div
                    role="status"
                    className={
                      saveResult.ok ? 'mt-2 text-status-success' : 'mt-2 text-status-error'
                    }
                  >
                    {saveResult.text}
                    {saveResult.errors && (
                      <ul className="list-disc pl-5">
                        {saveResult.errors.map((e, i) => (
                          <li key={i}>{e.path ? `${e.path}: ${e.error}` : e.error}</li>
                        ))}
                      </ul>
                    )}
                  </div>
                )}
              </section>
            )}

            <section className={card} aria-labelledby="ms-secrets">
              <h2 id="ms-secrets" className="mb-2 text-lg font-medium">
                {localize('com_mindstone_store_secret')}
              </h2>
              <Link
                to="/mindstone/secrets"
                className="mb-2 inline-block text-sm text-link underline hover:text-link-hover"
              >
                {localize('com_mindstone_sec_manage')}
              </Link>
              <p className="mb-2 text-sm text-text-secondary">
                {localize('com_mindstone_store_secret_hint')}
              </p>
              <div className="flex flex-wrap gap-2">
                <input
                  className="rounded border border-border-medium bg-surface-secondary p-2"
                  placeholder={localize('com_mindstone_secret_name_placeholder')}
                  value={secretName}
                  onChange={(e) => setSecretName(e.target.value)}
                  aria-label={localize('com_mindstone_secret_name')}
                />
                <input
                  className="flex-1 rounded border border-border-medium bg-surface-secondary p-2"
                  type="password"
                  placeholder={localize('com_mindstone_secret_value_placeholder')}
                  value={secretValue}
                  onChange={(e) => setSecretValue(e.target.value)}
                  aria-label={localize('com_mindstone_secret_value')}
                  autoComplete="off"
                />
                <button
                  type="button"
                  className="rounded bg-surface-submit px-4 py-2 text-white disabled:opacity-50"
                  disabled={!secretName || !secretValue}
                  onClick={() => void storeSecret()}
                >
                  {localize('com_mindstone_store')}
                </button>
              </div>
              {secretResult && (
                <p role="status" className="mt-2 text-sm">
                  {secretResult}
                </p>
              )}
            </section>

            <RestartGateway needed={restartNeeded} />
          </div>
        </details>
      </div>
    </div>
  );
}
