/**
 * Hosted model providers that take an API key (MindStone-Agent #98):
 * Anthropic, OpenAI, Google and the others, as a section of the Providers
 * page. A key is stored as a gateway secret and then linked to the provider
 * by name, so it never comes back to the browser. Removing a key takes it off
 * the provider and deletes the secret it was stored under. A subscription
 * sign-in (OAuth) is made on the gateway host and only shown here, with one
 * exception (MindStone-Agent #497): a Claude subscription sign-in is no longer
 * offered, so it is shown with a warning and an Admin can replace it with an
 * Anthropic API key. It keeps working until then.
 */
import { useCallback, useEffect, useState } from 'react';
import { request } from 'librechat-data-provider';
import { useLocalize } from '~/hooks';

type HostedProvider = { providerId: string; name: string; env: string; auth: string | null };
type AuthList = { providers?: HostedProvider[]; authError?: string };

const BASE = '/api/mindstone/admin';

type RequestError = { response?: { status?: number; data?: { error?: unknown } } };

function errorText(error: unknown): string | undefined {
  const data = (error as RequestError)?.response?.data;
  return typeof data?.error === 'string' ? data.error : undefined;
}

function errorStatus(error: unknown): number | undefined {
  return (error as RequestError)?.response?.status;
}

/** The secret a provider's key is stored under. */
export function secretName(providerId: string): string {
  return `provider-${providerId}.key`;
}

