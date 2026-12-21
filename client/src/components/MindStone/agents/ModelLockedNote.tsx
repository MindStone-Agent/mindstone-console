/**
 * An agent's model once it exists (MindStone-Agent #417, Q19): shown read-only, always with why it
 * stays fixed. An Admin's configured agent also gets Change model (Q21), when the page offers it; a
 * User's agent never does, and its text is the gateway's own sentence for a User's agent. A model
 * the install no longer offers (`allowed: false`) shows the list's removed-model note beside it, so
 * the note and Change model, the way to replace it, sit together. Change model, when disabled, says
 * why: its own reason (unsaved changes in the form), or the form's sentence it points at (a save).
 */
import { useId } from 'react';
import type { AgentModelView, AgentsScope } from './types';
import { modelHead } from '../AgentsView';
import { useLocalize } from '~/hooks';

const secondary =
  'rounded border border-accent-primary px-3 py-1 text-sm text-accent-primary hover:bg-surface-hover disabled:opacity-50';

export default function ModelLockedNote({
  scope,
  model,
  onChangeModel,
  disabled = false,
  disabledReason,
  waitReasonId,
}: {
  scope: AgentsScope;
  model: Pick<AgentModelView, 'id' | 'provider' | 'pages'> & { allowed?: boolean };
  /** Opens Change model; offered to an Admin only. */
  onChangeModel?: () => void;
  disabled?: boolean;
  /** Why Change model is disabled, shown under it. */
  disabledReason?: string;
  /** The id of the form's sentence that says why Change model waits (a save in flight). */
  waitReasonId?: string;
}) {
  const localize = useLocalize();
  const reasonId = `${useId()}-reason`;
  let text = localize('com_mindstone_agents_model_unset');
  if (model.id && typeof model.pages === 'number') {
    text = localize('com_mindstone_agents_model_chip', {
      0: modelHead(model.id, model.provider),
      1: String(model.pages),
    });
  } else if (model.id) {
    text = modelHead(model.id, model.provider);
  }
  const canChange = scope === 'admin' && onChangeModel !== undefined;
  const describedBy = disabled
    ? [disabledReason ? reasonId : '', waitReasonId ?? ''].filter(Boolean).join(' ') || undefined
    : undefined;
  return (
    <div className="flex flex-col gap-1" data-testid="ms-agent-model-locked">
      <p className="text-sm font-medium">{localize('com_mindstone_agents_field_model')}</p>
      <p className="text-sm [overflow-wrap:anywhere]" data-testid="ms-agent-model-locked-model">
        {text}
      </p>
      <p className="text-xs text-text-secondary" data-testid="ms-agent-model-locked-why">
        {localize(
          scope === 'admin'
            ? 'com_mindstone_agents_model_fixed_admin'
            : 'com_mindstone_agents_model_fixed_user',
        )}
      </p>
      {model.allowed === false && (
        <p
          className="self-start rounded border border-status-warning px-2 py-0.5 text-xs text-text-warning"
          data-testid="ms-agent-model-locked-removed"
        >
          <span role="status">{localize('com_mindstone_agents_model_removed')}</span>
        </p>
      )}
      {canChange && (
        <button
          type="button"
          className={`self-start ${secondary}`}
          disabled={disabled}
          aria-describedby={describedBy}
          onClick={onChangeModel}
          data-testid="ms-agent-change-model"
        >
          {localize('com_mindstone_agents_change_model')}
        </button>
      )}
      {canChange && disabled && disabledReason && (
        <p
          id={reasonId}
          className="text-xs text-text-secondary"
          data-testid="ms-agent-change-model-reason"
        >
          {disabledReason}
        </p>
      )}
    </div>
  );
}
