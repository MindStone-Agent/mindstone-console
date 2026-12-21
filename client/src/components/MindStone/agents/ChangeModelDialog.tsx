/**
 * Change model, for an Admin's configured agent (MindStone-Agent #534 §3.4, Q21): the agent's model
 * stays fixed except through this dialog. It lists the models the options offer and starts on the
 * agent's own model, which stays chosen (Confirm waiting, with its reason) until another is picked,
 * even when the install no longer offers it.
 *
 * - When both sizes are known and the new model holds fewer pages than the agent's model has now, the
 *   dialog says so before Confirm. With either size unknown there is nothing to compare, so nothing
 *   is said.
 * - Confirm sends `{ model, confirmModelChange: true }` once, with the agent's etag. A refusal puts
 *   the gateway's sentence under the list (`model_locked`, `model_not_allowed`) or above the buttons;
 *   a stale etag says so and offers Reload. Cancel sends nothing.
 */
import { useId, useRef, useState } from 'react';
import { OGDialog, OGDialogContent, OGDialogTitle } from '@librechat/client';
import type { ReactNode } from 'react';
import type { AgentModelOption, AgentView } from './types';
import type { FormErrors } from './agentErrors';
import { visibleText } from '../visibleText';
import { formErrors } from './agentErrors';
import { modelHead } from '../AgentsView';
import useAgentsApi from './useAgentsApi';
import { useLocalize } from '~/hooks';

const primary = 'rounded bg-surface-submit px-4 py-2 text-sm text-white disabled:opacity-50';
const secondary =
  'rounded border border-accent-primary px-3 py-1 text-sm text-accent-primary hover:bg-surface-hover disabled:opacity-50';

type Localize = ReturnType<typeof useLocalize>;

/** A model as the dialog names it: its name when the options give one, else provider and id. */
function modelLabel(model: AgentModelOption): string {
  return visibleText(model.name ?? modelHead(model.id, model.provider));
}

/**
 * The smaller-window warning: only when the new model holds fewer pages than the agent's model, and
 * only when both sizes are known.
 */
export function smallerWindowWarning(
  agent: AgentView,
  next: AgentModelOption | undefined,
  localize: Localize,
): string | null {
  const now = agent.model.pages;
  if (!next || next.id === agent.model.id) return null;
  if (typeof now !== 'number' || typeof next.pages !== 'number') return null;
  if (next.pages >= now) return null;
  return localize('com_mindstone_agents_change_model_smaller', {
    0: modelLabel(next),
    1: String(next.pages),
    2: String(now),
    3: visibleText(agent.name),
  });
}

