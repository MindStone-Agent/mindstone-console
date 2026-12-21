/**
 * Agent descriptions on Settings: one line of text per agent, shown under the
 * agent's name in the model menu. Each is the config key
 * agents.<id>.description, saved with PATCH /admin/config/agents against the
 * config as Settings read it (If-Match); an empty field removes it (null).
 * The gateway allows this change without the advanced-settings permission and
 * checks the text. The same rule is checked here before anything is sent, and
 * a value that fails it is shown and flagged as typed, never altered: the
 * gateway's answer to a refused value reads as a permission problem, and so
 * does the answer of an older gateway that has no descriptions at all.
 * Each agent is named as the model menu names it.
 */
import { useEffect, useState } from 'react';
import { request } from 'librechat-data-provider';
import { useQueryClient } from '@tanstack/react-query';
import { NAMES_KEY } from './agents/useAgentsApi';
import { visibleText } from './visibleText';
import { useLocalize } from '~/hooks';

const BASE = '/api/mindstone/admin';
/** The gateway's limit, counted in code points. */
export const DESCRIPTION_MAX = 160;

/**
 * What a description may not hold, as on the gateway: control, format and
 * surrogate characters, line and paragraph separators, blank fillers, and a
 * run of five or more combining marks.
 */
const NOT_PLAIN = /[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}\u034F\u115F\u1160\u3164\uFFA0\u2800]|\p{M}{5,}/u;
const LINE_BREAK = /[\n\r\u0085\u2028\u2029]/;

export type DescriptionCheck =
  | { ok: true; /** What to save: null removes the description. */ value: string | null }
  | { ok: false; /** A line break is the usual cause, and is named. */ lineBreak: boolean };

/**
 * The gateway's rule for an agent description, checked before saving: one
 * line of plain text, at most 160 characters once trimmed. Blank clears it.
 */
export function checkAgentDescription(text: string): DescriptionCheck {
  const value = text.trim();
  if (!value) return { ok: true, value: null };
  if (NOT_PLAIN.test(text) || [...value].length > DESCRIPTION_MAX) {
    return { ok: false, lineBreak: LINE_BREAK.test(text) };
  }
  return { ok: true, value };
}

type Config = Record<string, unknown>;
type StatusAgent = { agentId?: unknown; name?: unknown; description?: unknown };
type FieldError = { path?: string; error: string };
export type DescribedAgent = { id: string; name?: string; description: string };

const text = (value: unknown) =>
  typeof value === 'string' && value.trim() ? value.trim() : undefined;

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

/**
 * The agents a description can be set for: the ones the gateway reports, or
 * the default agent when it reports none. The description is the saved one,
 * from the config, or else the one the gateway reports.
 */
export function describedAgents(
  config: Config | null,
  agents: StatusAgent[] | undefined,
): DescribedAgent[] {
  const saved = record(config?.agents);
  const reported = (Array.isArray(agents) ? agents : []).filter(
    (agent): agent is StatusAgent & { agentId: string } =>
      typeof agent?.agentId === 'string' && /^[A-Za-z0-9_.-]+$/.test(agent.agentId),
  );
  const listed: Array<StatusAgent & { agentId: string }> = reported.length
    ? reported
    : [{ agentId: text(record(config?.routing).defaultAgentId) ?? 'default' }];
  const seen = new Set<string>();
  return listed
    .filter((agent) => !seen.has(agent.agentId) && seen.add(agent.agentId))
    .map((agent) => ({
      id: agent.agentId,
      name: text(agent.name),
      description: text(record(saved[agent.agentId]).description) ?? text(agent.description) ?? '',
    }));
}

/**
 * The titles setup gives an agent before it has a name of its own, as the names route knows them:
 * "Default MindStone Agent" (MindStone-Agent's installer, scripts/init-runtime.sh), "MindStone Agent"
 * and "MindStone Agent Identity Pending".
 */
