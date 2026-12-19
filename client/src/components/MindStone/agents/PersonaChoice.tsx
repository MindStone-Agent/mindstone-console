/**
 * An Admin's persona choice for an agent (MindStone-Agent #534): None, or one of the install's
 * personas, with the skills it comes with shown read-only. A User's agent has no persona, so in the
 * User scope this shows nothing.
 */
import { useId } from 'react';
import type { AgentsScope, PersonaOption } from './types';
import { visibleText } from '../visibleText';
import { useLocalize } from '~/hooks';

export default function PersonaChoice({
  scope,
  personas,
  current,
  value,
  onChange,
  error,
  disabled = false,
  waitReasonId,
}: {
  scope: AgentsScope;
  personas: PersonaOption[];
  /** The agent's persona now, shown even when the options no longer offer it. */
  current?: { id: string; name: string };
  /** The persona's id, or null for none. */
  value: string | null;
  onChange: (persona: string | null) => void;
  error?: string;
  disabled?: boolean;
  /** The id of the form's sentence that says why the controls wait (a save in flight). */
  waitReasonId?: string;
}) {
  const localize = useLocalize();
  const id = useId();
  if (scope !== 'admin') return null;
  const chosen = personas.find((persona) => persona.id === value);
  // The agent's persona, gone from the options: named as not available, never shown as None.
  const missing =
    current && !personas.some((persona) => persona.id === current.id) ? current : undefined;
  const errorId = `${id}-error`;
  return (
    <div className="flex flex-col gap-1" data-testid="ms-agent-form-persona">
      <label htmlFor={`${id}-select`} className="text-sm font-medium">
        {localize('com_mindstone_agents_field_persona')}
      </label>
      <select
        id={`${id}-select`}
        className="self-start rounded border border-border-medium bg-surface-secondary p-1 text-sm"
        value={value ?? ''}
        disabled={disabled}
        aria-describedby={
          [error ? errorId : '', disabled && waitReasonId ? waitReasonId : '']
            .filter(Boolean)
            .join(' ') || undefined
        }
        onChange={(event) => onChange(event.target.value === '' ? null : event.target.value)}
        data-testid="ms-agent-persona-select"
      >
        <option value="">{localize('com_mindstone_agents_persona_none')}</option>
        {missing && (
          <option value={missing.id} data-testid="ms-agent-persona-unavailable">
            {localize('com_mindstone_agents_persona_unavailable', {
              0: visibleText(missing.name),
            })}
          </option>
        )}
        {personas.map((persona) => (
          <option key={persona.id} value={persona.id}>
            {visibleText(persona.name)}
          </option>
        ))}
      </select>
      {chosen && (
        <p className="text-xs text-text-secondary" data-testid="ms-agent-persona-skills">
          {chosen.skills.length > 0
            ? localize('com_mindstone_agents_persona_skills', {
                0: chosen.skills.map((skill) => visibleText(skill)).join(', '),
              })
            : localize('com_mindstone_agents_persona_no_skills')}
        </p>
      )}
      {error && (
        <p id={errorId} role="alert" className="text-sm text-status-error">
          {error}
        </p>
      )}
    </div>
  );
}
