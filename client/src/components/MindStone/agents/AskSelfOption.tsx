/**
 * "Can ask itself for a fresh start": whether a configured agent may hand a task to a fresh copy of
 * itself, with a clean context (MindStone-Agent #545). It lives in the form's collapsed More options,
 * needs no advanced settings, and the Talks switch and pairs never change it.
 */
import { useId } from 'react';
import { useLocalize } from '~/hooks';

export default function AskSelfOption({
  value,
  onChange,
  disabled = false,
  waitReasonId,
}: {
  value: boolean;
  onChange: (askSelf: boolean) => void;
  disabled?: boolean;
  /** The id of the form's sentence that says why the controls wait (a save in flight). */
  waitReasonId?: string;
}) {
  const localize = useLocalize();
  const id = useId();
  return (
    <div className="flex flex-col gap-1" data-testid="ms-agent-ask-self">
      <label className="flex items-center gap-2 text-sm">
        <input
          type="checkbox"
          checked={value}
          disabled={disabled}
          aria-describedby={[`${id}-hint`, disabled && waitReasonId ? waitReasonId : '']
            .filter(Boolean)
            .join(' ')}
          onChange={(event) => onChange(event.target.checked)}
          data-testid="ms-agent-ask-self-toggle"
        />
        {localize('com_mindstone_agents_ask_self')}
      </label>
      <p id={`${id}-hint`} className="ml-6 text-xs text-text-secondary">
        {localize('com_mindstone_agents_ask_self_hint')}
      </p>
    </div>
  );
}
