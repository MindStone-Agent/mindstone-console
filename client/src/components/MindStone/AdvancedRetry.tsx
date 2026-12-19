/**
 * The inline advanced-settings prompt shown where a save was refused (403),
 * the same one the Approvals page shows before approving again: type the
 * phrase, and the Console sends the same grant the settings page sends
 * (`POST permissions/advanced` with the phrase, through the admin proxy), then
 * runs `onGranted`: most pages run the refused save again; the Agents form only
 * notes that the Admin can save again. A grant that fails says why and keeps the prompt.
 *
 * A page that must know while the grant runs (the Agents form, whose Save waits for it) passes
 * `onGranting` and `timeoutMs`: the wait is given up after `timeoutMs`, which says so, or when the
 * prompt goes away mid-grant (the page closed, or the choice that needed it changed), which runs
 * nothing more. Either way `onGranting(false)` follows every `onGranting(true)`. Giving up stops the
 * wait, not the request: `request.post` takes no abort signal, so a grant the gateway finishes
 * afterwards still turns the settings on, and the next save finds them on.
 *
 * The prompt is shown only for a 403 that names a setting it can unlock
 * (`unlocksWithAdvanced`): the gateway's config refusal is
 * `{ error, errors: [{ path, error }] }`. Any other 403, such as the Console's
 * own `{ message: 'Forbidden' }`, is shown as it came (`refusalReason`).
 */
import { useEffect, useId, useRef, useState } from 'react';
import { request } from 'librechat-data-provider';
import { CONFIRMATION, confirmationMatches, normalizeConfirmation } from './confirmation';
import { visibleText } from './visibleText';
import { useLocalize } from '~/hooks';

const BASE = '/api/mindstone/admin';
const primary = 'rounded bg-surface-submit px-4 py-2 text-white disabled:opacity-50';
const secondary =
  'rounded border border-accent-primary text-accent-primary hover:bg-surface-hover px-3 py-1 disabled:opacity-50';

/** Rejects once `signal` aborts: the wait for a grant, given up. */
function abandoned(signal: AbortSignal): Promise<never> {
  return new Promise((_, reject) => {
    signal.addEventListener('abort', () => reject(new Error('abandoned')), { once: true });
  });
}

type RefusalBody = { error?: unknown; message?: unknown; errors?: unknown };

function refusalBody(error: unknown): RefusalBody | undefined {
  const data = (error as { response?: { data?: unknown } })?.response?.data;
  return data !== null && typeof data === 'object' ? (data as RefusalBody) : undefined;
}

function errorText(error: unknown): string | undefined {
  const data = refusalBody(error);
  return typeof data?.error === 'string' ? data.error : undefined;
}

/** The refusal's own words: the gateway's `error`, or the Console proxy's `message`. */
export function refusalReason(error: unknown): string | undefined {
  const data = refusalBody(error);
  if (typeof data?.error === 'string') return data.error;
  return typeof data?.message === 'string' ? data.message : undefined;
}

/** Whether a refusal is a 403 whose `errors` name one of `paths`, settings this prompt can unlock. */
export function unlocksWithAdvanced(error: unknown, paths: readonly string[]): boolean {
  if ((error as { response?: { status?: number } })?.response?.status !== 403) return false;
  const errors = refusalBody(error)?.errors;
  if (!Array.isArray(errors)) return false;
  return errors.some(
    (item) =>
      item !== null &&
      typeof item === 'object' &&
      paths.includes((item as { path?: unknown }).path as string),
  );
}

