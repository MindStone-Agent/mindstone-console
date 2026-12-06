/**
 * Updates (MindStone-Agent #322): this install's versions, the newest MindStone-Agent
 * release the gateway's last check saw, its notes, and Check now. Admin pages only.
 *
 * The release notes come from GitHub through the gateway and are shown as plain
 * text, never rendered as HTML or Markdown. Installing an update is still done on
 * the host (install-stack.sh with the release's refs) until the host updater lands.
 */
import { useCallback, useEffect, useState } from 'react';
import { Constants, request } from 'librechat-data-provider';
import { useLocalize } from '~/hooks';

const UPDATES_URL = '/api/mindstone/admin/updates';

export type UpdatesView = {
  current?: { version?: string | null };
  check?: { check?: boolean; intervalHours?: number; repo?: string };
  checkedAt?: string | null;
  latest?: {
    version: string;
    tag: string;
    url?: string;
    publishedAt?: string | null;
    prerelease?: boolean;
    notes?: string;
    consoleVersion?: string | null;
  } | null;
  updateAvailable?: boolean;
  error?: string | null;
};

function errorText(error: unknown): string | undefined {
  const data = (error as { response?: { data?: { error?: unknown } } })?.response?.data;
  return typeof data?.error === 'string' ? data.error : undefined;
}

function when(iso: string | null | undefined): string {
  if (!iso) return '';
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? iso : date.toLocaleString();
}

/** The install command for a release pair; the tags are semver (the gateway only keeps those). */
export function updateCommand(latest: NonNullable<UpdatesView['latest']>): string {
  const consoleRef = latest.consoleVersion ? ` --console-ref v${latest.consoleVersion}` : '';
  return `install-stack.sh --ref ${latest.tag}${consoleRef}`;
}

export default function UpdatesCard({ className }: { className: string }) {
  const localize = useLocalize();
  const [view, setView] = useState<UpdatesView | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  /** A gateway without release checks (before MindStone-Agent #322) answers 404: no card then. */
  const [unavailable, setUnavailable] = useState(false);
  const [busy, setBusy] = useState(false);
  const [checkError, setCheckError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      setView(await request.get<UpdatesView>(UPDATES_URL));
      setLoadError(null);
    } catch (error) {
      if ((error as { response?: { status?: number } })?.response?.status === 404) {
        setUnavailable(true);
        return;
      }
      setLoadError(errorText(error) ?? localize('com_mindstone_updates_load_failed'));
    }
  }, [localize]);

  useEffect(() => {
    void load();
  }, [load]);

  // The update banner links here (/mindstone#ms-updates): bring the card into view once it has content.
  useEffect(() => {
    if (view && typeof window !== 'undefined' && window.location.hash === '#ms-updates') {
      document.getElementById('ms-updates')?.scrollIntoView?.({ block: 'start' });
    }
  }, [view]);

  const checkNow = async () => {
    setBusy(true);
    setCheckError(null);
    try {
      setView((await request.post(`${UPDATES_URL}/check`, {})) as UpdatesView);
    } catch (error) {
      setCheckError(errorText(error) ?? localize('com_mindstone_updates_check_failed'));
    } finally {
      setBusy(false);
    }
  };

  if (unavailable) return null;

  const checksOff = view?.check?.check === false;
  const latest = view?.latest ?? null;

  return (
    <section className={className} aria-labelledby="ms-updates" data-testid="ms-updates">
      <h2 id="ms-updates" className="mb-2 text-lg font-medium">
        {localize('com_mindstone_updates')}
      </h2>
      {loadError && (
        <p role="alert" className="text-sm text-status-error">
          {loadError}
        </p>
      )}
      {view && (
        <div className="flex flex-col gap-2 text-sm">
          <p data-testid="ms-updates-current">
            {localize('com_mindstone_updates_current', {
              0: view.current?.version ?? localize('com_mindstone_updates_unknown'),
              1: Constants.VERSION,
            })}
          </p>
          {checksOff && (
            <p data-testid="ms-updates-off" className="text-text-secondary">
              {localize('com_mindstone_updates_off')}
            </p>
          )}
          {!checksOff && !view.checkedAt && (
            <p className="text-text-secondary">{localize('com_mindstone_updates_not_checked')}</p>
          )}
          {view.checkedAt && (
            <p className="text-text-secondary" data-testid="ms-updates-checked">
              {localize('com_mindstone_updates_checked', { 0: when(view.checkedAt) })}
            </p>
          )}
          {view.error && (
            <p role="status" className="text-status-error" data-testid="ms-updates-error">
              {localize('com_mindstone_updates_error', { 0: view.error })}
            </p>
          )}
          {latest && view.updateAvailable && (
            <div
              data-testid="ms-updates-available"
              className="rounded-lg border border-status-success-border bg-status-success-subtle p-3"
            >
              <p className="font-medium text-status-success">
                {localize('com_mindstone_updates_available', { 0: latest.version })}
              </p>
              {latest.consoleVersion && (
                <p className="text-text-secondary">
                  {localize('com_mindstone_updates_tested_with', { 0: latest.consoleVersion })}
                </p>
              )}
              <p className="mt-2 text-text-secondary">{localize('com_mindstone_updates_how')}</p>
              <code
                data-testid="ms-updates-command"
                className="mt-1 block break-all rounded bg-surface-secondary px-2 py-1 font-mono text-xs"
              >
                {updateCommand(latest)}
              </code>
            </div>
          )}
          {latest && !view.updateAvailable && (
            <p data-testid="ms-updates-current-latest">
              {localize('com_mindstone_updates_up_to_date', { 0: latest.version })}
            </p>
          )}
          {latest && (latest.notes || latest.url) && (
            <details data-testid="ms-updates-notes">
              <summary className="cursor-pointer text-text-secondary">
                {localize('com_mindstone_updates_notes', { 0: latest.version })}
              </summary>
              {latest.notes && (
                // Untrusted text from the release: shown as text, never as HTML or Markdown.
                <pre className="mt-2 max-h-80 overflow-auto whitespace-pre-wrap break-words rounded bg-surface-secondary p-2 font-sans text-xs">
                  {latest.notes}
                </pre>
              )}
              {latest.url && latest.url.startsWith('https://github.com/') && (
                <a
                  href={latest.url}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="mt-2 inline-block text-link underline hover:text-link-hover"
                >
                  {localize('com_mindstone_updates_release_link')}
                </a>
              )}
            </details>
          )}
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              className="rounded border border-accent-primary px-3 py-1 text-accent-primary hover:bg-surface-hover disabled:opacity-50"
              disabled={busy || checksOff}
              onClick={() => void checkNow()}
            >
              {busy
                ? localize('com_mindstone_updates_checking')
                : localize('com_mindstone_updates_check_now')}
            </button>
            {checkError && (
              <span role="alert" className="text-status-error">
                {checkError}
              </span>
            )}
          </div>
        </div>
      )}
    </section>
  );
}