const PLACEHOLDER_TITLE = /^(?:default )?mindstone agent(?: identity pending)?$/i;

/**
 * The name the model menu shows for an agent when the menu's names cannot be
 * read: the names route's rule for one agent. Its own name, or MindStone in
 * place of setup's placeholder or of no name.
 */
export function menuAgentName(id: string, name: string | undefined): string {
  if (name && !PLACEHOLDER_TITLE.test(name)) return name;
  return id === 'default' ? 'MindStone' : `MindStone (${id})`;
}

/** A refused save: its status, the gateway's text, and whether the answer is about this agent's description. */
function refusal(
  error: unknown,
  agentId: string,
): { status?: number; text?: string; namesField: boolean } {
  const response = (error as { response?: { status?: number; data?: unknown } })?.response;
  const data = record(response?.data);
  const errors = (Array.isArray(data.errors) ? data.errors : []).filter(
    (entry): entry is FieldError => typeof entry?.error === 'string',
  );
  return {
    status: response?.status,
    text: typeof data.error === 'string' ? data.error : undefined,
    // The whole path, not a part of it: an agent may itself be called "description".
    namesField: errors.some((entry) => entry.path === `agents.${agentId}.description`),
  };
}

function DescriptionField({
  agent,
  named,
  menuName,
  etag,
  onSaved,
}: {
  agent: DescribedAgent;
  /** Say which agent the field is for: there is more than one. */
  named: boolean;
  /** The agent's name in the model menu. */
  menuName: string;
  etag: string | null;
  onSaved: () => Promise<void> | void;
}) {
  const localize = useLocalize();
  const queryClient = useQueryClient();
  const [draft, setDraft] = useState(agent.description);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);

  // The saved value changed (a save, or a reload): the field shows it.
  useEffect(() => {
    setDraft(agent.description);
  }, [agent.description]);

  const check = checkAgentDescription(draft);
  const length = [...draft.trim()].length;
  const changed = check.ok ? (check.value ?? '') !== agent.description : true;
  const hintId = `ms-agent-description-hint-${agent.id}`;
  const invalidId = `ms-agent-description-invalid-${agent.id}`;

  const save = async () => {
    // A value that fails the rule is never sent.
    if (!check.ok || !changed) return;
    setBusy(true);
    setMessage(null);
    try {
      // The gateway refuses the save (412) if the config changed since Settings read it.
      const query = etag ? `?ifMatch=${encodeURIComponent(etag)}` : '';
      await request.patch(`${BASE}/config/agents${query}`, {
        [agent.id]: { description: check.value },
      });
      // The chat's agent names (and descriptions) are read again before the field says it saved, so
      // the model menu shows the new description at once.
      await queryClient.invalidateQueries(NAMES_KEY);
      setMessage({
        ok: true,
        text: localize(check.value ? 'com_mindstone_ad_saved' : 'com_mindstone_ad_removed'),
      });
      await onSaved();
    } catch (error) {
      const refused = refusal(error, agent.id);
      const notSaved = localize('com_mindstone_ad_not_saved');
      let text = refused.text ? `${notSaved} ${refused.text}` : notSaved;
      if (refused.status === 412) {
        text = localize('com_mindstone_stale_save');
      } else if (refused.status === 403 && refused.namesField) {
        // The value passed the check here and the gateway still refused it: its text for
        // that is about a permission, which is not what is wrong. Either the gateway's
        // rule is stricter than the one here, or it is a version without descriptions.
        text = localize('com_mindstone_ad_refused');
      }
      setMessage({ ok: false, text });
    } finally {
      setBusy(false);
    }
  };

  return (
    <li className="flex flex-col gap-1" data-testid={`ms-agent-description-${agent.id}`}>
      <label className="flex flex-col gap-1 text-sm">
        <span className="font-medium">
          {named
            ? localize('com_mindstone_ad_label_named', { 0: visibleText(menuName) })
            : localize('com_mindstone_ad_label')}
        </span>
        {/* A text area, so a pasted line break is shown and flagged, not dropped by the field. */}
        <textarea
          rows={2}
          className="w-full rounded border border-border-medium bg-surface-secondary p-2"
          value={draft}
          // Held while a save is on its way: what is typed then would be replaced by the saved value.
          disabled={busy}
          aria-describedby={check.ok ? hintId : `${invalidId} ${hintId}`}
          aria-invalid={!check.ok || undefined}
          data-testid={`ms-agent-description-text-${agent.id}`}
          onChange={(event) => setDraft(event.target.value)}
        />
      </label>
      {!check.ok && (
        <p
          id={invalidId}
          role="alert"
          className="text-sm text-status-error"
          data-testid={`ms-agent-description-invalid-${agent.id}`}
        >
          {localize('com_mindstone_ad_invalid')}
          {check.lineBreak && ` ${localize('com_mindstone_ad_invalid_line_break')}`}
        </p>
      )}
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <button
          type="button"
          className="rounded bg-surface-submit px-4 py-2 text-white disabled:opacity-50"
          disabled={busy || !check.ok || !changed}
          data-testid={`ms-agent-description-save-${agent.id}`}
          onClick={() => void save()}
        >
          {localize('com_mindstone_ad_save')}
        </button>
        <span
          id={hintId}
          className={length > DESCRIPTION_MAX ? 'text-status-error' : 'text-text-secondary'}
        >
          {localize('com_mindstone_ad_count', {
            0: String(length),
            1: String(DESCRIPTION_MAX),
          })}
        </span>
      </div>
      {message && (
        <p
          role="status"
          data-testid={`ms-agent-description-status-${agent.id}`}
          className={message.ok ? 'text-sm text-status-success' : 'text-sm text-status-error'}
        >
          {visibleText(message.text)}
        </p>
      )}
    </li>
  );
}