export default function AdvancedRetry({
  testId,
  text,
  buttonLabel,
  disabled = false,
  disabledReason,
  onGranted,
  onGranting,
  timeoutMs,
  onCancel,
  focusOnOpen = false,
}: {
  testId: string;
  /** Why this needs advanced settings; it should quote the phrase. */
  text: string;
  /** "Turn on and save", "Turn on", or what the button does. */
  buttonLabel: string;
  /** While the page has a request running. */
  disabled?: boolean;
  /** Shown beside the button while `disabled`, and linked to it: why it can't be pressed now. */
  disabledReason?: string;
  /** Runs once advanced settings are on: the refused action again, or what the page does next. */
  onGranted: () => void | Promise<void>;
  /** Told when the grant starts (true) and when it ends, fails, times out or is given up (false). */
  onGranting?: (granting: boolean) => void;
  /** How long the grant is waited for before it is given up and the prompt says so. */
  timeoutMs?: number;
  onCancel?: () => void;
  /** Focuses the phrase field when the prompt opens, for a prompt opened on purpose (#178). */
  focusOnOpen?: boolean;
}) {
  const localize = useLocalize();
  const [phrase, setPhrase] = useState('');
  const [granting, setGranting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const phraseField = useRef<HTMLInputElement>(null);
  const reasonId = useId();
  useEffect(() => {
    if (focusOnOpen) phraseField.current?.focus();
  }, [focusOnOpen]);
  /** The grant being waited for, when the page tracks it: given up if the prompt goes away. */
  const waiting = useRef<AbortController | null>(null);
  useEffect(() => () => waiting.current?.abort(), []);

  const grant = async () => {
    const tracked = onGranting !== undefined;
    const controller = new AbortController();
    if (tracked) waiting.current = controller;
    let timedOut = false;
    const timer =
      timeoutMs === undefined
        ? undefined
        : setTimeout(() => {
            timedOut = true;
            controller.abort();
          }, timeoutMs);
    setGranting(true);
    onGranting?.(true);
    setError(null);
    try {
      await Promise.race([
        request.post(`${BASE}/permissions/advanced`, {
          enabled: true,
          confirm: normalizeConfirmation(phrase),
        }),
        abandoned(controller.signal),
      ]);
    } catch (failure) {
      clearTimeout(timer);
      waiting.current = null;
      onGranting?.(false);
      // Given up because the prompt went away: nothing is left to show it on.
      if (controller.signal.aborted && !timedOut) return;
      setGranting(false);
      setError(
        timedOut
          ? localize('com_mindstone_advanced_timeout')
          : visibleText(errorText(failure) ?? localize('com_mindstone_not_changed')),
      );
      return;
    }
    clearTimeout(timer);
    waiting.current = null;
    setPhrase('');
    // Still busy while onGranted runs, so the button can't be pressed twice meanwhile.
    try {
      await onGranted();
    } finally {
      setGranting(false);
      onGranting?.(false);
    }
  };

  const busy = granting || disabled;
  /** Why Turn on and Cancel wait: the grant running, or the page's own reason. */
  const pageReason = disabled ? disabledReason : undefined;
  const reason = granting ? localize('com_mindstone_advanced_turning_on') : pageReason;
  const reasonShown = reason !== undefined;
  return (
    <div
      className="flex flex-col gap-2 rounded border border-border-medium p-3"
      data-testid={testId}
    >
      <p className="text-sm">{text}</p>
      <div className="flex flex-wrap items-center gap-2">
        <input
          ref={phraseField}
          className="rounded border border-border-medium bg-surface-secondary p-1"
          value={phrase}
          onChange={(event) => setPhrase(event.target.value)}
          aria-label={localize('com_mindstone_confirmation')}
          placeholder={CONFIRMATION}
          autoCapitalize="none"
          autoCorrect="off"
          spellCheck={false}
        />
        <button
          type="button"
          className={primary}
          disabled={busy || !confirmationMatches(phrase)}
          aria-describedby={reasonShown ? reasonId : undefined}
          onClick={() => void grant()}
        >
          {buttonLabel}
        </button>
        {onCancel && (
          <button
            type="button"
            className={secondary}
            disabled={busy}
            aria-describedby={reasonShown ? reasonId : undefined}
            onClick={onCancel}
          >
            {localize('com_mindstone_cancel')}
          </button>
        )}
        {reasonShown && (
          <p id={reasonId} className="text-sm text-text-secondary">
            {reason}
          </p>
        )}
      </div>
      {error && (
        <p role="alert" className="text-sm text-status-error">
          {error}
        </p>
      )}
    </div>
  );
}
