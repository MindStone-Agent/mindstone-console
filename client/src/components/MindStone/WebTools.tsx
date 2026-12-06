/**
 * The web tools on the Settings page (MindStone-Agent #342 item 2): `web_search` and `web_fetch`, which
 * the owner's turns have by default. The switch turns them off for every turn (free); turning them on
 * again needs advanced settings, asked inline. The card says what web_fetch may reach and which search
 * provider is set; with advanced settings on, the provider can be set here: a SearXNG address, or a
 * Brave key, which goes to the secrets endpoint first (the config refers to it by tokenFile).
 *
 * A card of its own, outside Your setup: guided setup has no web step, so J12's parity check keeps it
 * out of that list.
 */
import { useState } from 'react';
import { request } from 'librechat-data-provider';
import AdvancedRetry, { refusalReason, unlocksWithAdvanced } from './AdvancedRetry';
import { CONFIRMATION } from './confirmation';
import { visibleText } from './visibleText';
import { useLocalize } from '~/hooks';

const BASE = '/api/mindstone/admin';
const card = 'rounded-xl border border-border-medium bg-surface-primary p-4';
const input =
  'w-full rounded border border-border-medium bg-surface-primary px-2 py-1 text-sm text-text-primary';
const secondary =
  'rounded border border-accent-primary px-3 py-1 text-sm text-accent-primary hover:bg-surface-hover disabled:opacity-50';
/** The stored secret's name for a Brave key typed here, and how the config refers to it. */
export const BRAVE_SECRET = 'web-search-brave';
export const BRAVE_TOKEN_FILE = `secrets/${BRAVE_SECRET}`;
/** The settings the inline prompt can unlock. */
const SWITCH_PATHS = ['tools.web.enabled'];
/** The providers' own names, not translated. */
const PROVIDER_NAMES = { searxng: 'SearXNG', brave: 'Brave' } as const;

type Provider = '' | 'searxng' | 'brave';
export type WebSettings = {
  enabled?: boolean;
  fetchAllow?: string[];
  search?: { provider?: 'searxng' | 'brave'; url?: string; tokenFile?: string };
};

export function webSettingsOf(config: Record<string, unknown> | null): WebSettings {
  const tools = config?.tools as { web?: WebSettings } | undefined;
  return tools?.web && typeof tools.web === 'object' ? tools.web : {};
}

function statusOf(error: unknown): number | undefined {
  return (error as { response?: { status?: number } })?.response?.status;
}

/** The gateway's per-setting reasons for a refusal (`errors[]`), as "path: reason" lines. */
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

