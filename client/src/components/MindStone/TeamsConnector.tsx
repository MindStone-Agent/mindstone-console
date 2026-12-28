/**
 * Microsoft Teams (MindStone-Agent #405 part 1): the Admin sets the connector up here, on Settings and in
 * guided setup's connector step, through the gateway admin API.
 *
 * - The app (client) ID and the directory (tenant) ID are saved as `channels.teams.appId` / `tenantId`
 *   (identifiers, not secrets), and shown again.
 * - The client secret is write-only: what is typed goes to `POST secrets/teams-app.secret` and nowhere
 *   else, the config refers to it as `tokenFile`, and the field is emptied as it is sent. Afterwards the
 *   page only says whether one is set (the masked config's `tokenFile` / `tokenEnv`).
 * - A certificate (MindStone-Agent #480) is set on the gateway host only (`certificateFile`,
 *   `certificateKeyFile`). While one is set, the card says so, asks for no client secret and has no secret
 *   field: the gateway uses a secret or a certificate, never both, and refuses a section with both.
 * - Owners and others allowed are Entra object IDs (GUIDs), lower-cased, one per line or comma-separated;
 *   everyone the connector answers is `allowedSenders` (the allowed IDs and always the owners), as on the
 *   other connectors.
 * - Service URLs are optional, under "Advanced": https on a Teams Bot Connector host (the gateway checks the
 *   same thing); empty removes the list, so the connector's default (Teams public cloud) applies.
 * - The switch turns the connector off (free) or on (advanced settings, asked inline).
 * - Test asks the gateway to run the connector's own check (a real client-credentials token request to the
 *   tenant's Entra endpoint) and shows exactly what it answered.
 * - The status panel reads the connector's row in `GET /admin/status`: state, inbound, denied and rejected
 *   counts, the latest refusal reason and the last error (masked again here).
 * - The Microsoft side is a short list of steps with links to Microsoft Learn and to the full guide.
 */
import { useEffect, useState } from 'react';
import { request } from 'librechat-data-provider';
import type { TranslationKeys } from '~/hooks';
import AdvancedRetry, { refusalReason } from './AdvancedRetry';
import { maskedStatusText } from './SystemStatus';
import { CONFIRMATION } from './confirmation';
import { visibleText } from './visibleText';
import { useLocalize } from '~/hooks';

const BASE = '/api/mindstone/admin';
/** The stored secret's name, and how the config refers to it. */
export const TEAMS_SECRET = 'teams-app.secret';
export const TEAMS_TOKEN_FILE = `secrets/${TEAMS_SECRET}`;
/** The full guide for the Microsoft side, in the gateway's repository. */
export const TEAMS_GUIDE_URL =
  'https://github.com/MindStone-Agent/MindStone-Agent/blob/main/docs/operations/TEAMS_SETUP.md';
/** The inline advanced-settings prompt's button, by what it does once they are on. */
const RETRY_LABELS = {
  save: 'com_mindstone_turn_on_and_save',
  on: 'com_mindstone_turn_on_and_save',
  test: 'com_mindstone_teams_turn_on_and_test',
  secret: 'com_mindstone_teams_turn_on_advanced',
} as const;

export const TEAMS_SERVICE_HOSTS = [
  'smba.trafficmanager.net',
  'smba.infra.gcc.teams.microsoft.com',
];
const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const card = 'rounded-xl border border-border-medium bg-surface-primary p-4';
const input = 'rounded border border-border-medium bg-surface-secondary p-2 text-sm';
const primary = 'rounded bg-surface-submit px-4 py-2 text-white disabled:opacity-50';
const secondary =
  'rounded border border-accent-primary px-3 py-1 text-sm text-accent-primary hover:bg-surface-hover disabled:opacity-50';
const link = 'text-link underline hover:text-link-hover';

/** `channels.teams` as GET /admin/config shows it (the secret masked). */
export type SavedTeams = {
  enabled?: boolean;
  appId?: unknown;
  tenantId?: unknown;
  appIdEnv?: unknown;
  appIdFile?: unknown;
  tenantIdEnv?: unknown;
  tenantIdFile?: unknown;
  tokenFile?: unknown;
  tokenEnv?: unknown;
  certificateFile?: unknown;
  certificateKeyFile?: unknown;
  ownerSenders?: unknown;
  allowedSenders?: unknown;
  allowedServiceUrls?: unknown;
  sendPolicy?: unknown;
};

