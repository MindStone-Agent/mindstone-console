/**
 * MindStone Skill Builder (MindStone-Agent #104): the skills the gateway
 * knows (installed, drafts and built-ins), a form that drafts a new one from
 * a built-in or from scratch, and the draft review: read it, then install or
 * discard it. An installed skill is On or Off (MindStone-Agent #462); the agent
 * uses the On ones on an Admin's turns. Installing needs advanced settings, as approving a skill that the
 * agent proposed in chat does; drafting doesn't, and neither does uninstalling
 * (mindstone-console #117): each installed skill has an Uninstall button that
 * says what it does before it does it.
 *
 * Every row has its actions (MindStone-Agent #287): View on each; Edit on an
 * installed skill or a draft (an installed skill is edited as a draft of the
 * same id, and stays live, unchanged, until that draft is installed); Install
 * on a draft (advanced settings, and a confirm when it replaces an installed
 * skill); Disable and Enable on an installed skill (enabling needs advanced
 * settings, disabling doesn't). Built-ins are view-only: "Build a skill from
 * this" makes a draft from one. A skill's text is shown as text, never as HTML.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { request } from 'librechat-data-provider';
import type { SkillDraftFields } from './skillDraft';
import type { SkillEditing } from './SkillDraftForm';
import type { ShownRefusal } from './SkillUpload';
import type { TranslationKeys } from '~/hooks';
import { EMPTY_SKILL_DRAFT, draftBody, fieldsFromSkill } from './skillDraft';
import SkillDefaultsNote from './SkillDefaultsNote';
import { filesRefusal } from './uploadedSkill';
import SkillDraftForm from './SkillDraftForm';
import { visibleText } from './visibleText';
import UnlockBanner from './UnlockBanner';
import SkillUpload from './SkillUpload';
import { useLocalize } from '~/hooks';

type Source = 'installed' | 'draft' | 'builtin';
type Summary = {
  id: string;
  label: string;
  description?: string;
  version?: string;
  source: Source;
  /**
   * Installed skills only: false when it is over the prompt budget and only listed by name. With skills on demand
   * (MindStone-Agent #342 item 5) such a skill is a short catalog entry and can still be loaded.
   */
  inPrompt?: boolean;
  /**
   * Installed skills only: past the prompt budget (MindStone-Agent #342 item 5), as opposed to left out by the
   * active persona's list or disabled. With skills on demand, only such a skill can still be loaded.
   */
  overBudget?: boolean;
  /**
   * Installed skills only: off, so the agent doesn't use it (MindStone-Agent #287). With `offByDefault` it is off
   * because it is a built-in a new install leaves off, not because an Admin disabled it (MindStone-Agent #462).
   */
  disabled?: boolean;
  /** Installed skills only: off by default (MindStone-Agent #462); on while a persona or workflow that lists it answers. */
  offByDefault?: boolean;
  /** Installed skills only: the active persona that brings this off-by-default skill on now (MindStone-Agent #462). */
  onWithPersona?: string;
  /** Installed skills only: the personas and workflows whose lists name it (MindStone-Agent #462). */
  listedBy?: { kind: 'persona' | 'workflow'; id: string; name: string }[];
  /** A skill with files (MindStone-Agent #403): how many, and their bytes in all. */
  fileCount?: number;
  fileBytes?: number;
  error?: string;
};
/** One file of a skill, as the gateway's manifest lists it (MindStone-Agent #403). */
type ManifestEntry = { path: string; size: number; sha256: string };
type Detail = Summary & {
  goal?: string;
  whenToUse?: string[];
  outputs?: string[];
  safetyNotes?: string[];
  skillMarkdown: string;
  /** SKILL.md is only the outline made from the fields (MindStone-Agent #287). */
  outline?: boolean;
  /** Its files' manifest (MindStone-Agent #403): what the gateway checked, and what install checks again. */
  files?: ManifestEntry[];
};
const BASE = '/api/mindstone/admin';
const SOURCES: Source[] = ['installed', 'draft', 'builtin'];
function errorBody(error: unknown): { error?: string; code?: string; status?: number } {
  const response = (
    error as { response?: { status?: number; data?: { error?: unknown; code?: unknown } } }
  )?.response;
  return {
    error: typeof response?.data?.error === 'string' ? response.data.error : undefined,
    code: typeof response?.data?.code === 'string' ? response.data.code : undefined,
    status: response?.status,
  };
}

export { draftBody } from './skillDraft';

/**
 * Off only because it is a built-in a new install leaves off (MindStone-Agent #462), not because an Admin disabled
 * it: the gateway sends `disabled` for both, and `offByDefault` only for this one. Says "Off", never "Disabled".
 */
function offOnly(skill?: Pick<Summary, 'disabled' | 'offByDefault'>): boolean {
  return skill?.disabled === true && skill.offByDefault === true;
}

/** The confirm before installing a draft over an installed skill of the same id: on, Off, or disabled. */
function replaceConfirmKey(
  installed?: Pick<Summary, 'disabled' | 'offByDefault'>,
): TranslationKeys {
  if (offOnly(installed)) return 'com_mindstone_skill_confirm_install_replace_off';
  return installed?.disabled
    ? 'com_mindstone_skill_confirm_install_replace_disabled'
    : 'com_mindstone_skill_confirm_install_replace';
}