export default function WebTools({
  config,
  etag,
  advanced,
  onSaved,
}: {
  config: Record<string, unknown> | null;
  /** The etag Settings read the config with: a save made against it is refused (412) if the config changed since. */
  etag: string | null;
  advanced: boolean;
  onSaved: () => void | Promise<void>;
}) {
  const localize = useLocalize();
  const web = webSettingsOf(config);
  const on = web.enabled !== false;
  const [saving, setSaving] = useState(false);
  const [result, setResult] = useState<{ ok: boolean; text: string; details?: string[] } | null>(
    null,
  );
  const [askToTurnOn, setAskToTurnOn] = useState(false);
  const [provider, setProvider] = useState<Provider>(web.search?.provider ?? '');
  const [url, setUrl] = useState(web.search?.url ?? '');
  const [key, setKey] = useState('');

  /** PATCH config/tools against the config as Settings shows it (If-Match): a change made elsewhere since is a 412. */
  const patchTools = async (body: Record<string, unknown>) => {
    const query = etag ? `?ifMatch=${encodeURIComponent(etag)}` : '';
    await request.patch(`${BASE}/config/tools${query}`, body);
  };

  const failed = (error: unknown, askOnRefusal: boolean) => {
    const status = statusOf(error);
    const reason = refusalReason(error);
    const ask = askOnRefusal && unlocksWithAdvanced(error, SWITCH_PATHS);
    let text = localize(
      status === 403 && !ask ? 'com_mindstone_not_changed' : 'com_mindstone_not_saved',
    );
    const details = status === 412 ? [] : fieldErrorsOf(error);
    if (status === 412) text = localize('com_mindstone_stale_save');
    else if (reason) text = `${text} ${visibleText(reason)}`;
    setResult({ ok: false, text, ...(details.length ? { details } : {}) });
    if (ask) setAskToTurnOn(true);
  };

  const saveSwitch = async (enabled: boolean) => {
    setSaving(true);
    setResult(null);
    setAskToTurnOn(false);
    try {
      await patchTools({ web: { enabled } });
      setResult({
        ok: true,
        text: localize(enabled ? 'com_mindstone_web_turned_on' : 'com_mindstone_web_turned_off'),
      });
      await onSaved();
    } catch (error) {
      // Only turning them on needs advanced settings: ask inline, then save again.
      failed(error, enabled);
    } finally {
      setSaving(false);
    }
  };

  const saveProvider = async () => {
    setSaving(true);
    setResult(null);
    let keyStored = false;
    try {
      if (provider === 'brave') {
        const typed = key.trim();
        if (!typed && web.search?.tokenFile !== BRAVE_TOKEN_FILE) {
          setResult({ ok: false, text: localize('com_mindstone_web_key_needed') });
          return;
        }
        // The key goes to the secrets endpoint; the config only names it.
        if (typed)
          await request.post(`${BASE}/secrets/${encodeURIComponent(BRAVE_SECRET)}`, {
            value: typed,
          });
        keyStored = Boolean(typed);
        await patchTools({
          web: { search: { provider: 'brave', tokenFile: BRAVE_TOKEN_FILE, url: null } },
        });
      } else if (provider === 'searxng') {
        await patchTools({
          web: { search: { provider: 'searxng', url: url.trim(), tokenFile: null } },
        });
      } else {
        await patchTools({ web: { search: null } });
      }
      setKey('');
      setResult({ ok: true, text: localize('com_mindstone_web_provider_saved') });
      await onSaved();
    } catch (error) {
      failed(error, false);
      // Only after a refusal (4xx): a 502, a 504 or a dropped connection may still have saved.
      const refusedStatus = statusOf(error);
      if (keyStored && refusedStatus !== undefined && refusedStatus >= 400 && refusedStatus < 500) {
        // Only what this save did: the key went to the secrets endpoint, and the settings weren't
        // changed by it. Whether searches use that key depends on a config this card may not have.
        const note = localize('com_mindstone_web_key_stored_only');
        setResult((shown) => (shown ? { ...shown, text: `${shown.text} ${note}` } : shown));
      }
    } finally {
      setSaving(false);
    }
  };

  const reach = web.fetchAllow
    ? localize('com_mindstone_web_reach_listed', { 0: String(web.fetchAllow.length) })
    : localize('com_mindstone_web_reach_public');
  const searchLine = web.search?.provider
    ? localize('com_mindstone_web_search_with', {
        0: PROVIDER_NAMES[web.search.provider],
      })
    : localize('com_mindstone_web_search_none');

  return (
    <section className={card} aria-labelledby="ms-web-title" data-testid="ms-web">
      <h2 id="ms-web-title" className="mb-1 text-lg font-medium">
        {localize('com_mindstone_web_title')}
      </h2>
      <p className="mb-2 text-sm text-text-secondary">{localize('com_mindstone_web_hint')}</p>
      <label className="flex items-center gap-2 text-sm">
        <input
          type="checkbox"
          role="switch"
          checked={on}
          disabled={saving || config === null}
          onChange={(event) => void saveSwitch(event.target.checked)}
          data-testid="ms-web-switch"
        />
        {localize('com_mindstone_web_switch')}
      </label>
      {on && (
        <ul
          className="mt-2 list-inside list-disc text-sm text-text-secondary"
          data-testid="ms-web-state"
        >
          <li>{reach}</li>
          <li>{searchLine}</li>
        </ul>
      )}
      {/* Two live regions that stay mounted: a region that changes its role isn't announced reliably. */}
      <div className="mt-2 text-sm" data-testid="ms-web-result">
        <p role="status" className="text-status-success">
          {result?.ok ? result.text : ''}
        </p>
        <div role="alert" className="text-status-error">
          {result && !result.ok && (
            <>
              <p>{result.text}</p>
              {result.details && (
                <ul className="list-inside list-disc" data-testid="ms-web-errors">
                  {result.details.map((line, index) => (
                    <li key={index}>{line}</li>
                  ))}
                </ul>
              )}
            </>
          )}
        </div>
      </div>
      {askToTurnOn && (
        <AdvancedRetry
          testId="ms-web-advanced"
          text={localize('com_mindstone_web_needs_advanced', { 0: CONFIRMATION })}
          buttonLabel={localize('com_mindstone_turn_on_and_save')}
          disabled={saving}
          onGranted={() => saveSwitch(true)}
          onCancel={() => setAskToTurnOn(false)}
        />
      )}
      {on && advanced && (
        <form
          className="mt-3 flex flex-col gap-2 rounded-lg border border-border-medium p-3"
          data-testid="ms-web-provider"
          onSubmit={(event) => {
            event.preventDefault();
            void saveProvider();
          }}
        >
          <label className="flex flex-col gap-1 text-sm">
            {localize('com_mindstone_web_provider')}
            <select
              className={input}
              value={provider}
              onChange={(event) => setProvider(event.target.value as Provider)}
              data-testid="ms-web-provider-select"
            >
              <option value="">{localize('com_mindstone_web_provider_none')}</option>
              <option value="searxng">{PROVIDER_NAMES.searxng}</option>
              <option value="brave">{PROVIDER_NAMES.brave}</option>
            </select>
          </label>
          {provider === 'searxng' && (
            <label className="flex flex-col gap-1 text-sm">
              {localize('com_mindstone_web_searxng_url')}
              <input
                className={input}
                value={url}
                placeholder="http://searxng:8080"
                onChange={(event) => setUrl(event.target.value)}
                data-testid="ms-web-searxng-url"
              />
            </label>
          )}
          {provider === 'brave' && (
            <label className="flex flex-col gap-1 text-sm">
              {localize(
                web.search?.tokenFile === BRAVE_TOKEN_FILE
                  ? 'com_mindstone_web_brave_key_replace'
                  : 'com_mindstone_web_brave_key',
              )}
              <input
                className={input}
                type="password"
                autoComplete="off"
                value={key}
                onChange={(event) => setKey(event.target.value)}
                data-testid="ms-web-brave-key"
              />
            </label>
          )}
          <div>
            <button
              type="submit"
              className={secondary}
              disabled={saving}
              data-testid="ms-web-provider-save"
            >
              {localize('com_mindstone_web_provider_save')}
            </button>
          </div>
        </form>
      )}
      {on && !advanced && (
        <p className="mt-2 text-sm text-text-secondary">
          {localize('com_mindstone_web_provider_advanced')}
        </p>
      )}
    </section>
  );
}
