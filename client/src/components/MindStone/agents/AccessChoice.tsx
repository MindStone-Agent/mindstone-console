/**
 * Who can use an Admin's configured agent (MindStone-Agent #534): Admins only (the default),
 * Everyone (plain chat, no memory or tools), which needs advanced settings, or Chosen Users, which
 * isn't available yet and says so. The default agent is open to everyone always, shown read-only.
 * When the gateway refuses Everyone for want of advanced settings, the unlock is offered right here,
 * while Everyone is still chosen. It only turns advanced settings on; the form saves when the Admin
 * presses Save again. The grant and a save never run together: Turn on waits while a save runs (and
 * says so), and the form's Save waits while the grant runs, which is given up after
 * GRANT_TIMEOUT_MS. A User's agent has no such choice.
 */
import { useId } from 'react';
import type { AgentsScope } from './types';
import { CONFIRMATION } from '../confirmation';
import AdvancedRetry from '../AdvancedRetry';
import { useLocalize } from '~/hooks';

export type AccessValue = 'admins' | 'everyone' | 'always';

/** How long Turn on waits for the grant before giving up, so the form's Save never waits forever. */
export const GRANT_TIMEOUT_MS = 30_000;

export default function AccessChoice({
  scope,
  value,
  onChange,
  needsAdvanced,
  error,
  disabled = false,
  waitReasonId,
}: {
  scope: AgentsScope;
  value: AccessValue;
  onChange: (access: 'admins' | 'everyone') => void;
  /** Set after a save was refused for want of advanced settings: the unlock, which only turns them on. */
  needsAdvanced?: {
    onGranted: () => void | Promise<void>;
    onCancel: () => void;
    /** Told while the grant runs, so the form can hold Save until it ends. */
    onGranting: (granting: boolean) => void;
  };
  error?: string;
  disabled?: boolean;
  /** The id of the form's sentence that says why the controls wait (a save in flight). */
  waitReasonId?: string;
}) {
  const localize = useLocalize();
  const id = useId();
  if (scope !== 'admin') return null;

  if (value === 'always') {
    return (
      <div className="flex flex-col gap-1" data-testid="ms-agent-form-access">
        <p className="text-sm font-medium">{localize('com_mindstone_agents_field_access')}</p>
        <p className="text-sm" data-testid="ms-agent-access-fixed">
          {localize('com_mindstone_agents_access_always')}
        </p>
        <p className="text-xs text-text-secondary" data-testid="ms-agent-access-fixed-why">
          {localize('com_mindstone_agents_access_default_fixed')}
        </p>
      </div>
    );
  }

  const name = `${id}-access`;
  const chosenWhyId = `${id}-chosen-why`;
  const everyoneWhyId = `${id}-everyone-why`;
  const errorId = `${id}-error`;
  const waitId = disabled && waitReasonId ? waitReasonId : '';
  return (
    <fieldset className="flex flex-col gap-1" data-testid="ms-agent-form-access">
      <legend className="text-sm font-medium">
        {localize('com_mindstone_agents_field_access')}
      </legend>
      <label className="flex items-center gap-2 text-sm">
        <input
          type="radio"
          name={name}
          value="admins"
          checked={value === 'admins'}
          disabled={disabled}
          aria-describedby={[error ? errorId : '', waitId].filter(Boolean).join(' ') || undefined}
          onChange={() => onChange('admins')}
          data-testid="ms-agent-access-admins"
        />
        {localize('com_mindstone_agents_access_admins')}
      </label>
      <label className="flex items-start gap-2 text-sm">
        <input
          type="radio"
          name={name}
          value="everyone"
          checked={value === 'everyone'}
          disabled={disabled}
          aria-describedby={[everyoneWhyId, error ? errorId : '', waitId].filter(Boolean).join(' ')}
          onChange={() => onChange('everyone')}
          data-testid="ms-agent-access-everyone"
        />
        <span className="flex flex-col">
          <span>{localize('com_mindstone_agents_access_everyone_plain')}</span>
          <span id={everyoneWhyId} className="text-xs text-text-secondary">
            {localize('com_mindstone_agents_access_everyone_advanced')}
          </span>
        </span>
      </label>
      <label className="flex items-start gap-2 text-sm text-text-secondary">
        <input
          type="radio"
          name={name}
          value="chosen"
          checked={false}
          disabled
          aria-describedby={chosenWhyId}
          data-testid="ms-agent-access-chosen"
        />
        <span className="flex flex-col">
          <span>{localize('com_mindstone_agents_access_chosen')}</span>
          <span id={chosenWhyId} className="text-xs" data-testid="ms-agent-access-chosen-why">
            {localize('com_mindstone_agents_access_chosen_why')}
          </span>
        </span>
      </label>
      {error && (
        <p id={errorId} role="alert" className="text-sm text-status-error">
          {error}
        </p>
      )}
      {needsAdvanced && (
        <AdvancedRetry
          testId="ms-agent-access-unlock"
          text={localize('com_mindstone_agents_access_unlock', { 0: CONFIRMATION })}
          buttonLabel={localize('com_mindstone_agents_access_unlock_button')}
          disabled={disabled}
          disabledReason={localize('com_mindstone_agents_access_unlock_saving')}
          onGranted={needsAdvanced.onGranted}
          onGranting={needsAdvanced.onGranting}
          timeoutMs={GRANT_TIMEOUT_MS}
          onCancel={needsAdvanced.onCancel}
          focusOnOpen
        />
      )}
    </fieldset>
  );
}
