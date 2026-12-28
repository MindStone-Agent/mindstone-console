/**
 * The Skills page's one-time note for an install upgraded from a release that turned more built-in skills on
 * (MindStone-Agent #462): "MindStone now turns on only QA by default; N built-in skills are on here". It lists those
 * skills, each with its last use and the personas or workflows that list it; the ones the gateway found unused for
 * the last 30 days start checked, and the Admin can check any others. "Turn off" puts the checked ones back to Off
 * (never uninstalled: Turn on brings each back in one click); "Keep them" leaves them. Either closes the note for
 * good. The gateway checks the list again when it is sent: anything changed since it was read is refused, and the
 * note is shown again as it is now.
 *
 * Shown only when the gateway says so (`note.show`); a gateway from before #462 has no such route (404), and the note
 * doesn't show; nor for a caller the proxy refuses (403). Any other failure to read it is said, in one line.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { request } from 'librechat-data-provider';
import { visibleText } from './visibleText';
import { useLocalize } from '~/hooks';

type Lister = { kind: 'persona' | 'workflow'; id: string; name: string };
type NoteSkill = {
  id: string;
  label: string;
  lastLoad: string | null;
  listedBy: Lister[];
  unused: boolean;
};
export type SkillDefaultsNoteData = {
  show: boolean;
  state: 'open' | 'kept' | 'trimmed';
  usage: { since?: string; judgeableFrom?: string; known: boolean; unknownReason?: string };
  skills: NoteSkill[];
  etag: string;
};

const BASE = '/api/mindstone/admin';

function errorOf(error: unknown): {
  text?: string;
  code?: string;
  status?: number;
  note?: SkillDefaultsNoteData;
} {
  const response = (
    error as {
      response?: { status?: number; data?: { error?: unknown; code?: unknown; note?: unknown } };
    }
  )?.response;
  const data = response?.data;
  return {
    status: response?.status,
    text: typeof data?.error === 'string' ? data.error : undefined,
    code: typeof data?.code === 'string' ? data.code : undefined,
    note:
      data?.note && typeof data.note === 'object'
        ? (data.note as SkillDefaultsNoteData)
        : undefined,
  };
}

/** A date as the viewer's locale writes it; the text as it came when it isn't a date. */
function day(value: string): string {
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? value : parsed.toLocaleDateString();
}

