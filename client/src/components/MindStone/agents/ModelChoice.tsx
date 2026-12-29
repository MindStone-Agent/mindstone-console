/**
 * The New agent form's model choice (MindStone-Agent #534, #417): the models the options offer, and
 * nothing else, grouped by provider. Each row says how much conversation the model holds, in pages,
 * and whether it reads images; a model whose size isn't known says so. The default selection is the
 * options' default for new agents. Under the list, the options' note says the choice is fixed.
 */
import { useId } from 'react';
import type { AgentModelOption, AgentOptions } from './types';
import { visibleText } from '../visibleText';
import { modelHead } from '../AgentsView';
import { useLocalize } from '~/hooks';

/**
 * The models grouped by provider id, in the order given. The Models page groups its lists with it
 * too (MindStone-Agent #534), so both pages show the same models under the same providers.
 */
export function modelsByProvider<T extends Pick<AgentModelOption, 'provider'>>(
  models: T[],
): [string, T[]][] {
  const groups = new Map<string, T[]>();
  for (const model of models) {
    const group = groups.get(model.provider) ?? [];
    group.push(model);
    groups.set(model.provider, group);
  }
  return [...groups.entries()];
}

/** The model chosen when the form opens: the options' default, if it is offered. */
export function initialModel(options: AgentOptions): string {
  const offered = options.models.map((model) => model.id);
  if (options.defaultModelForNew && offered.includes(options.defaultModelForNew)) {
    return options.defaultModelForNew;
  }
  return offered[0] ?? '';
}

export default function ModelChoice({
  options,
  value,
  onChange,
  error,
  disabled = false,
  waitReasonId,
}: {
  options: AgentOptions;
  value: string;
  onChange: (model: string) => void;
  /** The gateway's sentence for the model, if it refused it. */
  error?: string;
  disabled?: boolean;
  /** The id of the form's sentence that says why the controls wait (a save in flight). */
  waitReasonId?: string;
}) {
  const localize = useLocalize();
  const id = useId();
  const noteId = `${id}-note`;
  const errorId = `${id}-error`;
  const describedBy =
    [
      options.modelNote ? noteId : '',
      error ? errorId : '',
      disabled && waitReasonId ? waitReasonId : '',
    ]
      .filter(Boolean)
      .join(' ') || undefined;

  return (
    <fieldset className="flex flex-col gap-2" data-testid="ms-agent-form-model">
      <legend className="text-sm font-medium">
        {localize('com_mindstone_agents_field_model')}
      </legend>
      {modelsByProvider(options.models).map(([provider, models]) => (
        <div
          key={provider}
          role="group"
          aria-label={visibleText(provider)}
          className="flex flex-col gap-1"
          data-testid={`ms-agent-model-group-${provider}`}
        >
          <p className="text-xs text-text-secondary">{visibleText(provider)}</p>
          {models.map((model) => {
            const facts = [
              typeof model.pages === 'number'
                ? localize('com_mindstone_agents_model_holds_pages', { 0: String(model.pages) })
                : localize('com_mindstone_agents_model_size_unknown'),
              ...(model.readsImages === true
                ? [localize('com_mindstone_agents_model_reads_images')]
                : []),
            ];
            return (
              <label
                key={model.id}
                className="flex items-start gap-2 text-sm"
                data-testid={`ms-agent-model-option-${model.id}`}
              >
                <input
                  type="radio"
                  name={`${id}-model`}
                  value={model.id}
                  checked={value === model.id}
                  disabled={disabled}
                  aria-describedby={describedBy}
                  onChange={() => onChange(model.id)}
                />
                <span className="flex min-w-0 flex-col">
                  <span className="[overflow-wrap:anywhere]">
                    {visibleText(model.name ?? modelHead(model.id, model.provider))}
                  </span>
                  <span
                    className="text-xs text-text-secondary"
                    data-testid={`ms-agent-model-facts-${model.id}`}
                  >
                    {facts.join(', ')}
                  </span>
                </span>
              </label>
            );
          })}
        </div>
      ))}
      {options.modelNote && (
        <p id={noteId} className="text-xs text-text-secondary" data-testid="ms-agent-model-note">
          {visibleText(options.modelNote)}
        </p>
      )}
      {error && (
        <p id={errorId} role="alert" className="text-sm text-status-error">
          {error}
        </p>
      )}
    </fieldset>
  );
}