/** The connector's row in GET /admin/status `system.connectors`. */
export type TeamsStatusRow = {
  connectorId?: string;
  enabled?: boolean;
  runtime?: {
    state?: string;
    lastError?: string;
    inboundCount?: number;
    deniedCount?: number;
    rejectedCount?: number;
    lastRejectReason?: string;
    updatedAt?: string;
  };
};

export function savedTeamsOf(config: Record<string, unknown> | null): SavedTeams | undefined {
  const channels = config?.channels as Record<string, unknown> | undefined;
  const teams = channels?.teams;
  return teams && typeof teams === 'object' && !Array.isArray(teams)
    ? (teams as SavedTeams)
    : undefined;
}

/** The card's names for the Teams settings a gateway note can be about. */
const WARNING_FIELDS: Record<string, string> = {
  allowedServiceUrls: 'Service URLs',
  allowedSenders: 'Others allowed',
  ownerSenders: 'Owners',
  appId: 'App ID',
  tenantId: 'Tenant ID',
  tokenFile: 'Client secret',
  tokenUrl: 'Token endpoint (set on the gateway host)',
  openIdMetadataUrl: 'Signing keys (set on the gateway host)',
};

/**
 * The notes the gateway saved the settings with (its `warnings`), in plain words: the card's name for the setting,
 * then what the gateway says about it. The gateway names the setting, never its value; anything that looks like a
 * secret is masked anyway.
 */
export function savedWarningsOf(response: { warnings?: unknown } | undefined): string[] {
  const warnings = Array.isArray(response?.warnings) ? response.warnings : [];
  return warnings
    .filter(
      (warning): warning is string => typeof warning === 'string' && warning.trim().length > 0,
    )
    .map((warning) => {
      const match = /channels\.teams\.([A-Za-z]+)\s*:?\s*(.*)$/s.exec(warning);
      if (!match) return visibleText(maskedStatusText(warning));
      const [, field, rest] = match;
      const qualifier = /^\s*(not valid \([^)]*\))\s*:/.exec(warning)?.[1];
      return visibleText(
        maskedStatusText(
          `${WARNING_FIELDS[field] ?? field}${qualifier ? ` ${qualifier}` : ''}: ${rest.trim()}`,
        ),
      );
    });
}

/** IDs typed one per line or comma-separated: trimmed, lower-cased, no blanks, no repeats. */
export function parseIds(text: string): string[] {
  return [
    ...new Set(
      text
        .split(/[\s,;]+/)
        .map((id) => id.trim().toLowerCase())
        .filter(Boolean),
    ),
  ];
}

/** The entries that aren't Entra object IDs (GUIDs). */
export function badIds(ids: string[]): string[] {
  return ids.filter((id) => !GUID.test(id));
}

/**
 * Whether a service URL is one the card saves: https on a Teams Bot Connector host (public, GCC; GCC High and DoD
 * aren't supported yet). A local test stub is set on the gateway host, never from here.
 */
export function isTeamsServiceUrl(value: string): boolean {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return false;
  }
  if (url.username || url.password || url.search || url.hash) return false;
  return url.protocol === 'https:' && url.port === '' && TEAMS_SERVICE_HOSTS.includes(url.hostname);
}

const idList = (value: unknown): string[] =>
  Array.isArray(value) ? value.filter((id): id is string => typeof id === 'string') : [];
const plain = (value: unknown): string => (typeof value === 'string' ? value : '');
const count = (value: unknown): number =>
  typeof value === 'number' && Number.isFinite(value) ? value : 0;

function statusOf(error: unknown): number | undefined {
  return (error as { response?: { status?: number } })?.response?.status;
}