export default function HostedProviderKeys({
  advanced,
  onChanged,
}: {
  /** Whether advanced settings are on: setting and removing a key need them. */
  advanced: boolean;
  /** Called after a key is saved or removed, so the page can read its own lists again. */
  onChanged?: () => void | Promise<void>;
}) {
  const localize = useLocalize();
  const [list, setList] = useState<AuthList | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [editing, setEditing] = useState<string | null>(null);
  const [confirming, setConfirming] = useState<string | null>(null);
  const [keyValue, setKeyValue] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);

  const load = useCallback(async () => {
    try {
      setList(await request.get<AuthList>(`${BASE}/auth`));
      setLoadError(null);
    } catch (error) {
      setLoadError(errorText(error) ?? localize('com_mindstone_gateway_unreachable'));
    }
  }, [localize]);

  useEffect(() => {
    void load();
  }, [load]);

  const authError = typeof list?.authError === 'string' ? list.authError : undefined;
  // With the sign-in file unreadable, or the list not read, nothing here is known to be true.
  const locked = !advanced || busy || authError !== undefined || loadError !== null;

  const reload = async () => {
    await load();
    await onChanged?.();
  };

  const saveKey = async (provider: HostedProvider) => {
    // The key leaves the page's state as it is sent, whatever the answer.
    const value = keyValue;
    setKeyValue('');
    if (!value.trim()) return;
    const secret = secretName(provider.providerId);
    const id = encodeURIComponent(provider.providerId);
    setBusy(true);
    try {
      // The key goes to the secrets endpoint; the provider is then given its name.
      try {
        await request.post(`${BASE}/secrets/${encodeURIComponent(secret)}`, { value });
      } catch (error) {
        setMessage({ ok: false, text: errorText(error) ?? localize('com_mindstone_not_saved') });
        // The answer may be late or about a change made elsewhere: show what the gateway has now.
        await reload();
        return;
      }
      let replacedSignIn = false;
      try {
        const answer = await request.post(`${BASE}/auth/${id}`, { secret });
        replacedSignIn =
          (answer as { replacedSignIn?: unknown } | undefined)?.replacedSignIn === true;
      } catch (error) {
        const reason = errorText(error) ?? localize('com_mindstone_not_saved');
        // The key was stored but is not the provider's: take it off the gateway again.
        let cleaned = true;
        // Why the gateway refused to delete it, in its own words, shown after the secret it left.
        let leftBecause: string | undefined;
        try {
          await request.delete(`${BASE}/secrets/${encodeURIComponent(secret)}`);
        } catch (cleanupError) {
          cleaned = errorStatus(cleanupError) === 404;
          leftBecause = errorText(cleanupError);
        }
        const sentence = /[.!?]$/.test(reason.trim()) ? reason.trim() : `${reason.trim()}.`;
        const left = `${sentence} ${localize('com_mindstone_hp_secret_left', { 0: secret })}`;
        // Left out when it repeats the link's refusal.
        const leftWhy = leftBecause && leftBecause !== reason ? ` ${leftBecause}` : '';
        setMessage({ ok: false, text: cleaned ? reason : `${left}${leftWhy}` });
        // A link that timed out here may still have landed on the gateway.
        await reload();
        return;
      }
      setEditing(null);
      setMessage({
        ok: true,
        text: localize(
          replacedSignIn ? 'com_mindstone_hp_replaced_sign_in' : 'com_mindstone_hp_saved',
          {
            0: provider.name,
          },
        ),
      });
      await reload();
    } finally {
      setBusy(false);
    }
  };

  const removeKey = async (provider: HostedProvider) => {
    const secret = secretName(provider.providerId);
    setBusy(true);
    try {
      try {
        await request.delete(`${BASE}/auth/${encodeURIComponent(provider.providerId)}`);
      } catch (error) {
        // No key on the provider (404) is the state asked for: an earlier attempt may have landed
        // after its answer was given up on. Its stored secret still goes, below.
        if (errorStatus(error) !== 404) {
          setMessage({
            ok: false,
            text: errorText(error) ?? localize('com_mindstone_not_changed'),
          });
          await reload();
          return;
        }
      }
      setConfirming(null);
      // The key is off the provider; its stored secret goes too. None under this name is fine:
      // the key may have been stored under another name, or deleted already.
      let secretGone = true;
      let secretFound = true;
      // Why the gateway refused to delete it, in its own words, shown after the note that it is still there.
      let secretLeftBecause: string | undefined;
      try {
        await request.delete(`${BASE}/secrets/${encodeURIComponent(secret)}`);
      } catch (error) {
        secretFound = errorStatus(error) !== 404;
        secretGone = !secretFound;
        secretLeftBecause = errorText(error);
      }
      const secretLeft = localize('com_mindstone_hp_removed_secret_left', {
        0: provider.name,
        1: secret,
      });
      setMessage(
        secretGone
          ? {
              ok: true,
              text: localize(
                secretFound ? 'com_mindstone_hp_removed' : 'com_mindstone_hp_removed_link',
                { 0: provider.name },
              ),
            }
          : {
              ok: false,
              text: secretLeftBecause ? `${secretLeft} ${secretLeftBecause}` : secretLeft,
            },
      );
      await reload();
    } finally {
      setBusy(false);
    }
  };

  const statusText = (provider: HostedProvider): string => {
    if (authError !== undefined) return localize('com_mindstone_hp_unknown');
    if (provider.auth === null || provider.auth === undefined) {
      return localize('com_mindstone_hp_not_set');
    }
    if (provider.auth === 'stored key') return localize('com_mindstone_hp_stored');
    if (provider.auth === 'signed in (OAuth)') return localize('com_mindstone_hp_oauth');
    if (provider.auth.startsWith('env:')) {
      return localize('com_mindstone_hp_env', { 0: provider.auth.slice(4).trim() });
    }
    return provider.auth;
  };

  const card = 'rounded-xl border border-border-medium bg-surface-primary p-4';
  const primary = 'rounded bg-surface-submit px-3 py-1 text-white disabled:opacity-50';
  const danger = 'rounded bg-red-600 px-3 py-1 text-white disabled:opacity-50';
  const secondary =
    'rounded border border-accent-primary text-accent-primary hover:bg-surface-hover px-3 py-1 disabled:opacity-50';
  const input = 'rounded border border-border-medium bg-surface-secondary p-1 text-sm';

  return (
    <section className={card} aria-labelledby="ms-hp-list" data-testid="ms-hp-section">
      <h2 id="ms-hp-list" className="mb-2 text-lg font-medium">
        {localize('com_mindstone_hp_title')}
      </h2>
      <p className="mb-2 text-sm text-text-secondary">{localize('com_mindstone_hp_intro')}</p>
      {!advanced && (
        <p className="mb-2 text-sm text-text-secondary">
          {localize('com_mindstone_hp_need_advanced')}
        </p>
      )}
      {loadError !== null && (
        <p role="alert" className="mb-2 text-sm text-status-error" data-testid="ms-hp-load-error">
          {localize('com_mindstone_hp_load_error', { 0: loadError })}
        </p>
      )}
      {authError !== undefined && (
        <p
          role="alert"
          className="mb-2 rounded border border-status-error p-2 text-sm text-status-error"
          data-testid="ms-hp-auth-error"
        >
          {localize('com_mindstone_hp_auth_error', { 0: authError })}
        </p>
      )}
      {message && (
        <p
          role="status"
          className={`mb-2 text-sm ${message.ok ? 'text-status-success' : 'text-status-error'}`}
          data-testid="ms-hp-message"
        >
          {message.text}
        </p>
      )}
      {list?.providers?.length === 0 && (
        <p className="text-sm text-text-secondary">{localize('com_mindstone_hp_none')}</p>
      )}
      <ul className="flex flex-col divide-y divide-border-light">
        {list?.providers?.map((provider) => {
          const oauth = authError === undefined && provider.auth === 'signed in (OAuth)';
          // A Claude subscription sign-in (#497): warned about, and replaceable with an API key.
          const claudeSignIn = oauth && provider.providerId === 'anthropic';
          const stored = authError === undefined && provider.auth === 'stored key';
          return (
            <li
              key={provider.providerId}
              className="flex flex-col gap-2 py-2"
              data-testid={`ms-hp-${provider.providerId}`}
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="min-w-0">
                  <span className="font-medium">{provider.name}</span>{' '}
                  <span className="font-mono text-xs text-text-secondary">
                    {provider.providerId}
                  </span>
                  <div
                    className="break-words text-xs text-text-secondary [overflow-wrap:anywhere]"
                    data-testid={`ms-hp-status-${provider.providerId}`}
                  >
                    {statusText(provider)}
                  </div>
                </div>
                {claudeSignIn && editing !== provider.providerId && (
                  <button
                    type="button"
                    className={secondary}
                    disabled={locked}
                    onClick={() => {
                      setConfirming(null);
                      setEditing(provider.providerId);
                      setKeyValue('');
                    }}
                  >
                    {localize('com_mindstone_hp_replace_sign_in')}
                  </button>
                )}
                {oauth && !claudeSignIn && (
                  <span className="text-xs text-text-secondary">
                    {localize('com_mindstone_hp_oauth_host')}
                  </span>
                )}
                {!oauth &&
                  editing !== provider.providerId &&
                  confirming !== provider.providerId && (
                    <div className="flex gap-2">
                      <button
                        type="button"
                        className={secondary}
                        disabled={locked}
                        onClick={() => {
                          setConfirming(null);
                          setEditing(provider.providerId);
                          setKeyValue('');
                        }}
                      >
                        {localize(stored ? 'com_mindstone_hp_replace' : 'com_mindstone_hp_set')}
                      </button>
                      {stored && (
                        <button
                          type="button"
                          className={secondary}
                          disabled={locked}
                          onClick={() => {
                            setEditing(null);
                            setKeyValue('');
                            setConfirming(provider.providerId);
                          }}
                        >
                          {localize('com_mindstone_hp_remove')}
                        </button>
                      )}
                    </div>
                  )}
              </div>
              {claudeSignIn && (
                <p
                  role="status"
                  className="rounded border border-status-warning p-2 text-sm text-text-primary"
                  data-testid={`ms-hp-signin-warning-${provider.providerId}`}
                >
                  {localize('com_mindstone_hp_claude_sign_in_warning')}
                </p>
              )}
              {editing === provider.providerId && (
                <form
                  className="flex flex-wrap items-center gap-2"
                  onSubmit={(event) => {
                    event.preventDefault();
                    if (!locked && keyValue.trim()) void saveKey(provider);
                  }}
                >
                  <input
                    type="password"
                    autoComplete="off"
                    // eslint-disable-next-line jsx-a11y/no-autofocus -- the field just opened where the clicked button was
                    autoFocus
                    className={input}
                    aria-label={localize('com_mindstone_hp_key_label', { 0: provider.name })}
                    value={keyValue}
                    onChange={(event) => setKeyValue(event.target.value)}
                  />
                  <button type="submit" className={primary} disabled={locked || !keyValue.trim()}>
                    {localize('com_mindstone_hp_save')}
                  </button>
                  <button
                    type="button"
                    className={secondary}
                    disabled={busy}
                    onClick={() => {
                      setEditing(null);
                      setKeyValue('');
                    }}
                  >
                    {localize('com_mindstone_sec_cancel')}
                  </button>
                </form>
              )}
              {confirming === provider.providerId && (
                <div className="flex flex-col gap-2 rounded bg-surface-secondary p-2">
                  <p className="text-sm">
                    {localize('com_mindstone_hp_confirm', { 0: provider.name })}
                  </p>
                  <div className="flex gap-2">
                    <button
                      type="button"
                      className={danger}
                      disabled={locked}
                      onClick={() => void removeKey(provider)}
                    >
                      {localize('com_mindstone_hp_confirm_remove')}
                    </button>
                    <button
                      type="button"
                      className={secondary}
                      disabled={busy}
                      onClick={() => setConfirming(null)}
                    >
                      {localize('com_mindstone_sec_cancel')}
                    </button>
                  </div>
                </div>
              )}
            </li>
          );
        })}
      </ul>
    </section>
  );
}