export default function AgentDescriptions({
  config,
  etag,
  agents,
  onSaved,
}: {
  /** The config as Settings read it, and the etag it came with. */
  config: Config | null;
  etag: string | null;
  /** The agents the gateway's status lists. */
  agents: StatusAgent[] | undefined;
  /** Reads the config again, so the next save uses the current etag. */
  onSaved: () => Promise<void> | void;
}) {
  const localize = useLocalize();
  const listed = describedAgents(config, agents);
  // The names the model menu shows, from the same route: Settings then calls an agent
  // what the menu calls it. Until they are read, or if they cannot be, its rule is used.
  const [menuNames, setMenuNames] = useState<Record<string, string>>({});
  useEffect(() => {
    let current = true;
    Promise.resolve()
      .then(() => request.get<{ names?: Record<string, string> }>('/api/mindstone-model-names'))
      .then((info) => {
        if (current) setMenuNames(record(info?.names) as Record<string, string>);
      })
      .catch(() => undefined);
    return () => {
      current = false;
    };
  }, []);
  const menuName = (agent: DescribedAgent) => {
    const read = menuNames[`mindstone/${agent.id}`];
    return typeof read === 'string' && read ? read : menuAgentName(agent.id, agent.name);
  };
  return (
    <section
      className="rounded-xl border border-border-medium bg-surface-primary p-4"
      aria-labelledby="ms-agent-descriptions"
      data-testid="ms-agent-descriptions"
    >
      <h2 id="ms-agent-descriptions" className="mb-1 text-lg font-medium">
        {localize('com_mindstone_ad_title')}
      </h2>
      <p className="mb-2 text-sm text-text-secondary">{localize('com_mindstone_ad_hint')}</p>
      <ul className="flex flex-col gap-4">
        {listed.map((agent) => (
          <DescriptionField
            key={agent.id}
            agent={agent}
            named={listed.length > 1}
            menuName={menuName(agent)}
            etag={etag}
            onSaved={onSaved}
          />
        ))}
      </ul>
    </section>
  );
}