/** The gateway's per-setting reasons for a refusal (`errors[]`), as lines. */
function fieldErrorsOf(error: unknown): string[] {
  const errors = (error as { response?: { data?: { errors?: unknown } } })?.response?.data?.errors;
  if (!Array.isArray(errors)) return [];
  return errors.flatMap((item) => {
    if (item === null || typeof item !== 'object') return [];
    const { path, error: reason } = item as { path?: unknown; error?: unknown };
    if (typeof reason !== 'string') return [];
    return [visibleText(typeof path === 'string' && path ? `${path}: ${reason}` : reason)];
  });
}

/** The Microsoft-side steps, each with Microsoft's own page. */
const STEPS: Array<{ text: TranslationKeys; href: string }> = [
  {
    text: 'com_mindstone_teams_step_app',
    href: 'https://learn.microsoft.com/en-us/entra/identity-platform/quickstart-register-app',
  },
  {
    text: 'com_mindstone_teams_step_secret',
    href: 'https://learn.microsoft.com/en-us/entra/identity-platform/how-to-add-credentials',
  },
  {
    text: 'com_mindstone_teams_step_bot',
    href: 'https://learn.microsoft.com/en-us/azure/bot-service/abs-quickstart?view=azure-bot-service-4.0',
  },
  {
    text: 'com_mindstone_teams_step_endpoint',
    href: 'https://learn.microsoft.com/en-us/azure/bot-service/bot-service-manage-settings?view=azure-bot-service-4.0',
  },
  {
    text: 'com_mindstone_teams_step_channel',
    href: 'https://learn.microsoft.com/en-us/azure/bot-service/channel-connect-teams?view=azure-bot-service-4.0',
  },
  { text: 'com_mindstone_teams_step_proxy', href: TEAMS_GUIDE_URL },
  {
    text: 'com_mindstone_teams_step_install',
    href: 'https://learn.microsoft.com/en-us/microsoftteams/platform/concepts/deploy-and-publish/apps-upload',
  },
  {
    text: 'com_mindstone_teams_step_ids',
    href: 'https://learn.microsoft.com/en-us/partner-center/account-settings/find-ids-and-domain-names',
  },
];