/**
 * The words of an installed skill's on/off button (MindStone-Agent #462): Turn on for a built-in that is off by
 * default, Enable for one an Admin disabled, Disable for one that is on. Both turn-ons are the same Enable action.
 */
function toggleWords(
  skill: Pick<Summary, 'offByDefault'>,
  enable: boolean,
): { button: TranslationKeys; named: TranslationKeys; done: TranslationKeys } {
  if (!enable) {
    return {
      button: 'com_mindstone_skill_disable',
      named: 'com_mindstone_skill_disable_named',
      done: 'com_mindstone_skill_disabled',
    };
  }
  if (skill.offByDefault) {
    return {
      button: 'com_mindstone_skill_turn_on',
      named: 'com_mindstone_skill_turn_on_named',
      done: 'com_mindstone_skill_turned_on',
    };
  }
  return {
    button: 'com_mindstone_skill_enable',
    named: 'com_mindstone_skill_enable_named',
    done: 'com_mindstone_skill_enabled',
  };
}

export default function MindStoneSkillsView() {
  const localize = useLocalize();
  const [skills, setSkills] = useState<Summary[] | null>(null);
  const [advanced, setAdvanced] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [detail, setDetail] = useState<Detail | null>(null);
  const [form, setForm] = useState<SkillDraftFields>(EMPTY_SKILL_DRAFT);
  const [formOpen, setFormOpen] = useState(false);
  const [draftExists, setDraftExists] = useState(false);
  // The draft whose install would replace an installed skill, and asks first, by id.
  const [confirmInstall, setConfirmInstall] = useState<string | null>(null);
  // What the form is editing (MindStone-Agent #287); null when it builds a new skill.
  const [editing, setEditing] = useState<SkillEditing | null>(null);
  const formHeading = useRef<HTMLHeadingElement>(null);
  // The gateway can't read its list of disabled skills: every installed skill is off until it is fixed.
  const [disabledListError, setDisabledListError] = useState<string | null>(null);
  // Set before the state that disables the buttons arrives: one install, disable or enable at a time.
  const acting = useRef(false);
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  // The installed skill whose row is asking "Uninstall?", by id.
  const [confirmUninstall, setConfirmUninstall] = useState<string | null>(null);
  // Set before the state that disables the buttons arrives: a second click never sends a second request.
  const uninstalling = useRef(false);
  // The skill whose uninstall request is running: its row can't be opened meanwhile.
  const [uninstallingId, setUninstallingId] = useState<string | null>(null);
  // Where focus goes when a row's buttons change under it: `cancel:<id>` or `uninstall:<id>`.
  const focusNext = useRef<string | null>(null);
  const statusLine = useRef<HTMLParagraphElement>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  // An install refused because its files don't match the draft's list (MindStone-Agent #403): which, and why.
  const [installRefusal, setInstallRefusal] = useState<ShownRefusal | null>(null);
  /** The gateway loads skills on demand (MindStone-Agent #342 item 5): an over-budget skill can still be loaded. */
  const [loadOnDemand, setLoadOnDemand] = useState(false);

  /** Reads the list and the permission; gives back the list it read (null when it failed). */
  const load = useCallback(async (): Promise<Summary[] | null> => {
    try {
      const [list, permissions] = await Promise.all([
        request.get<{ skills: Summary[]; disabledListError?: string; loadOnDemand?: boolean }>(
          `${BASE}/skills`,
        ),
        request.get<{ permissions: { advancedSettings: boolean } }>(`${BASE}/permissions`),
      ]);
      setSkills(list.skills);
      setLoadOnDemand(list.loadOnDemand === true);
      setDisabledListError(
        typeof list.disabledListError === 'string' ? list.disabledListError : null,
      );
      setAdvanced(permissions.permissions.advancedSettings);
      setLoadError(null);
      return list.skills;
    } catch (error) {
      const { error: text, status } = errorBody(error);
      // The Console's own 403 (not an admin) has no gateway error text.
      setLoadError(
        text ??
          localize(
            status === 403 ? 'com_mindstone_admin_only' : 'com_mindstone_gateway_unreachable',
          ),
      );
      return null;
    }
  }, [localize]);

  useEffect(() => {
    void load();
  }, [load]);

  // After an uninstall the row's buttons are gone: focus goes to what the page says about it. Only
  // when focus was lost, never away from wherever the admin has gone meanwhile. The row can go
  // after the message arrives (the list is read again), so this looks again when the list changes.
  useEffect(() => {
    const active = document.activeElement;
    if (message && (!active || active === document.body)) statusLine.current?.focus();
  }, [message, skills]);

  // A question about a skill that has left the list is over: it doesn't come back with the skill.
  useEffect(() => {
    if (
      confirmUninstall !== null &&
      skills !== null &&
      !skills.some((entry) => entry.id === confirmUninstall && entry.source === 'installed')
    ) {
      setConfirmUninstall(null);
    }
  }, [skills, confirmUninstall]);
  // Likewise a replace question about a draft that has left the list.
  useEffect(() => {
    if (
      confirmInstall !== null &&
      skills !== null &&
      !skills.some((entry) => entry.id === confirmInstall && entry.source === 'draft')
    ) {
      setConfirmInstall(null);
    }
  }, [skills, confirmInstall]);

  // An opened form takes focus, so an Edit far down the list shows where the form is.
  useEffect(() => {
    if (formOpen) formHeading.current?.focus();
  }, [formOpen, editing]);

  /** The installed skill of this id, as the list shows it now. */
  const installedOf = (id: string) =>
    skills?.find((entry) => entry.id === id && entry.source === 'installed');
  /** Whether the list holds a skill of this id from this source. */
  const has = (id: string, source: Source) =>
    skills?.some((entry) => entry.id === id && entry.source === source) ?? false;

  const open = async (id: string, source: Source) => {
    setConfirmDiscard(false);
    setInstallRefusal(null);
    try {
      const result = await request.get<{ skill: Detail }>(
        `${BASE}/skills/${encodeURIComponent(id)}?source=${source}`,
      );
      setDetail(result.skill);
    } catch (error) {
      setDetail(null);
      setMessage({
        ok: false,
        text: errorBody(error).error ?? localize('com_mindstone_gateway_unreachable'),
      });
    }
  };

  const startFrom = (builtin: string) => {
    setForm({ ...EMPTY_SKILL_DRAFT, fromBuiltin: builtin });
    setEditing(null);
    setFormOpen(true);
    setDraftExists(false);
    setMessage(null);
  };

  /**
   * Edit (MindStone-Agent #287): the form, filled from the skill. A draft is
   * edited in place. An installed skill is edited as a draft of the same id;
   * when one is pending already, that draft is what is edited, so saving never
   * overwrites a draft the admin hasn't seen.
   */
  const startEdit = async (skill: Summary) => {
    const pending = skill.source === 'draft' || has(skill.id, 'draft');
    try {
      const result = await request.get<{ skill: Detail }>(
        `${BASE}/skills/${encodeURIComponent(skill.id)}?source=${pending ? 'draft' : 'installed'}`,
      );
      setForm(fieldsFromSkill(result.skill));
      setEditing({
        id: skill.id,
        label: result.skill.label,
        replacesActive: has(skill.id, 'installed'),
      });
      setFormOpen(true);
      setDraftExists(false);
      setMessage(
        skill.source === 'installed' && pending
          ? {
              ok: true,
              text: localize('com_mindstone_skill_edit_pending_draft', {
                0: visibleText(skill.label),
              }),
            }
          : null,
      );
    } catch (error) {
      setMessage({
        ok: false,
        text: errorBody(error).error ?? localize('com_mindstone_gateway_unreachable'),
      });
    }
  };

  const createDraft = async (force = false) => {
    setBusy(true);
    const edited = editing;
    try {
      // An edit replaces the draft it was opened from (or makes the draft of an installed skill):
      // that is what Save means, so it is always sent with force.
      const result = (await request.post(
        `${BASE}/skills/drafts`,
        draftBody(form, force || edited !== null),
      )) as {
        skill: { id: string };
      };
      // What stays live is read from the list now: the skill may have been disabled meanwhile.
      const installedNow = edited ? installedOf(edited.id) : undefined;
      let saved: TranslationKeys = 'com_mindstone_skill_drafted';
      if (edited && !installedNow) saved = 'com_mindstone_skill_draft_saved';
      else if (offOnly(installedNow)) saved = 'com_mindstone_skill_draft_saved_off';
      else if (installedNow?.disabled) saved = 'com_mindstone_skill_draft_saved_disabled';
      else if (installedNow) saved = 'com_mindstone_skill_draft_saved_active';
      setMessage({ ok: true, text: localize(saved, { 0: result.skill.id }) });
      setForm(EMPTY_SKILL_DRAFT);
      setFormOpen(false);
      setEditing(null);
      setDraftExists(false);
      await load();
      await open(result.skill.id, 'draft');
    } catch (error) {
      const { error: text, status } = errorBody(error);
      // A draft (or an installed skill) with that id is only replaced on a second, explicit click.
      setDraftExists(status === 409);
      // The id taken by an installed skill (the default qa, MindStone-Agent #360, when building from the built-in
      // with no id): say what to do in the page's words, not the gateway's ("send force").
      const wantedId = (form.id.trim() || form.fromBuiltin).trim();
      // Only when an installed skill that loads (it has Edit) holds the id and no draft does: a pending draft of that id
      // is a different 409 (the gateway checks drafts first), and its own text says so.
      const installedHolder = wantedId !== '' ? installedOf(wantedId) : undefined;
      const takenByInstalled =
        status === 409 &&
        !edited &&
        installedHolder !== undefined &&
        !installedHolder.error &&
        !has(wantedId, 'draft');
      setMessage({
        ok: false,
        text: takenByInstalled
          ? localize('com_mindstone_skill_id_installed', { 0: wantedId })
          : (text ?? localize('com_mindstone_not_changed')),
      });
    } finally {
      setBusy(false);
    }
  };

  /** Installs the draft `id`; `force` replaces an installed skill of that id, after the admin said so. */
  const install = async (id: string, force = false) => {
    if (acting.current) return;
    acting.current = true;
    setBusy(true);
    setInstallRefusal(null);
    try {
      await request.post(
        `${BASE}/skills/${encodeURIComponent(id)}/install`,
        force ? { force: true } : {},
      );
      setConfirmInstall(null);
      // A skill installed over a disabled one stays disabled (the gateway keeps it so): the
      // message says what the list now shows, not that it is active.
      const list = await load();
      const now = list?.find((entry) => entry.id === id && entry.source === 'installed');
      let installedText: TranslationKeys = 'com_mindstone_skill_installed';
      if (offOnly(now)) installedText = 'com_mindstone_skill_installed_off';
      else if (now?.disabled) installedText = 'com_mindstone_skill_installed_disabled';
      setMessage({ ok: true, text: localize(installedText, { 0: id }) });
      await open(id, 'installed');
    } catch (error) {
      const { error: text, code, status } = errorBody(error);
      // Installed meanwhile: ask before replacing it, as for one the list shows.
      setConfirmInstall(code === 'skill_exists' ? id : null);
      let shown = text ?? localize('com_mindstone_not_changed');
      if (code === 'invalid_skill') {
        shown = localize('com_mindstone_skill_install_invalid', { 0: id, 1: text ?? '' });
      } else if (code === 'not_found') {
        shown = localize('com_mindstone_skill_install_no_draft', { 0: id });
      } else if (code === 'invalid_files') {
        shown = localize('com_mindstone_skill_install_files_refused', { 0: id });
        setInstallRefusal(filesRefusal(error) ?? null);
      } else if (status === 403) {
        // Advanced settings aren't on (or ran out): said plainly, in the gateway's words when it gave some.
        shown = text ?? localize('com_mindstone_skill_install_needs_advanced');
      }
      setMessage({ ok: false, text: shown });
      // Advanced settings may have run out (they last an hour), or the draft may be gone: read again.
      if (status === 403 || code === 'not_found') await load();
    } finally {
      setBusy(false);
      acting.current = false;
    }
  };

  /** A draft row's Install: straight away, or first a question when it would replace an installed skill. */
  const installFromRow = (skill: Summary) => {
    if (has(skill.id, 'installed')) {
      focusNext.current = `cancel-install:${skill.id}`;
      setConfirmInstall(skill.id);
      return;
    }
    void install(skill.id);
  };

  /**
   * Disable or enable an installed skill (MindStone-Agent #287). Disabled, it
   * stays installed and listed, and the agent doesn't use it from its next
   * reply. Enabling needs advanced settings; disabling doesn't.
   */
  const toggle = async (skill: Summary, enable: boolean) => {
    if (acting.current) return;
    acting.current = true;
    setBusy(true);
    const name = visibleText(skill.label);
    try {
      await request.post(
        `${BASE}/skills/${encodeURIComponent(skill.id)}/${enable ? 'enable' : 'disable'}`,
      );
      setMessage({
        ok: true,
        text: localize(toggleWords(skill, enable).done, { 0: name }),
      });
      await load();
    } catch (error) {
      const { error: text, code, status } = errorBody(error);
      setMessage({
        ok: false,
        text:
          code === 'not_found'
            ? localize('com_mindstone_skill_toggle_gone', { 0: name })
            : (text ?? localize('com_mindstone_not_changed')),
      });
      if (status === 403 || code === 'not_found') await load();
    } finally {
      setBusy(false);
      acting.current = false;
    }
  };

  const discard = async () => {
    if (!detail) return;
    setBusy(true);
    try {
      await request.delete(`${BASE}/skills/drafts/${encodeURIComponent(detail.id)}`);
      setMessage({ ok: true, text: localize('com_mindstone_skill_discarded', { 0: detail.id }) });
      setDetail(null);
      setConfirmDiscard(false);
      await load();
    } catch (error) {
      setMessage({
        ok: false,
        text: errorBody(error).error ?? localize('com_mindstone_not_changed'),
      });
    } finally {
      setBusy(false);
    }
  };

  const uninstall = async (skill: Summary) => {
    if (uninstalling.current) return;
    uninstalling.current = true;
    setUninstallingId(skill.id);
    setBusy(true);
    const closeDetail = () =>
      setDetail((shown) => (shown?.id === skill.id && shown.source === 'installed' ? null : shown));
    try {
      await request.delete(`${BASE}/skills/${encodeURIComponent(skill.id)}`);
      setMessage({
        ok: true,
        text: localize('com_mindstone_skill_uninstalled', { 0: visibleText(skill.label) }),
      });
      closeDetail();
      await load();
    } catch (error) {
      const { error: text, code, status } = errorBody(error);
      if (code === 'not_found') {
        // Removed somewhere else meanwhile: it is gone, which is what was asked for.
        setMessage({
          ok: true,
          text: localize('com_mindstone_skill_uninstall_already', { 0: visibleText(skill.label) }),
        });
        closeDetail();
        await load();
      } else if (status !== undefined && status >= 400 && status < 500) {
        // A refusal: nothing was removed, and the gateway's own words say why.
        setMessage({ ok: false, text: text ?? localize('com_mindstone_not_changed') });
      } else {
        // A gateway error, a timeout or no answer at all: some of the skill's files may be gone.
        // The proxy keeps a gateway error's text back, so the page says what may have happened and
        // shows the list as it is now.
        setMessage({
          ok: false,
          text: localize('com_mindstone_skill_uninstall_unsure', { 0: visibleText(skill.label) }),
        });
        closeDetail();
        await load();
      }
    } finally {
      setConfirmUninstall(null);
      setUninstallingId(null);
      setBusy(false);
      uninstalling.current = false;
    }
  };

  /** What uninstalling this skill means for getting it back, from what the list shows. */
  const uninstallNote = (id: string): TranslationKeys => {
    const has = (source: Source) =>
      skills?.some((entry) => entry.id === id && entry.source === source) ?? false;
    if (has('draft')) return 'com_mindstone_skill_uninstall_draft_kept';
    if (has('builtin')) return 'com_mindstone_skill_uninstall_builtin';
    return 'com_mindstone_skill_uninstall_no_draft';
  };
  /** Focuses a row's button once, when it is the one `focusNext` names. */
  const takeFocus = (name: string) => (element: HTMLButtonElement | null) => {
    // (Named `uninstall:<id>`, `cancel:<id>` or `cancel-install:<id>`.)
    if (element && focusNext.current === name) {
      focusNext.current = null;
      element.focus();
    }
  };

  const card = 'rounded-xl border border-border-medium bg-surface-primary p-4';
  const primary = 'rounded bg-surface-submit px-4 py-2 text-white disabled:opacity-50';
  const secondary =
    'rounded border border-accent-primary text-accent-primary hover:bg-surface-hover px-3 py-1 disabled:opacity-50';
  const danger = 'rounded bg-red-600 px-3 py-1 text-white disabled:opacity-50';
  const builtins = skills?.filter((skill) => skill.source === 'builtin' && !skill.error) ?? [];
  const heading: Record<Source, TranslationKeys> = {
    installed: 'com_mindstone_skill_installed_list',
    draft: 'com_mindstone_skill_draft_list',
    builtin: 'com_mindstone_skill_builtin_list',
  };
  const state: Record<Source, TranslationKeys> = {
    installed: 'com_mindstone_skill_state_active',
    draft: 'com_mindstone_skill_state_draft',
    builtin: 'com_mindstone_skill_state_builtin',
  };
  // A changed form is a different draft: Replace no longer applies to it.
  const edit = (patch: Partial<SkillDraftFields>) => {
    setForm({ ...form, ...patch });
    setDraftExists(false);
  };
  // Installed and in the prompt is On ("On (default)" for qa); off by default is Off, and says which personas or
  // workflows bring it on (MindStone-Agent #462); Disabled is only an Admin's Disable; past the budget says so. A
  // draft says whether installing it replaces a live skill; an installed skill whether a draft of it waits.
  type StateLabel = TranslationKeys | [TranslationKeys, Record<string, string>];
  type StateFlags = Pick<
    Summary,
    | 'id'
    | 'source'
    | 'inPrompt'
    | 'overBudget'
    | 'disabled'
    | 'offByDefault'
    | 'onWithPersona'
    | 'listedBy'
  >;
  const stateOf = (skill: StateFlags): StateLabel[] => {
    // The list is read again after every change; what an opened skill said may be older.
    const listed = skills?.find((entry) => entry.id === skill.id && entry.source === skill.source);
    const flags = listed ?? skill;
    if (skill.source === 'installed') {
      let main: StateLabel =
        skill.id === 'qa' ? 'com_mindstone_skill_state_on_default' : state.installed;
      const listers = (flags.listedBy ?? []).map((entry) => visibleText(entry.name)).join(', ');
      if (flags.disabled && flags.offByDefault)
        main = listers
          ? ['com_mindstone_skill_state_off_with', { 0: listers }]
          : 'com_mindstone_skill_state_off';
      else if (flags.disabled) main = 'com_mindstone_skill_state_disabled';
      else if (flags.inPrompt === false)
        main =
          loadOnDemand && flags.overBudget === true
            ? 'com_mindstone_skill_state_over_budget_on_demand'
            : 'com_mindstone_skill_state_over_budget';
      // Brought on by the active persona (MindStone-Agent #462): said, and with the over-budget label too when both apply.
      const labels: StateLabel[] = [main];
      if (!flags.disabled && flags.onWithPersona) {
        const onWith: StateLabel = [
          'com_mindstone_skill_state_on_with',
          { 0: visibleText(flags.onWithPersona) },
        ];
        if (flags.inPrompt === false) labels.unshift(onWith);
        else labels[0] = onWith;
      }
      return has(skill.id, 'draft')
        ? [...labels, 'com_mindstone_skill_state_draft_pending']
        : labels;
    }
    if (skill.source === 'draft' && has(skill.id, 'installed')) {
      const replaced = installedOf(skill.id);
      if (offOnly(replaced)) return ['com_mindstone_skill_state_draft_replaces_off'];
      return [
        replaced?.disabled
          ? 'com_mindstone_skill_state_draft_replaces_disabled'
          : 'com_mindstone_skill_state_draft_replaces',
      ];
    }
    return [state[skill.source]];
  };
  // A row is on when the label it shows first says so (On, On (default), On with): the heading counts the rows' own state.
  const ON_LABELS: TranslationKeys[] = [
    'com_mindstone_skill_state_active',
    'com_mindstone_skill_state_on_default',
    'com_mindstone_skill_state_on_with',
  ];
  const rowIsOn = (skill: StateFlags) => {
    const first = stateOf(skill)[0];
    return ON_LABELS.includes(Array.isArray(first) ? first[0] : first);
  };
  const stateText = (skill: StateFlags) =>
    stateOf(skill)
      .map((label) => (Array.isArray(label) ? localize(label[0], label[1]) : localize(label)))
      .join(' · ');
  const list = (label: TranslationKeys, items?: string[]) =>
    items && items.length > 0 ? (
      <div className="mb-2 text-sm">
        <span className="font-medium">{localize(label)}</span>
        <ul className="ml-5 list-disc">
          {items.map((item, index) => (
            <li key={index}>{visibleText(item)}</li>
          ))}
        </ul>
      </div>
    ) : null;

  return (
    <div className="h-full overflow-y-auto p-6 text-text-primary">
      <div className="mx-auto flex max-w-3xl flex-col gap-4">
        <div className="flex items-center justify-between rounded-xl bg-surface-primary-alt px-5 py-4">
          <h1 className="text-2xl font-semibold">{localize('com_mindstone_skill_title')}</h1>
          <Link to="/mindstone" className="text-sm text-link underline hover:text-link-hover">
            {localize('com_mindstone_skill_back')}
          </Link>
        </div>
        <p className="text-sm text-text-secondary">{localize('com_mindstone_skill_intro')}</p>
        <SkillDefaultsNote
          disabled={busy}
          onChanged={async (text, ok) => {
            setMessage({ ok: ok !== false, text });
            await load();
          }}
        />
        <UnlockBanner
          onChange={async () => {
            await load();
          }}
          disabled={busy}
        />
        {!advanced && (
          <p className="text-sm text-text-secondary" data-testid="ms-skills-need-advanced">
            {localize('com_mindstone_skill_need_advanced')}
          </p>
        )}
        {disabledListError && (
          <p role="alert" className="text-status-error">
            {localize('com_mindstone_skill_disabled_list_error', { 0: disabledListError })}
          </p>
        )}
        {loadError && (
          <p role="alert" className="text-status-error">
            {loadError}
          </p>
        )}
        {message && (
          <p
            ref={statusLine}
            tabIndex={-1}
            role="status"
            className={message.ok ? 'text-status-success' : 'text-status-error'}
          >
            {message.text}
          </p>
        )}

        {SOURCES.map((source) => {
          const group = skills?.filter((skill) => skill.source === source) ?? [];
          return (
            <section key={source} className={card} aria-labelledby={`ms-skills-${source}`}>
              <h2 id={`ms-skills-${source}`} className="mb-2 text-lg font-medium">
                {localize(heading[source], {
                  0: String(group.length),
                  ...(source === 'installed' ? { 1: String(group.filter(rowIsOn).length) } : {}),
                })}
              </h2>
              {group.length === 0 ? (
                <p className="text-sm text-text-secondary">
                  {localize('com_mindstone_skill_none')}
                </p>
              ) : (
                <ul className="flex flex-col divide-y divide-border-light">
                  {group.map((skill) => (
                    <li
                      key={skill.id}
                      className="flex flex-col gap-2 py-2"
                      data-testid={`ms-skill-${source}-${skill.id}`}
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <button
                          type="button"
                          className="flex-1 rounded px-2 py-1 text-left hover:bg-surface-hover"
                          aria-current={detail?.id === skill.id && detail.source === source}
                          disabled={
                            Boolean(skill.error) ||
                            (source === 'installed' && uninstallingId === skill.id)
                          }
                          onClick={() => void open(skill.id, source)}
                        >
                          <span className="text-sm font-medium">{visibleText(skill.label)}</span>{' '}
                          <span className="font-mono text-xs text-text-secondary">{skill.id}</span>{' '}
                          <span className="text-xs text-text-secondary">· {stateText(skill)}</span>
                          <br />
                          <span className="text-xs text-text-secondary">
                            {skill.error ?? visibleText(skill.description ?? '')}
                          </span>
                          {!skill.error && (skill.fileCount ?? 0) > 0 && (
                            <>
                              <br />
                              <span
                                className="text-xs text-text-secondary"
                                data-testid={`ms-skill-files-${source}-${skill.id}`}
                              >
                                {localize('com_mindstone_skill_files_count', {
                                  0: String(skill.fileCount),
                                  1: String(skill.fileBytes ?? 0),
                                })}
                              </span>
                            </>
                          )}
                        </button>
                        <div className="flex flex-wrap gap-2">
                          {!skill.error && (
                            <button
                              type="button"
                              className={secondary}
                              aria-label={localize('com_mindstone_skill_view_named', {
                                0: visibleText(skill.label),
                              })}
                              disabled={source === 'installed' && uninstallingId === skill.id}
                              onClick={() => void open(skill.id, source)}
                            >
                              {localize('com_mindstone_skill_view')}
                            </button>
                          )}
                          {source !== 'builtin' && !skill.error && (
                            <button
                              type="button"
                              className={secondary}
                              aria-label={localize('com_mindstone_skill_edit_named', {
                                0: visibleText(skill.label),
                              })}
                              disabled={busy}
                              onClick={() => void startEdit(skill)}
                            >
                              {localize('com_mindstone_skill_edit')}
                            </button>
                          )}
                          {source === 'draft' && !skill.error && confirmInstall !== skill.id && (
                            <button
                              type="button"
                              className={secondary}
                              aria-label={localize('com_mindstone_skill_install_named', {
                                0: visibleText(skill.label),
                              })}
                              disabled={!advanced || busy}
                              onClick={() => installFromRow(skill)}
                            >
                              {localize('com_mindstone_skill_install')}
                            </button>
                          )}
                          {source === 'installed' && !skill.error && (
                            <button
                              type="button"
                              className={secondary}
                              aria-label={localize(
                                toggleWords(skill, skill.disabled === true).named,
                                { 0: visibleText(skill.label) },
                              )}
                              disabled={busy || (skill.disabled === true && !advanced)}
                              onClick={() => void toggle(skill, skill.disabled === true)}
                            >
                              {localize(toggleWords(skill, skill.disabled === true).button)}
                            </button>
                          )}
                          {source === 'builtin' && !skill.error && (
                            <button
                              type="button"
                              className={secondary}
                              onClick={() => startFrom(skill.id)}
                            >
                              {localize('com_mindstone_skill_start_from')}
                            </button>
                          )}
                          {source === 'installed' && confirmUninstall !== skill.id && (
                            <button
                              type="button"
                              ref={takeFocus(`uninstall:${skill.id}`)}
                              className={danger}
                              aria-label={localize('com_mindstone_skill_uninstall_named', {
                                0: visibleText(skill.label),
                              })}
                              disabled={busy}
                              onClick={() => {
                                focusNext.current = `cancel:${skill.id}`;
                                setConfirmUninstall(skill.id);
                              }}
                            >
                              {localize('com_mindstone_skill_uninstall')}
                            </button>
                          )}
                        </div>
                      </div>
                      {source === 'draft' && confirmInstall === skill.id && (
                        <div
                          role="group"
                          aria-label={localize('com_mindstone_skill_install_named', {
                            0: visibleText(skill.label),
                          })}
                          className="flex flex-col gap-2 rounded bg-surface-secondary p-2"
                        >
                          <p className="text-sm">
                            {localize(replaceConfirmKey(installedOf(skill.id)), {
                              0: visibleText(skill.label),
                            })}
                          </p>
                          <div className="flex gap-2">
                            <button
                              type="button"
                              className={`${primary} min-w-0 max-w-full truncate`}
                              disabled={!advanced || busy}
                              onClick={() => void install(skill.id, true)}
                            >
                              {localize('com_mindstone_skill_install_replace_confirm', {
                                0: visibleText(skill.label),
                              })}
                            </button>
                            <button
                              type="button"
                              ref={takeFocus(`cancel-install:${skill.id}`)}
                              className={secondary}
                              disabled={busy}
                              onClick={() => setConfirmInstall(null)}
                            >
                              {localize('com_mindstone_skill_cancel')}
                            </button>
                          </div>
                        </div>
                      )}
                      {source === 'installed' && confirmUninstall === skill.id && (
                        <div
                          role="group"
                          aria-label={localize('com_mindstone_skill_uninstall_named', {
                            0: visibleText(skill.label),
                          })}
                          className="flex flex-col gap-2 rounded bg-surface-secondary p-2"
                        >
                          <p className="text-sm">
                            {localize('com_mindstone_skill_confirm_uninstall', {
                              0: visibleText(skill.label),
                            })}{' '}
                            {localize(uninstallNote(skill.id))}
                            {(skill.fileCount ?? 0) > 0 &&
                              ` ${localize('com_mindstone_skill_uninstall_files', {
                                0: String(skill.fileCount),
                              })}`}
                            {/* The copy advice needs the skill to open: one with an error can't. */}
                            {uninstallNote(skill.id) === 'com_mindstone_skill_uninstall_no_draft' &&
                              !skill.error &&
                              ` ${localize('com_mindstone_skill_uninstall_copy_first')}`}
                          </p>
                          <div className="flex gap-2">
                            {/* Named for its skill, and not as the row's button is: a second click
                                that lands here after the rows move can't be taken for the first. */}
                            <button
                              type="button"
                              className={`${danger} min-w-0 max-w-full truncate`}
                              disabled={busy}
                              onClick={() => void uninstall(skill)}
                            >
                              {localize('com_mindstone_skill_uninstall_confirm_named', {
                                0: visibleText(skill.label),
                              })}
                            </button>
                            <button
                              type="button"
                              ref={takeFocus(`cancel:${skill.id}`)}
                              className={secondary}
                              disabled={busy}
                              onClick={() => {
                                focusNext.current = `uninstall:${skill.id}`;
                                setConfirmUninstall(null);
                              }}
                            >
                              {localize('com_mindstone_skill_cancel')}
                            </button>
                          </div>
                        </div>
                      )}
                    </li>
                  ))}
                </ul>
              )}
            </section>
          );
        })}

        <section className={card} aria-labelledby="ms-skill-new">
          <div className="flex items-center justify-between">
            <h2 id="ms-skill-new" ref={formHeading} tabIndex={-1} className="text-lg font-medium">
              {editing
                ? localize('com_mindstone_skill_edit_heading', { 0: visibleText(editing.label) })
                : localize('com_mindstone_skill_new')}
            </h2>
            {!formOpen && (
              <button type="button" className={secondary} onClick={() => startFrom('')}>
                {localize('com_mindstone_skill_new_start')}
              </button>
            )}
          </div>
          {formOpen && (
            <SkillDraftForm
              form={form}
              builtins={builtins}
              busy={busy}
              draftExists={draftExists}
              onEdit={edit}
              onSubmit={(force) => void createDraft(force)}
              onCancel={() => {
                setFormOpen(false);
                setEditing(null);
                setDraftExists(false);
              }}
              editing={
                editing
                  ? {
                      ...editing,
                      replacesActive: has(editing.id, 'installed'),
                      activeDisabled:
                        installedOf(editing.id)?.disabled === true &&
                        !offOnly(installedOf(editing.id)),
                      activeOff: offOnly(installedOf(editing.id)),
                    }
                  : undefined
              }
            />
          )}
        </section>

        <section className={card} aria-labelledby="ms-skill-upload-heading">
          <h2 id="ms-skill-upload-heading" className="mb-2 text-lg font-medium">
            {localize('com_mindstone_skill_upload_heading')}
          </h2>
          <SkillUpload
            busy={busy}
            onDrafted={async (id) => {
              setInstallRefusal(null);
              setMessage({
                ok: true,
                text: localize('com_mindstone_skill_upload_drafted', { 0: id }),
              });
              await load();
              await open(id, 'draft');
            }}
          />
        </section>

        {detail && (
          <section className={card} aria-labelledby="ms-skill-detail">
            <h2 id="ms-skill-detail" className="mb-1 text-lg font-medium">
              {visibleText(detail.label)}
            </h2>
            <p className="mb-2 text-xs text-text-secondary">
              <span className="font-mono">{detail.id}</span> · {stateText(detail)}
              {detail.version ? ` · ${detail.version}` : ''}
            </p>
            {detail.description && (
              <p className="mb-2 break-words text-sm">{visibleText(detail.description)}</p>
            )}
            {detail.goal && (
              <p className="mb-2 text-sm">
                <span className="font-medium">{localize('com_mindstone_skill_field_goal')}</span>{' '}
                {visibleText(detail.goal)}
              </p>
            )}
            {list('com_mindstone_skill_field_when', detail.whenToUse)}
            {list('com_mindstone_skill_field_outputs', detail.outputs)}
            {list('com_mindstone_skill_field_safety', detail.safetyNotes)}
            <p className="mb-1 text-sm font-medium">{localize('com_mindstone_skill_markdown')}</p>
            <pre className="max-h-96 overflow-auto whitespace-pre-wrap break-words rounded bg-surface-secondary p-2 text-sm [overflow-wrap:anywhere]">
              {visibleText(detail.skillMarkdown)}
            </pre>
            {detail.files && detail.files.length > 0 && (
              <div className="mt-3" data-testid="ms-skill-manifest">
                <p className="mb-1 text-sm font-medium">
                  {localize('com_mindstone_skill_files_heading', {
                    0: String(detail.files.length),
                    1: String(detail.files.reduce((sum, file) => sum + file.size, 0)),
                  })}
                </p>
                {detail.source === 'draft' && (
                  <p className="mb-1 text-xs text-text-secondary">
                    {localize('com_mindstone_skill_files_draft_note')}
                  </p>
                )}
                <div className="max-h-96 overflow-auto rounded bg-surface-secondary">
                  <table className="w-full text-left text-xs">
                    <thead>
                      <tr>
                        <th className="p-1">{localize('com_mindstone_skill_files_col_path')}</th>
                        <th className="p-1">{localize('com_mindstone_skill_files_col_size')}</th>
                        <th className="p-1">{localize('com_mindstone_skill_files_col_sha256')}</th>
                      </tr>
                    </thead>
                    <tbody>
                      {detail.files.map((file) => (
                        <tr key={file.path}>
                          <td className="break-all p-1 font-mono">
                            {visibleText(String(file.path))}
                          </td>
                          <td className="p-1">{String(file.size)}</td>
                          <td className="break-all p-1 font-mono">{String(file.sha256)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            )}
            {installRefusal && detail.source === 'draft' && (
              <div
                role="alert"
                className="mt-2 text-sm text-status-error"
                data-testid="ms-skill-install-refusal"
              >
                {installRefusal.path !== undefined && (
                  <p>
                    {localize('com_mindstone_skill_upload_refused_path', {
                      0: visibleText(installRefusal.path),
                    })}
                  </p>
                )}
                <p>
                  {localize('com_mindstone_skill_upload_refused_reason', {
                    0: visibleText(installRefusal.reason),
                  })}
                </p>
              </div>
            )}
            {detail.source === 'draft' && !confirmDiscard && (
              <div className="mt-3 flex gap-2">
                <button
                  type="button"
                  className={primary}
                  disabled={!advanced || busy}
                  onClick={() => void install(detail.id)}
                >
                  {localize('com_mindstone_skill_install')}
                </button>
                {confirmInstall === detail.id && (
                  <button
                    type="button"
                    className={secondary}
                    disabled={!advanced || busy}
                    onClick={() => void install(detail.id, true)}
                  >
                    {localize('com_mindstone_skill_replace_installed')}
                  </button>
                )}
                <button
                  type="button"
                  className={secondary}
                  disabled={busy}
                  onClick={() => setConfirmDiscard(true)}
                >
                  {localize('com_mindstone_skill_discard')}
                </button>
              </div>
            )}
            {detail.source === 'draft' && confirmDiscard && (
              <div className="mt-3 flex flex-col gap-2 rounded bg-surface-secondary p-2">
                <p className="text-sm">
                  {localize('com_mindstone_skill_confirm_discard', { 0: detail.id })}
                </p>
                <div className="flex gap-2">
                  <button
                    type="button"
                    className={danger}
                    disabled={busy}
                    onClick={() => void discard()}
                  >
                    {localize('com_mindstone_skill_confirm_discard_yes')}
                  </button>
                  <button
                    type="button"
                    className={secondary}
                    disabled={busy}
                    onClick={() => setConfirmDiscard(false)}
                  >
                    {localize('com_mindstone_skill_cancel')}
                  </button>
                </div>
              </div>
            )}
            {detail.source === 'builtin' && (
              <button
                type="button"
                className={`${secondary} mt-3`}
                onClick={() => startFrom(detail.id)}
              >
                {localize('com_mindstone_skill_start_from')}
              </button>
            )}
          </section>
        )}
      </div>
    </div>
  );
}
