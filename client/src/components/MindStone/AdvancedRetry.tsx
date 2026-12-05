/**
 * The inline advanced-settings prompt shown where a save was refused (403),
 * the same one the Approvals page shows before approving again: type the
 * phrase, and the Console sends the same grant the settings page sends
 * (`POST permissions/advanced` with the phrase, through the admin proxy), then
 * runs the refused save again. A grant that fails says why and keeps the prompt.
 */
import { useState } from 'react';
import { request } from 'librechat-data-provider';
import { CONFIRMATION, confirmationMatches, normalizeConfirmation } from './confirmation';
import { useLocalize } from '~/hooks';

const BASE = '/api/mindstone/admin';
const primary = 'rounded bg-surface-submit px-4 py-2 text-white disabled:opacity-50';
const secondary =
  'rounded border border-accent-primary text-accent-primary hover:bg-surface-hover px-3 py-1 disabled:opacity-50';

function errorText(error: unknown): string | undefined {
  const data = (error as { response?: { data?: { error?: unknown } } })?.response?.data;
  return typeof data?.error === 'string' ? data.error : undefined;
}

export default function AdvancedRetry({
  testId,
  text,
  buttonLabel,
  disabled = false,
  onGranted,
  onCancel,
}: {
  testId: string;
  /** Why this needs advanced settings; it should quote the phrase. */
  text: string;
  /** "Turn on and save", or what the retried action is. */
  buttonLabel: string;
  /** While the page has a request running. */
  disabled?: boolean;
  /** Runs the refused action again, once advanced settings are on. */
  onGranted: () => void | Promise<void>;
  onCancel?: () => void;
}) {
  const localize = useLocalize();
  const [phrase, setPhrase] = useState('');
  const [granting, setGranting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const grant = async () => {
    setGranting(true);
    setError(null);
    try {
      await request.post(`${BASE}/permissions/advanced`, {
        enabled: true,
        confirm: normalizeConfirmation(phrase),
      });
    } catch (failure) {
      setGranting(false);
      setError(errorText(failure) ?? localize('com_mindstone_not_changed'));
      return;
    }
    setPhrase('');
    setGranting(false);
    await onGranted();
  };

  const busy = granting || disabled;
  return (
    <div
      className="flex flex-col gap-2 rounded border border-border-medium p-3"
      data-testid={testId}
    >
      <p className="text-sm">{text}</p>
      <div className="flex flex-wrap items-center gap-2">
        <input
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
          onClick={() => void grant()}
        >
          {buttonLabel}
        </button>
        {onCancel && (
          <button type="button" className={secondary} disabled={busy} onClick={onCancel}>
            {localize('com_mindstone_cancel')}
          </button>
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