export default function TeamsConnector({
  config,
  etag,
  status,
  onSaved,
  framed = true,
}: {
  config: Record<string, unknown> | null;
  /** The etag the page read the config with; null reads a fresh one before each save. */
  etag: string | null;
  /** The connector's row in `GET /admin/status`, if it has one. */
  status?: TeamsStatusRow;
  /** After a save: reload, and whether the gateway must restart for it to apply. */
  onSaved: (result: {
    restartRequired: boolean;
    kind: 'settings' | 'switch';
  }) => void | Promise<void>;
  /** A card of its own (Settings), or inside another card (guided setup). */
  framed?: boolean;
}) {
  const localize = useLocalize();
  const saved = savedTeamsOf(config);
  const secretSet = Boolean(saved?.tokenFile || saved?.tokenEnv);
  const secretOnHost = !saved?.tokenFile && Boolean(saved?.tokenEnv);
  // MindStone-Agent #480: the app's credential is a certificate on the gateway host, in place of a secret.
  const certificateOnHost = Boolean(saved?.certificateFile || saved?.certificateKeyFile);
  const idsOnHost = Boolean(
    saved?.appIdEnv || saved?.appIdFile || saved?.tenantIdEnv || saved?.tenantIdFile,
  );
  const on = saved !== undefined && saved.enabled !== false;
  let testPassKey: TranslationKeys = 'com_mindstone_teams_test_ok';
  if (certificateOnHost) testPassKey = 'com_mindstone_teams_test_ok_certificate';
  let secretStateKey: TranslationKeys = 'com_mindstone_teams_secret_not_set';
  if (certificateOnHost) secretStateKey = 'com_mindstone_teams_certificate_on_host';
  else if (secretOnHost) secretStateKey = 'com_mindstone_teams_secret_env';
  else if (secretSet) secretStateKey = 'com_mindstone_teams_secret_set';

  const [appId, setAppId] = useState('');
  const [tenantId, setTenantId] = useState('');
  const [secret, setSecret] = useState('');
  const [owners, setOwners] = useState('');
  const [allowed, setAllowed] = useState('');
  const [serviceUrls, setServiceUrls] = useState('');
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{ ok: boolean; text: string; details?: string[] } | null>(
    null,
  );
  /**
   * What the inline advanced-settings prompt does once they are on: retry the save, turning Teams on, or the test;
   * or, after a refused secret write ('secret'), only ask for the secret again (the card doesn't keep it, so a retried
   * save would store nothing new and report "saved").
   */
  const [retry, setRetry] = useState<'save' | 'on' | 'test' | 'secret' | null>(null);
  const [test, setTest] = useState<{ ok: boolean; detail: string } | null>(null);
  const [restart, setRestart] = useState(false);
  /** A secret this card stored that the saved settings don't refer to yet (the save after it was refused). */
  const [secretStored, setSecretStored] = useState(false);

  // The form starts from what is saved, and again after each save.
  useEffect(() => {
    const ownerIds = idList(saved?.ownerSenders);
    setAppId(plain(saved?.appId));
    setTenantId(plain(saved?.tenantId));
    setOwners(ownerIds.join('\n'));
    setAllowed(
      idList(saved?.allowedSenders)
        .filter((id) => !ownerIds.includes(id))
        .join('\n'),
    );
    setServiceUrls(idList(saved?.allowedServiceUrls).join('\n'));
    // Only the saved section matters, not the whole config object's identity.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [JSON.stringify(saved ?? null)]);

  const ownerIds = parseIds(owners);
  const allowedIds = parseIds(allowed);
  const urls = serviceUrls
    .split(/[\s,]+/)
    .map((url) => url.trim())
    .filter(Boolean);
  const problems: string[] = [];
  if (!GUID.test(appId.trim())) problems.push(localize('com_mindstone_teams_bad_app_id'));
  if (!GUID.test(tenantId.trim())) problems.push(localize('com_mindstone_teams_bad_tenant_id'));
  if (!certificateOnHost && !secretSet && !secret && !secretStored)
    problems.push(localize('com_mindstone_teams_secret_needed'));
  if (ownerIds.length === 0) problems.push(localize('com_mindstone_teams_owner_needed'));
  const badOwners = badIds(ownerIds);
  const badAllowed = badIds(allowedIds);
  if (badOwners.length + badAllowed.length > 0) {
    problems.push(
      localize('com_mindstone_teams_bad_ids', {
        0: [...badOwners, ...badAllowed].map((id) => visibleText(id)).join(', '),
      }),
    );
  }
  const badUrls = urls.filter((url) => !isTeamsServiceUrl(url));
  if (badUrls.length > 0) {
    problems.push(
      localize('com_mindstone_teams_bad_urls', {
        0: badUrls.map((u) => visibleText(u)).join(', '),
      }),
    );
  }
  // An empty form that hasn't been touched isn't shown as a list of errors.
  const touched = Boolean(appId || tenantId || secret || owners || allowed || serviceUrls);

  const currentEtag = async () => {
    if (etag) return etag;
    const current = await request.get<{ etag?: string }>(`${BASE}/config`);
    return current.etag ?? null;
  };

  const patchChannels = async (body: Record<string, unknown>) => {
    const tag = await currentEtag();
    const query = tag ? `?ifMatch=${encodeURIComponent(tag)}` : '';
    return (await request.patch(`${BASE}/config/channels${query}`, body)) as {
      restartRequired?: boolean;
      warnings?: unknown;
    };
  };

  const failed = (error: unknown, action: 'save' | 'on' | 'test') => {
    const status = statusOf(error);
    const reason = refusalReason(error);
    // Every Teams change but turning it off needs advanced settings: a 403 asks for them inline.
    const ask = status === 403;
    let text = localize('com_mindstone_not_saved');
    if (status === 412) text = localize('com_mindstone_stale_save');
    else if (reason) text = `${text} ${visibleText(reason)}`;
    const details = status === 412 ? [] : fieldErrorsOf(error);
    setResult({ ok: false, text, ...(details.length ? { details } : {}) });
    setRetry(ask ? action : null);
  };

  const save = async () => {
    if (problems.length > 0) return;
    const typed = secret;
    // The secret leaves the page's state as it is sent, whether or not the save works.
    setSecret('');
    setBusy(true);
    setResult(null);
    setRetry(null);
    let secretRefused = false;
    // A new secret replaced the stored one, in place: whatever happens to the settings, the gateway uses it.
    let secretReplaced = false;
    try {
      if (typed) {
        try {
          await request.post(`${BASE}/secrets/${encodeURIComponent(TEAMS_SECRET)}`, {
            value: typed,
          });
        } catch (error) {
          secretRefused = true;
          throw error;
        }
        setSecretStored(true);
        // Live at once only when the saved settings already read this file (a host env var would still win).
        secretReplaced = saved?.tokenFile === TEAMS_TOKEN_FILE && !saved?.tokenEnv;
      }
      // With a certificate on the host there is no secret field, so nothing typed and nothing to refer to.
      const referSecret = !certificateOnHost && (Boolean(typed) || secretStored);
      const response = await patchChannels({
        teams: {
          // A first save turns it on, as the other connectors' setup does; afterwards the switch decides.
          enabled: saved ? saved.enabled !== false : true,
          appId: appId.trim().toLowerCase(),
          tenantId: tenantId.trim().toLowerCase(),
          // The ids set on the gateway host would conflict with the ones typed here, so they are cleared.
          appIdEnv: null,
          appIdFile: null,
          tenantIdEnv: null,
          tenantIdFile: null,
          // A host env var would win over the secret typed here, so its name is cleared.
          ...(referSecret ? { tokenFile: TEAMS_TOKEN_FILE, tokenEnv: null } : {}),
          ownerSenders: ownerIds,
          allowedSenders: [...new Set([...allowedIds, ...ownerIds])],
          allowedServiceUrls: urls.length > 0 ? urls : null,
        },
      });
      setSecretStored(false);
      const restartRequired = response?.restartRequired === true;
      setRestart(restartRequired);
      const notes = savedWarningsOf(response);
      setResult({
        ok: true,
        text: localize(
          restartRequired ? 'com_mindstone_teams_saved_restart' : 'com_mindstone_teams_saved',
        ),
        ...(notes.length ? { details: notes } : {}),
      });
      await onSaved({ restartRequired, kind: 'settings' });
    } catch (error) {
      failed(error, 'save');
      if (secretRefused) {
        // The secret wasn't stored, and the field is empty again: it has to be typed again. Turning advanced
        // settings on then only asks for it again: a retried save without it would store nothing new.
        if (statusOf(error) === 403) setRetry('secret');
        setResult((shown) =>
          shown
            ? { ...shown, text: `${shown.text} ${localize('com_mindstone_teams_secret_again')}` }
            : shown,
        );
      } else if (secretReplaced) {
        // The new secret replaced the old one before the settings were refused: say so.
        setResult((shown) =>
          shown
            ? { ...shown, text: `${shown.text} ${localize('com_mindstone_teams_secret_replaced')}` }
            : shown,
        );
      }
    } finally {
      setBusy(false);
    }
  };

  const setEnabled = async (enabled: boolean) => {
    setBusy(true);
    setResult(null);
    setRetry(null);
    try {
      const response = await patchChannels({ teams: { enabled } });
      const restartRequired = response?.restartRequired === true;
      setRestart(restartRequired);
      setResult({
        ok: true,
        text: localize(
          enabled ? 'com_mindstone_teams_turned_on' : 'com_mindstone_teams_turned_off',
        ),
      });
      await onSaved({ restartRequired, kind: 'switch' });
    } catch (error) {
      // Only turning it on needs advanced settings.
      failed(error, 'on');
      if (!enabled) setRetry(null);
    } finally {
      setBusy(false);
    }
  };

  const runTest = async () => {
    setBusy(true);
    setTest(null);
    setResult(null);
    setRetry(null);
    try {
      const response = (await request.post(`${BASE}/connectors/teams/test`, {})) as {
        test?: { ok?: unknown; detail?: unknown };
      };
      setTest({
        ok: response?.test?.ok === true,
        detail: maskedStatusText(response?.test?.detail),
      });
    } catch (error) {
      if (statusOf(error) === 404)
        setResult({ ok: false, text: localize('com_mindstone_teams_no_test') });
      else failed(error, 'test');
    } finally {
      setBusy(false);
    }
  };

  const runtime = status?.runtime;
  const inbound = count(runtime?.inboundCount);
  const denied = count(runtime?.deniedCount);
  const rejected = count(runtime?.rejectedCount);
  const running = runtime?.state === 'running';
  const STATES: Record<string, TranslationKeys> = {
    running: 'com_mindstone_sys_state_running',
    stopped: 'com_mindstone_sys_state_stopped',
    error: 'com_mindstone_sys_state_error',
    never_started: 'com_mindstone_sys_state_never_started',
  };
  const stateKey = runtime?.state ? STATES[runtime.state] : undefined;

  const body = (
    <>
      <h2 id="ms-teams-title" className="mb-1 text-lg font-medium">
        {localize('com_mindstone_teams_title')}
      </h2>
      <p className="mb-2 text-sm text-text-secondary">{localize('com_mindstone_teams_hint')}</p>
      {saved?.sendPolicy === 'approval_required' && (
        // MindStone-Agent #491: what holding replies for approval does to people who linked their Teams account.
        <p className="mb-2 text-sm text-text-secondary" data-testid="ms-teams-held-users">
          {localize('com_mindstone_teams_held_users')}
        </p>
      )}

      <details
        className="mb-3 rounded border border-border-medium p-2"
        data-testid="ms-teams-steps"
      >
        <summary className="cursor-pointer text-sm font-medium">
          {localize('com_mindstone_teams_steps_title')}
        </summary>
        <ol className="mt-2 list-inside list-decimal text-sm">
          {STEPS.map((step) => (
            <li key={step.text}>
              {localize(step.text)}{' '}
              <a className={link} href={step.href} target="_blank" rel="noreferrer">
                {localize('com_mindstone_teams_step_link')}
              </a>
            </li>
          ))}
        </ol>
        <p className="mt-2 text-sm">
          <a className={link} href={TEAMS_GUIDE_URL} target="_blank" rel="noreferrer">
            {localize('com_mindstone_teams_guide')}
          </a>
        </p>
      </details>

      {saved !== undefined && (
        <label className="mb-3 flex items-center gap-2 text-sm">
          <input
            type="checkbox"
            role="switch"
            checked={on}
            disabled={busy}
            onChange={(event) => void setEnabled(event.target.checked)}
            data-testid="ms-teams-switch"
          />
          {localize('com_mindstone_teams_switch')}
        </label>
      )}

      <form
        className="flex flex-col gap-2"
        data-testid="ms-teams-form"
        onSubmit={(event) => {
          event.preventDefault();
          void save();
        }}
      >
        <label className="flex flex-col gap-1 text-sm">
          {localize('com_mindstone_teams_app_id')}
          <input
            className={input}
            value={appId}
            onChange={(event) => setAppId(event.target.value)}
            placeholder="00000000-0000-0000-0000-000000000000"
            spellCheck={false}
            autoComplete="off"
            data-testid="ms-teams-app-id"
          />
        </label>
        <label className="flex flex-col gap-1 text-sm">
          {localize('com_mindstone_teams_tenant_id')}
          <input
            className={input}
            value={tenantId}
            onChange={(event) => setTenantId(event.target.value)}
            placeholder="00000000-0000-0000-0000-000000000000"
            spellCheck={false}
            autoComplete="off"
            data-testid="ms-teams-tenant-id"
          />
        </label>
        {idsOnHost && (
          <p className="text-sm text-text-secondary" data-testid="ms-teams-ids-on-host">
            {localize('com_mindstone_teams_ids_on_host')}
          </p>
        )}
        {certificateOnHost ? (
          <>
            <p className="text-sm text-text-secondary" data-testid="ms-teams-secret-state">
              {localize(secretStateKey)}
            </p>
            {(saved?.tokenFile !== undefined || saved?.tokenEnv !== undefined) && (
              // The gateway refuses a secret beside a certificate (Teams won't start); both are set on the host. Any
              // tokenFile or tokenEnv counts, an empty one too, as the gateway counts it.
              <p
                className="text-sm text-text-warning"
                data-testid="ms-teams-secret-and-certificate"
              >
                {localize('com_mindstone_teams_secret_and_certificate')}
              </p>
            )}
          </>
        ) : (
          <label className="flex flex-col gap-1 text-sm">
            {localize('com_mindstone_teams_secret')}
            <input
              className={input}
              type="password"
              autoComplete="off"
              data-lpignore="true"
              data-1p-ignore=""
              value={secret}
              onChange={(event) => setSecret(event.target.value)}
              data-testid="ms-teams-secret"
            />
            <span className="text-text-secondary" data-testid="ms-teams-secret-state">
              {localize(secretStateKey)}
            </span>
          </label>
        )}
        <label className="flex flex-col gap-1 text-sm">
          {localize('com_mindstone_teams_owners')}
          <textarea
            className={`${input} h-16 font-mono`}
            value={owners}
            onChange={(event) => setOwners(event.target.value)}
            spellCheck={false}
            aria-describedby="ms-teams-owners-hint"
            data-testid="ms-teams-owners"
          />
          <span id="ms-teams-owners-hint" className="text-text-secondary">
            {localize('com_mindstone_teams_owners_hint')}
          </span>
        </label>
        <label className="flex flex-col gap-1 text-sm">
          {localize('com_mindstone_teams_allowed')}
          <textarea
            className={`${input} h-20 font-mono`}
            value={allowed}
            onChange={(event) => setAllowed(event.target.value)}
            spellCheck={false}
            aria-describedby="ms-teams-allowed-hint"
            data-testid="ms-teams-allowed"
          />
          <span id="ms-teams-allowed-hint" className="text-text-secondary">
            {localize('com_mindstone_teams_allowed_hint')}
          </span>
        </label>
        <details
          className="rounded border border-border-medium p-2"
          data-testid="ms-teams-advanced"
        >
          <summary className="cursor-pointer text-sm">
            {localize('com_mindstone_teams_advanced')}
          </summary>
          <label className="mt-2 flex flex-col gap-1 text-sm">
            {localize('com_mindstone_teams_service_urls')}
            <textarea
              className={`${input} h-16 font-mono`}
              value={serviceUrls}
              onChange={(event) => setServiceUrls(event.target.value)}
              placeholder="https://smba.trafficmanager.net/"
              spellCheck={false}
              aria-describedby="ms-teams-urls-hint"
              data-testid="ms-teams-service-urls"
            />
            <span id="ms-teams-urls-hint" className="text-text-secondary">
              {localize('com_mindstone_teams_service_urls_hint')}
            </span>
          </label>
        </details>
        {touched && problems.length > 0 && (
          <ul
            className="list-inside list-disc text-sm text-status-error"
            data-testid="ms-teams-problems"
          >
            {problems.map((problem) => (
              <li key={problem}>{problem}</li>
            ))}
          </ul>
        )}
        <div className="flex flex-wrap gap-2">
          <button
            type="submit"
            className={primary}
            disabled={busy || problems.length > 0}
            data-testid="ms-teams-save"
          >
            {localize('com_mindstone_teams_save')}
          </button>
          {saved !== undefined && (
            <button
              type="button"
              className={secondary}
              disabled={busy}
              onClick={() => void runTest()}
              data-testid="ms-teams-test"
            >
              {localize(
                certificateOnHost
                  ? 'com_mindstone_teams_test_certificate'
                  : 'com_mindstone_teams_test',
              )}
            </button>
          )}
        </div>
      </form>

      {/* Two live regions that stay mounted: a region that changes its role isn't announced reliably. */}
      <div className="mt-2 text-sm" data-testid="ms-teams-result">
        <div role="status" className="text-status-success">
          {result?.ok ? result.text : ''}
          {result?.ok && result.details && (
            <div data-testid="ms-teams-warnings">
              <p>{localize('com_mindstone_teams_saved_notes')}</p>
              <ul className="list-inside list-disc">
                {result.details.map((line, index) => (
                  <li key={index}>{line}</li>
                ))}
              </ul>
            </div>
          )}
        </div>
        <div role="alert" className="text-status-error">
          {result && !result.ok && (
            <>
              <p>{result.text}</p>
              {result.details && (
                <ul className="list-inside list-disc" data-testid="ms-teams-errors">
                  {result.details.map((line, index) => (
                    <li key={index}>{line}</li>
                  ))}
                </ul>
              )}
            </>
          )}
        </div>
      </div>
      {restart && (
        <p className="mt-1 text-sm" data-testid="ms-teams-restart">
          {localize('com_mindstone_teams_restart')}
        </p>
      )}
      {retry && (
        <AdvancedRetry
          testId="ms-teams-retry"
          text={localize('com_mindstone_teams_needs_advanced', { 0: CONFIRMATION })}
          buttonLabel={localize(RETRY_LABELS[retry])}
          disabled={busy}
          onGranted={() => {
            if (retry === 'secret') {
              setRetry(null);
              setResult({ ok: false, text: localize('com_mindstone_teams_secret_again') });
              return;
            }
            if (retry === 'save') return save();
            if (retry === 'on') return setEnabled(true);
            return runTest();
          }}
          onCancel={() => setRetry(null)}
        />
      )}
      {test && (
        <p
          className={`mt-2 text-sm ${test.ok ? 'text-status-success' : 'text-status-error'}`}
          data-testid="ms-teams-test-result"
        >
          {localize(test.ok ? testPassKey : 'com_mindstone_teams_test_failed')}
          {test.detail ? ` ${test.detail}` : ''}
        </p>
      )}

      {saved !== undefined && (
        <section
          className="mt-3 rounded border border-border-medium p-3"
          aria-labelledby="ms-teams-status-title"
          data-testid="ms-teams-status"
        >
          <h3 id="ms-teams-status-title" className="mb-1 text-sm font-medium">
            {localize('com_mindstone_teams_status')}
          </h3>
          {!status ? (
            <p className="text-sm text-text-secondary">
              {localize('com_mindstone_teams_no_status')}
            </p>
          ) : (
            <dl className="text-sm">
              <div className="flex gap-2">
                <dt className="text-text-secondary">{localize('com_mindstone_teams_state')}:</dt>
                <dd data-testid="ms-teams-state">
                  {stateKey ? localize(stateKey) : visibleText(String(runtime?.state ?? ''))}
                </dd>
              </div>
              <div className="flex gap-2">
                <dt className="text-text-secondary">{localize('com_mindstone_teams_inbound')}:</dt>
                <dd data-testid="ms-teams-inbound">{inbound}</dd>
              </div>
              <div className="flex gap-2">
                <dt className="text-text-secondary">{localize('com_mindstone_teams_denied')}:</dt>
                <dd data-testid="ms-teams-denied">{denied}</dd>
              </div>
              <div className="flex gap-2">
                <dt className="text-text-secondary">{localize('com_mindstone_teams_rejected')}:</dt>
                <dd data-testid="ms-teams-rejected">
                  {rejected}
                  {rejected > 0 && runtime?.lastRejectReason
                    ? ` (${localize('com_mindstone_teams_last_reason', {
                        0: maskedStatusText(runtime.lastRejectReason),
                      })})`
                    : ''}
                </dd>
              </div>
              {runtime?.lastError && (
                <div className="flex gap-2">
                  <dt className="text-text-secondary">
                    {localize('com_mindstone_teams_last_error')}:
                  </dt>
                  <dd className="text-status-error" data-testid="ms-teams-last-error">
                    {maskedStatusText(runtime.lastError)}
                  </dd>
                </div>
              )}
            </dl>
          )}
          {running && inbound + rejected === 0 && (
            <p className="mt-1 text-sm text-text-secondary" data-testid="ms-teams-nothing-yet">
              {localize('com_mindstone_teams_nothing_yet')}
            </p>
          )}
        </section>
      )}
    </>
  );

  return framed ? (
    <section className={card} aria-labelledby="ms-teams-title" data-testid="ms-teams">
      {body}
    </section>
  ) : (
    <div aria-labelledby="ms-teams-title" data-testid="ms-teams">
      {body}
    </div>
  );
}
