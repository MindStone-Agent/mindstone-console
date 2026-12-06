/**
 * Update banner (MindStone-Agent #322): on the chat view, an admin whose gateway's
 * last release check saw a newer MindStone-Agent release gets a notice and a way to
 * its notes (the Updates card in MindStone settings). Non-admins never see it, and
 * it stays hidden if the call fails for any reason, so it can never get in the way
 * of chat. Dismissing it lasts for this tab, for that version.
 *
 * It never shows on top of the setup banner: while setup isn't done that banner is
 * the one that matters, so this one waits until the gateway reports setup done
 * (the same flag the setup banner keeps, or one status call when an update is there).
 */
import { useEffect, useState } from 'react';
import { X } from 'lucide-react';
import { useNavigate } from 'react-router-dom';
import { request, SystemRoles } from 'librechat-data-provider';
import type { UpdatesView } from './UpdatesCard';
import { useAuthContext, useLocalize } from '~/hooks';
import { SETUP_DONE_KEY } from './SetupBanner';

export const UPDATE_BANNER_DISMISSED_KEY = 'mindstone:update-banner-dismissed';
const UPDATES_URL = '/api/mindstone/admin/updates';
const STATUS_URL = '/api/mindstone/admin/status';

function read(key: string): string | null {
  try {
    return sessionStorage.getItem(key);
  } catch {
    return null;
  }
}

function write(key: string, value: string): void {
  try {
    sessionStorage.setItem(key, value);
  } catch {
    // Storage refused: the dismissal lasts until the page reloads.
  }
}

export default function MindStoneUpdateBanner() {
  const { user } = useAuthContext();
  const localize = useLocalize();
  const navigate = useNavigate();
  const isAdmin = user?.role === SystemRoles.ADMIN;
  const [update, setUpdate] = useState<{ latest: string; current: string } | null>(null);
  const [dismissedFor, setDismissedFor] = useState<string | null>(() =>
    read(UPDATE_BANNER_DISMISSED_KEY),
  );

  useEffect(() => {
    if (!isAdmin) return;
    let active = true;
    (async () => {
      const view = await request.get<UpdatesView>(UPDATES_URL);
      const latest = view?.latest?.version;
      if (view?.updateAvailable !== true || typeof latest !== 'string') return;
      if (read(SETUP_DONE_KEY) !== '1') {
        const status = await request.get<{ onboarded?: unknown }>(STATUS_URL);
        if (status?.onboarded !== true) return;
        // Remember it for the tab, as the setup banner does, so neither asks again.
        write(SETUP_DONE_KEY, '1');
      }
      if (active) setUpdate({ latest, current: view.current?.version ?? '' });
    })().catch(() => {
      if (active) setUpdate(null);
    });
    return () => {
      active = false;
    };
  }, [isAdmin]);

  if (!isAdmin || !update || dismissedFor === update.latest) return null;

  const dismiss = () => {
    write(UPDATE_BANNER_DISMISSED_KEY, update.latest);
    setDismissedFor(update.latest);
  };

  return (
    <div className="relative z-10 mx-auto mt-[52px] w-full max-w-3xl px-4 xl:max-w-4xl">
      <section
        aria-label={localize('com_mindstone_update_banner', { 0: update.latest })}
        data-testid="mindstone-update-banner"
        className="flex flex-wrap items-center gap-3 rounded-xl border border-status-success-border bg-status-success-subtle px-4 py-3 text-sm text-text-primary"
      >
        <p className="min-w-0 flex-1">
          {localize('com_mindstone_update_banner', { 0: update.latest })}
          {update.current && (
            <span className="text-text-secondary">
              {' '}
              {localize('com_mindstone_update_banner_current', { 0: update.current })}
            </span>
          )}
        </p>
        <button
          type="button"
          className="rounded bg-surface-submit px-3 py-1.5 text-white"
          onClick={() => navigate('/mindstone#ms-updates')}
        >
          {localize('com_mindstone_update_banner_action')}
        </button>
        <button
          type="button"
          className="rounded p-1 text-text-secondary hover:bg-surface-hover"
          aria-label={localize('com_mindstone_update_banner_dismiss')}
          onClick={dismiss}
        >
          <X className="h-4 w-4" aria-hidden="true" />
        </button>
      </section>
    </div>
  );
}