export default function SkillDefaultsNote({
  disabled,
  onChanged,
}: {
  /** The page is busy with another action. */
  disabled?: boolean;
  /** After a trim or keep (or a refusal that hides the note): the page's status line and a reload of the list. */
  onChanged: (text: string, ok?: boolean) => Promise<void> | void;
}) {
  const localize = useLocalize();
  const [note, setNote] = useState<SkillDefaultsNoteData | null>(null);
  const [open, setOpen] = useState(false);
  const [checked, setChecked] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  // The note couldn't be read (anything but "no such route" or "not for you"): said, in one line.
  const [loadError, setLoadError] = useState<string | null>(null);
  // Set before the state that disables the buttons arrives: a second click never sends a second request.
  const acting = useRef(false);
  // Focus: into the list when it opens, back to the button that opened it when it closes.
  const trimButton = useRef<HTMLButtonElement>(null);
  const firstBox = useRef<HTMLInputElement>(null);
  const wasOpen = useRef(false);
  const alertLine = useRef<HTMLParagraphElement>(null);
  const focusAlert = useRef(false);

  const show = useCallback((next: SkillDefaultsNoteData | null) => {
    setNote(next);
    setChecked(
      new Set((next?.skills ?? []).filter((skill) => skill.unused).map((skill) => skill.id)),
    );
  }, []);

  useEffect(() => {
    let live = true;
    request
      .get<{ note?: SkillDefaultsNoteData }>(`${BASE}/skill-defaults`)
      .then((result) => {
        if (live) show(result?.note ?? null);
      })
      .catch((error) => {
        if (!live) return;
        show(null);
        // A gateway from before #462 (404), or a caller the proxy refuses (403): no note. Anything else is said.
        const { status, text } = errorOf(error);
        if (status !== 404 && status !== 403) {
          setLoadError(text ?? (error instanceof Error ? error.message : String(error)));
        }
      });
    return () => {
      live = false;
    };
  }, [show]);

  useEffect(() => {
    // After a refusal that refreshed the list, focus goes to the line saying so (the confirm may be off now).
    if (message && focusAlert.current) alertLine.current?.focus();
    focusAlert.current = false;
  }, [message]);

  useEffect(() => {
    if (open) firstBox.current?.focus();
    else if (wasOpen.current) trimButton.current?.focus();
    wasOpen.current = open;
  }, [open]);

  if (loadError && !note) {
    return (
      <p role="alert" className="text-sm text-status-error" data-testid="ms-skill-note-error">
        {localize('com_mindstone_skill_note_unreadable', { 0: loadError })}
      </p>
    );
  }

  if (!note?.show || note.skills.length === 0) return null;

  const toggle = (id: string) => {
    const next = new Set(checked);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    setChecked(next);
  };
  const act = async (keep: boolean) => {
    if (acting.current) return;
    acting.current = true;
    setBusy(true);
    setMessage(null);
    const chosen = note.skills.filter((skill) => checked.has(skill.id));
    try {
      if (keep) {
        await request.post(`${BASE}/skill-defaults/keep`, {});
        show(null);
        await onChanged(localize('com_mindstone_skill_note_kept'));
      } else {
        await request.post(`${BASE}/skill-defaults/trim`, {
          skills: chosen.map((skill) => skill.id),
          etag: note.etag,
        });
        show(null);
        await onChanged(
          localize('com_mindstone_skill_note_trimmed', {
            0: chosen.map((skill) => visibleText(skill.label)).join(', '),
          }),
        );
      }
    } catch (error) {
      const { code, text, note: fresh } = errorOf(error);
      if (code === 'note_closed') {
        // Closed elsewhere meanwhile (kept or trimmed in another tab): the note goes, and the page says why and reloads.
        show(null);
        await onChanged(localize('com_mindstone_skill_note_changed_closed'));
      } else if (fresh && !fresh.show) {
        // Any other refusal whose note can't show now (say, the list of disabled skills can't be read): the note goes,
        // and the page shows the gateway's words as an error and reloads.
        show(null);
        await onChanged(
          text
            ? localize('com_mindstone_skill_note_gone', { 0: text.replace(/\.$/, '') })
            : localize('com_mindstone_skill_note_gone_plain'),
          false,
        );
      } else if (fresh) {
        // The skills changed since the list was read: the list as it is now, checked afresh.
        show(fresh);
        focusAlert.current = true;
        setMessage(localize('com_mindstone_skill_note_changed'));
      } else {
        setMessage(text ?? localize('com_mindstone_not_changed'));
      }
    } finally {
      setBusy(false);
      acting.current = false;
    }
  };

  const primary = 'rounded bg-surface-submit px-4 py-2 text-white disabled:opacity-50';
  const secondary =
    'rounded border border-accent-primary text-accent-primary hover:bg-surface-hover px-3 py-1 disabled:opacity-50';
  // Why nothing is suggested, when nothing is: too soon (and from when it can), or not known now.
  const usageLineOf = (usage: SkillDefaultsNoteData['usage']): string | null => {
    if (usage.known) return null;
    if (usage.unknownReason === 'too_soon' && usage.since && usage.judgeableFrom) {
      return localize('com_mindstone_skill_note_too_soon', {
        0: day(usage.since),
        1: day(usage.judgeableFrom),
      });
    }
    return localize('com_mindstone_skill_note_unknown');
  };
  const usageLine = usageLineOf(note.usage);
  const count = checked.size;

  return (
    <section
      className="rounded-xl border border-border-medium bg-surface-primary-alt px-5 py-4"
      aria-labelledby="ms-skill-note-title"
      data-testid="ms-skill-note"
    >
      <h2 id="ms-skill-note-title" className="mb-1 text-base font-medium">
        {localize(
          note.skills.length === 1
            ? 'com_mindstone_skill_note_title_one'
            : 'com_mindstone_skill_note_title',
          { 0: String(note.skills.length) },
        )}
      </h2>
      <p className="mb-2 text-sm text-text-secondary">
        {localize('com_mindstone_skill_note_hint')}
      </p>
      {usageLine && (
        <p className="mb-2 text-sm text-text-secondary" data-testid="ms-skill-note-usage">
          {usageLine}
        </p>
      )}
      {message && (
        <p ref={alertLine} tabIndex={-1} role="alert" className="mb-2 text-sm text-status-error">
          {message}
        </p>
      )}
      {open ? (
        <fieldset className="flex flex-col gap-2">
          <legend className="mb-1 text-sm font-medium">
            {localize('com_mindstone_skill_note_choose')}
          </legend>
          <ul className="flex flex-col gap-2">
            {note.skills.map((skill, index) => {
              const name = visibleText(skill.label);
              // Which kind each lister is: "persona X", "workflow Y".
              const listers = skill.listedBy
                .map((entry) =>
                  localize(
                    entry.kind === 'workflow'
                      ? 'com_mindstone_skill_note_lister_workflow'
                      : 'com_mindstone_skill_note_lister_persona',
                    { 0: visibleText(entry.name) },
                  ),
                )
                .join(', ');
              return (
                <li key={skill.id} data-testid={`ms-skill-note-${skill.id}`}>
                  <label className="flex items-start gap-2 text-sm">
                    <input
                      ref={index === 0 ? firstBox : undefined}
                      type="checkbox"
                      className="mt-1"
                      checked={checked.has(skill.id)}
                      disabled={busy || disabled}
                      onChange={() => toggle(skill.id)}
                    />
                    <span>
                      <span className="font-medium">{name}</span>{' '}
                      <span className="font-mono text-xs text-text-secondary">{skill.id}</span>
                      <br />
                      <span className="text-xs text-text-secondary">
                        {skill.lastLoad
                          ? localize('com_mindstone_skill_note_last_used', {
                              0: day(skill.lastLoad),
                            })
                          : localize('com_mindstone_skill_note_no_record')}
                        {listers
                          ? ` · ${localize('com_mindstone_skill_note_listed_by', { 0: listers })}`
                          : ''}
                      </span>
                      {/* The live region is always there, so a screen reader can pick up the warning when it appears. */}
                      <span
                        role="status"
                        className="block text-xs text-status-warning"
                        data-testid={`ms-skill-note-warning-${skill.id}`}
                      >
                        {checked.has(skill.id) && listers
                          ? localize('com_mindstone_skill_note_still_on', { 0: listers })
                          : ''}
                      </span>
                    </span>
                  </label>
                </li>
              );
            })}
          </ul>
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              className={primary}
              disabled={busy || disabled || count === 0}
              onClick={() => void act(false)}
            >
              {localize(
                count === 1
                  ? 'com_mindstone_skill_note_confirm_one'
                  : 'com_mindstone_skill_note_confirm',
                { 0: String(count) },
              )}
            </button>
            <button
              type="button"
              className={secondary}
              disabled={busy}
              onClick={() => {
                setOpen(false);
                setMessage(null);
              }}
            >
              {localize('com_mindstone_skill_note_cancel')}
            </button>
          </div>
        </fieldset>
      ) : (
        <div className="flex flex-wrap gap-2">
          <button
            ref={trimButton}
            type="button"
            className={primary}
            disabled={busy || disabled}
            onClick={() => setOpen(true)}
          >
            {localize('com_mindstone_skill_note_trim')}
          </button>
          <button
            type="button"
            className={secondary}
            disabled={busy || disabled}
            onClick={() => void act(true)}
          >
            {localize('com_mindstone_skill_note_keep')}
          </button>
        </div>
      )}
    </section>
  );
}