export default function ChangeModelDialog({
  agent,
  onClose,
  onChanged,
  onReload,
}: {
  /** The agent as the page has it now; a Reload hands in its new etag. */
  agent: AgentView;
  onClose: () => void;
  onChanged: (agent: AgentView | undefined) => void;
  /** Reads the agent again after a stale refusal. */
  onReload?: () => void;
}) {
  const localize = useLocalize();
  const id = useId();
  const api = useAgentsApi('admin', { list: false, options: true });
  const current = agent.model.id;
  const [chosen, setChosen] = useState<string | null>(current);
  const [busy, setBusy] = useState(false);
  const [errors, setErrors] = useState<FormErrors | null>(null);
  /** A change is in flight: a second Confirm sends nothing until it settles. */
  const inFlight = useRef(false);

  const models = api.options.data?.models ?? [];
  const choice = models.find((model) => model.id === chosen);
  const sameAsNow = chosen === current;
  const warning = smallerWindowWarning(agent, choice, localize);
  const name = visibleText(agent.name);

  const confirm = async () => {
    if (inFlight.current || !choice || sameAsNow) return;
    inFlight.current = true;
    setBusy(true);
    setErrors(null);
    try {
      const result = await api.update(agent, { model: choice.id, confirmModelChange: true });
      onChanged(result as AgentView | undefined);
    } catch (error) {
      setErrors(formErrors(error, ['model'], localize));
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  };

  const reload = () => {
    setErrors(null);
    onReload?.();
  };

  const blockedId = `${id}-blocked`;
  let blocked: string | null = null;
  if (busy) blocked = localize('com_mindstone_agents_changing_model');
  else if (sameAsNow || !choice) blocked = localize('com_mindstone_agents_change_model_pick');
  const warningId = `${id}-warning`;
  const modelErrorId = `${id}-model-error`;

  let nowText = localize('com_mindstone_agents_model_unset');
  if (current && typeof agent.model.pages === 'number') {
    nowText = localize('com_mindstone_agents_model_chip', {
      0: modelHead(current, agent.model.provider),
      1: String(agent.model.pages),
    });
  } else if (current) {
    nowText = modelHead(current, agent.model.provider);
  }

  let body: ReactNode;
  if (api.options.isError) {
    body = (
      <div role="alert" className="flex flex-col gap-2 text-sm text-status-error">
        <p>{localize('com_mindstone_agents_models_error')}</p>
        <button
          type="button"
          className={`self-start ${secondary}`}
          onClick={() => void api.options.refetch()}
          data-testid="ms-agent-change-model-options-retry"
        >
          {localize('com_mindstone_agents_retry')}
        </button>
      </div>
    );
  } else if (!api.options.data) {
    body = (
      <p className="text-sm text-text-secondary">{localize('com_mindstone_agents_loading')}</p>
    );
  } else {
    body = (
      <fieldset className="flex flex-col gap-1" data-testid="ms-agent-change-model-list">
        <legend className="text-sm font-medium">
          {localize('com_mindstone_agents_change_model_to')}
        </legend>
        {models.map((model) => (
          <label
            key={model.id}
            className="flex items-start gap-2 text-sm"
            data-testid={`ms-agent-change-model-option-${model.id}`}
          >
            <input
              type="radio"
              name={`${id}-model`}
              value={model.id}
              checked={chosen === model.id}
              disabled={busy}
              aria-describedby={
                [busy ? blockedId : '', errors?.fields.model ? modelErrorId : '']
                  .filter(Boolean)
                  .join(' ') || undefined
              }
              onChange={() => setChosen(model.id)}
            />
            <span className="flex min-w-0 flex-col">
              <span className="[overflow-wrap:anywhere]">{modelLabel(model)}</span>
              <span className="text-xs text-text-secondary">
                {typeof model.pages === 'number'
                  ? localize('com_mindstone_agents_model_holds_pages', { 0: String(model.pages) })
                  : localize('com_mindstone_agents_model_size_unknown')}
              </span>
            </span>
          </label>
        ))}
        {errors?.fields.model && (
          <p
            id={modelErrorId}
            role="alert"
            className="text-sm text-status-error [overflow-wrap:anywhere]"
            data-testid="ms-agent-change-model-field-error"
          >
            {errors.fields.model}
          </p>
        )}
      </fieldset>
    );
  }

  return (
    <OGDialog
      open
      onOpenChange={(open) => {
        if (!open && !inFlight.current) onClose();
      }}
    >
      <OGDialogContent
        showCloseButton={false}
        className="w-11/12 max-w-lg p-5"
        aria-describedby={`${id}-now`}
        data-testid="ms-agent-change-model-dialog"
      >
        <div className="flex flex-col gap-3">
          <OGDialogTitle className="text-lg font-medium [overflow-wrap:anywhere]">
            {localize('com_mindstone_agents_change_model_title', { 0: name })}
          </OGDialogTitle>
          <div id={`${id}-now`} className="flex flex-col gap-1 text-sm">
            <p className="[overflow-wrap:anywhere]" data-testid="ms-agent-change-model-now">
              {localize('com_mindstone_agents_change_model_now', { 0: nowText })}
            </p>
            {agent.model.allowed === false && (
              <p
                className="text-xs text-text-warning"
                data-testid="ms-agent-change-model-now-removed"
              >
                {localize('com_mindstone_agents_model_removed')}
              </p>
            )}
          </div>
          {body}
          {warning !== null && (
            <p
              id={warningId}
              className="rounded border border-status-warning p-2 text-sm text-text-warning [overflow-wrap:anywhere]"
              data-testid="ms-agent-change-model-warning"
            >
              {warning}
            </p>
          )}
          {errors?.general && (
            <div
              role="alert"
              className="flex flex-col gap-2 text-sm text-status-error [overflow-wrap:anywhere]"
              data-testid="ms-agent-change-model-error"
            >
              <p>{errors.general}</p>
              {errors.stale && onReload && (
                <button
                  type="button"
                  className={`self-start ${secondary}`}
                  onClick={reload}
                  data-testid="ms-agent-change-model-reload"
                >
                  {localize('com_mindstone_agents_reload')}
                </button>
              )}
            </div>
          )}
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              className={primary}
              disabled={busy || sameAsNow || !choice}
              aria-describedby={
                [blocked !== null ? blockedId : '', warning !== null ? warningId : '']
                  .filter(Boolean)
                  .join(' ') || undefined
              }
              onClick={() => void confirm()}
              data-testid="ms-agent-change-model-confirm"
            >
              {localize('com_mindstone_agents_confirm')}
            </button>
            <button
              type="button"
              className={secondary}
              disabled={busy}
              aria-describedby={busy ? blockedId : undefined}
              onClick={onClose}
              data-testid="ms-agent-change-model-cancel"
            >
              {localize('com_mindstone_cancel')}
            </button>
            {blocked !== null && (
              <p
                id={blockedId}
                className="text-sm text-text-secondary"
                data-testid="ms-agent-change-model-blocked"
              >
                {blocked}
              </p>
            )}
          </div>
        </div>
      </OGDialogContent>
    </OGDialog>
  );
}
