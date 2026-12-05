/**
 * The advanced-settings unlock, where the locked actions are (punch list #3).
 * Pages whose changes need advanced settings show this banner at the top:
 * "Changes are locked. [Unlock for 1 hour]". The button opens a dialog that
 * says what unlocking allows; on confirm the Console sends the same grant the
 * settings page sends (`POST permissions/advanced` with the phrase, through the
 * admin proxy), on the admin's behalf, and the page reads its permissions
 * again. While it is on, the banner says until when, with a way to lock now.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { request } from 'librechat-data-provider';
import { LockKeyhole, LockKeyholeOpen } from 'lucide-react';
import { Button, OGDialog, OGDialogTemplate } from '@librechat/client';
import { CONFIRMATION } from './confirmation';
import { useLocalize } from '~/hooks';
import { cn } from '~/utils';

type Grant = { advancedSettings: boolean; expiresAt?: string };

const BASE = '/api/mindstone/admin';
/** setTimeout's ceiling; a grant lasts an hour, so this only guards a bad clock. */
const MAX_TIMER_MS = 2_147_483_647;
/**
 * How long to wait before asking again when the gateway still says unlocked
 * after the grant's end by this browser's clock, which can run ahead of the
 * gateway's. The gateway decides; this only keeps the asking slow.
 */
export const RECHECK_MS = 30_000;

function errorText(error: unknown): string | undefined {
  const data = (error as { response?: { data?: { error?: unknown } } })?.response?.data;
  return typeof data?.error === 'string' ? data.error : undefined;
}

/** "14:05", in the admin's own locale and time zone. */
export function untilTime(expiresAt: string): string {
  return new Date(expiresAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

export default function UnlockBanner({
  onChange,
  disabled = false,
}: {
  /** The page's own permission read, run after every change. */
  onChange?: () => void | Promise<void>;
  /** While the page has a request running, its controls stay still, and so do these. */
  disabled?: boolean;
}) {
  const localize = useLocalize();
  const [grant, setGrant] = useState<Grant | null>(null);
  const [dialogOpen, setDialogOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  /** The page's reload, kept current without restarting the expiry timer each render. */
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;

  const [readFailed, setReadFailed] = useState(false);

  const read = useCallback(async (): Promise<Grant | null> => {
    try {
      const result = await request.get<{ permissions: Grant }>(`${BASE}/permissions`);
      setGrant(result.permissions);
      setReadFailed(false);
      return result.permissions;
    } catch {
      setGrant(null);
      setReadFailed(true);
      return null;
    }
  }, []);

  useEffect(() => {
    void read();
  }, [read]);

  /**
   * The grant ends by itself: read again when it does, and refresh the page
   * once the gateway says it's locked. If this browser's clock is ahead, the
   * end has passed here while the gateway still says unlocked, so the next
   * read waits RECHECK_MS instead of following straight on.
   */
  useEffect(() => {
    if (!grant?.advancedSettings || !grant.expiresAt) {
      return;
    }
    const left = new Date(grant.expiresAt).getTime() - Date.now();
    if (Number.isNaN(left)) {
      return;
    }
    const timer = setTimeout(
      async () => {
        const next = await read();
        if (next && !next.advancedSettings) {
          await onChangeRef.current?.();
        }
      },
      left > 0 ? Math.min(left + 1000, MAX_TIMER_MS) : RECHECK_MS,
    );
    return () => clearTimeout(timer);
  }, [grant, read]);

  const send = async (enabled: boolean) => {
    setBusy(true);
    setError(null);
    try {
      const result = (await request.post(
        `${BASE}/permissions/advanced`,
        enabled ? { enabled, confirm: CONFIRMATION } : { enabled },
      )) as { permissions?: Grant } | undefined;
      setDialogOpen(false);
      if (result?.permissions) {
        setGrant(result.permissions);
      } else {
        await read();
      }
      await onChangeRef.current?.();
    } catch (failure) {
      setDialogOpen(false);
      setError(errorText(failure) ?? localize('com_mindstone_not_changed'));
    } finally {
      setBusy(false);
    }
  };

  if (!grant) {
    return readFailed ? (
      <div
        role="region"
        aria-label={localize('com_mindstone_unlock_region')}
        data-testid="ms-unlock-banner"
        data-state="unknown"
        className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-xl border border-border-medium px-4 py-3 text-sm text-text-secondary"
      >
        <p className="min-w-0 flex-1">{localize('com_mindstone_unlock_unknown')}</p>
        <Button
          variant="outline"
          size="sm"
          onClick={() => void read()}
          data-testid="ms-unlock-retry"
        >
          {localize('com_mindstone_unlock_retry')}
        </Button>
      </div>
    ) : null;
  }

  const unlocked = grant.advancedSettings;
  let statusText = localize('com_mindstone_unlock_locked');
  if (unlocked) {
    statusText = grant.expiresAt
      ? localize('com_mindstone_unlock_until', { 0: untilTime(grant.expiresAt) })
      : localize('com_mindstone_unlock_on');
  }
  return (
    <div
      role="region"
      aria-label={localize('com_mindstone_unlock_region')}
      data-testid="ms-unlock-banner"
      data-state={unlocked ? 'unlocked' : 'locked'}
      className={cn(
        'flex flex-wrap items-center gap-x-3 gap-y-2 rounded-xl border px-4 py-3 text-sm',
        unlocked
          ? 'border-status-success-border bg-status-success-subtle text-status-success'
          : 'border-status-warning-border bg-status-warning-subtle text-status-warning',
      )}
    >
      {unlocked ? (
        <LockKeyholeOpen className="size-4 shrink-0" aria-hidden="true" />
      ) : (
        <LockKeyhole className="size-4 shrink-0" aria-hidden="true" />
      )}
      <p className="min-w-0 flex-1 font-medium">{statusText}</p>
      {unlocked ? (
        <Button
          variant="outline"
          size="sm"
          disabled={busy || disabled}
          onClick={() => void send(false)}
          data-testid="ms-unlock-lock-now"
        >
          {localize('com_mindstone_unlock_lock_now')}
        </Button>
      ) : (
        <Button
          variant="submit"
          size="sm"
          disabled={busy || disabled}
          onClick={() => setDialogOpen(true)}
          data-testid="ms-unlock-open"
        >
          {localize('com_mindstone_unlock_button')}
        </Button>
      )}
      {error && (
        <p role="alert" className="w-full text-status-error">
          {error}
        </p>
      )}
      <OGDialog open={dialogOpen} onOpenChange={setDialogOpen}>
        <OGDialogTemplate
          title={localize('com_mindstone_unlock_dialog_title')}
          className="max-w-lg"
          main={
            <div className="flex flex-col gap-2 text-sm text-text-secondary">
              <p>{localize('com_mindstone_unlock_dialog_body')}</p>
              <p>{localize('com_mindstone_unlock_dialog_expiry')}</p>
            </div>
          }
          selection={
            <Button
              variant="submit"
              disabled={busy}
              onClick={() => void send(true)}
              data-testid="ms-unlock-confirm"
            >
              {localize('com_mindstone_unlock_button')}
            </Button>
          }
        />
      </OGDialog>
    </div>
  );
}
