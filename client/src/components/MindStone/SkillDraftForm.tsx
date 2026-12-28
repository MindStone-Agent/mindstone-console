/**
 * The Skill Builder's draft form (MindStone-Agent #104), shared by the Skills
 * page and the persona editor's skill picker (MindStone-Agent #125): start
 * from a built-in or from scratch, and ask the gateway for a draft. The parent
 * holds the fields and does the request. With `editing` (MindStone-Agent #287)
 * it edits an existing draft, or makes a draft from an installed skill: the id
 * can't change, and the form says plainly what saving does and what stays live.
 */
import type { SkillDraftFields } from './skillDraft';
import type { TranslationKeys } from '~/hooks';
import { visibleText } from './visibleText';
import { useLocalize } from '~/hooks';

export type BuiltinSkill = { id: string; label: string };

/** What the form is editing: the id, and whether an installed skill of that id is live meanwhile. */
export type SkillEditing = {
  id: string;
  label: string;
  /** An installed skill of this id exists: installing the draft replaces it. */
  replacesActive: boolean;
  /** That installed skill is disabled (MindStone-Agent #287): it isn't live, and a replacement stays disabled. */
  activeDisabled?: boolean;
  /** That installed skill is a built-in that is Off by default (MindStone-Agent #462): a replacement stays Off. */
  activeOff?: boolean;
};

/** What the form says it is editing, and what stays live meanwhile. */
function editNote(editing: SkillEditing): TranslationKeys {
  if (!editing.replacesActive) return 'com_mindstone_skill_edit_draft_note';
  if (editing.activeOff) return 'com_mindstone_skill_edit_installed_off_note';
  return editing.activeDisabled
    ? 'com_mindstone_skill_edit_installed_disabled_note'
    : 'com_mindstone_skill_edit_installed_note';
}

export default function SkillDraftForm({
  form,
  builtins,
  busy,
  draftExists,
  onEdit,
  onSubmit,
  onCancel,
  editing,
}: {
  form: SkillDraftFields;
  builtins: BuiltinSkill[];
  busy: boolean;
  /** A draft (or installed skill) with this id exists: offer to replace it, on an explicit second click. */
  draftExists: boolean;
  onEdit: (patch: Partial<SkillDraftFields>) => void;
  onSubmit: (force: boolean) => void;
  onCancel: () => void;
  /** Editing a skill rather than building one. */
  editing?: SkillEditing;
}) {
  const localize = useLocalize();
  const primary = 'rounded bg-surface-submit px-4 py-2 text-white disabled:opacity-50';
  const secondary =
    'rounded border border-accent-primary text-accent-primary hover:bg-surface-hover px-3 py-1 disabled:opacity-50';
  const input = 'rounded border border-border-medium bg-surface-secondary p-2';
  const field = (
    key: keyof SkillDraftFields,
    label: TranslationKeys,
    rows?: number,
    hint?: TranslationKeys,
    readOnly = false,
  ) => (
    <label className="flex flex-col gap-1 text-sm">
      {localize(label)}
      {rows ? (
        <textarea
          className={input}
          rows={rows}
          value={form[key]}
          onChange={(event) => onEdit({ [key]: event.target.value })}
        />
      ) : (
        <input
          className={readOnly ? `${input} opacity-70` : input}
          value={form[key]}
          readOnly={readOnly}
          aria-readonly={readOnly || undefined}
          onChange={(event) => onEdit({ [key]: event.target.value })}
        />
      )}
      {hint && <span className="text-xs text-text-secondary">{localize(hint)}</span>}
    </label>
  );

  let idHint: TranslationKeys = 'com_mindstone_skill_field_id_hint';
  if (editing) idHint = 'com_mindstone_skill_field_id_fixed';
  else if (form.fromBuiltin) idHint = 'com_mindstone_skill_field_optional';

  return (
    <form
      className="mt-3 flex flex-col gap-3"
      onSubmit={(event) => {
        event.preventDefault();
        onSubmit(false);
      }}
    >
      {editing && (
        <p role="note" className="rounded bg-surface-secondary p-2 text-sm">
          {localize(editNote(editing), { 0: visibleText(editing.label) })}
        </p>
      )}
      {!editing && (
        <label className="flex flex-col gap-1 text-sm">
          {localize('com_mindstone_skill_from')}
          <select
            className={input}
            value={form.fromBuiltin}
            onChange={(event) => onEdit({ fromBuiltin: event.target.value })}
          >
            <option value="">{localize('com_mindstone_skill_from_scratch')}</option>
            {builtins.map((skill) => (
              <option key={skill.id} value={skill.id}>
                {localize('com_mindstone_skill_from_builtin', {
                  0: visibleText(skill.label),
                })}
              </option>
            ))}
          </select>
        </label>
      )}
      {field('id', 'com_mindstone_skill_field_id', undefined, idHint, Boolean(editing))}
      {field(
        'label',
        'com_mindstone_skill_field_label',
        undefined,
        form.fromBuiltin ? 'com_mindstone_skill_field_optional' : undefined,
      )}
      {field(
        'description',
        'com_mindstone_skill_field_description',
        2,
        form.fromBuiltin ? 'com_mindstone_skill_field_optional' : undefined,
      )}
      {field('goal', 'com_mindstone_skill_field_goal', 2)}
      {!form.fromBuiltin && (
        <>
          {field(
            'whenToUse',
            'com_mindstone_skill_field_when',
            3,
            'com_mindstone_skill_field_lines',
          )}
          {field(
            'outputs',
            'com_mindstone_skill_field_outputs',
            3,
            'com_mindstone_skill_field_lines',
          )}
          {field(
            'safetyNotes',
            'com_mindstone_skill_field_safety',
            3,
            'com_mindstone_skill_field_lines',
          )}
          {field(
            'instructions',
            'com_mindstone_skill_field_instructions',
            8,
            'com_mindstone_skill_field_instructions_hint',
          )}
        </>
      )}
      <div className="flex gap-2">
        <button type="submit" className={primary} disabled={busy}>
          {localize(
            editing ? 'com_mindstone_skill_save_draft' : 'com_mindstone_skill_create_draft',
          )}
        </button>
        {draftExists && !editing && (
          <button
            type="button"
            className={secondary}
            disabled={busy}
            onClick={() => onSubmit(true)}
          >
            {localize('com_mindstone_skill_replace_draft')}
          </button>
        )}
        <button type="button" className={secondary} disabled={busy} onClick={onCancel}>
          {localize('com_mindstone_skill_cancel')}
        </button>
      </div>
    </form>
  );
}
