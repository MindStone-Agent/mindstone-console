/**
 * MindStone > Users (console #160): an Admin makes and manages every account. There is no sign-up page;
 * multi-user is an enterprise feature. Admins manage MindStone; Users chat with the agent.
 *
 * The server holds every rule (not yourself, never the last Admin, sessions end, the audit log); this
 * page says them before an action and shows the server's words when one is refused.
 */
import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { request } from 'librechat-data-provider';
import { CircleAlert, CircleCheck, X } from 'lucide-react';
import type { ReactNode } from 'react';
import type { TranslationKeys } from '~/hooks';
import { useAuthContext, useLocalize } from '~/hooks';
import { radio } from './radio';

const BASE = '/api/mindstone-users';
/** The gateway's Teams links (MindStone-Agent #491), through the admin proxy. */
const TEAMS_LINKS = '/api/mindstone/admin/teams/links';
const PAGE = 50;

/** ADMIN or USER, or a custom role an Admin made under Roles (shown, kept, but not set here). */
type Role = string;

export type UserItem = {
  id: string;
  name: string;
  email: string;
  username: string;
  role: Role;
  status: 'active' | 'disabled';
  /** 'local', or the single sign-on provider the account signs in with. */
  provider?: string;
  mustChangePassword: boolean;
  createdAt: string | null;
  lastLoginAt: string | null;
};

type AuditItem = {
  id: string;
  action: string;
  at: string;
  actor: string;
  target: string;
  outcome?: string;
};

type Fields = { name: string; email: string; username: string; role: Role };

type Mode =
  | { kind: 'none' }
  | { kind: 'create' }
  | { kind: 'edit'; id: string }
  | { kind: 'reset'; id: string }
  | { kind: 'disable'; id: string }
  | { kind: 'delete'; id: string };

/** Written out whole, so the unused-key check can see every one. */
const ACTION_LABELS: Record<string, TranslationKeys> = {
  'user.created': 'com_mindstone_users_audit_created',
  'user.updated': 'com_mindstone_users_audit_updated',
  'user.password_reset': 'com_mindstone_users_audit_password_reset',
  'user.disabled': 'com_mindstone_users_audit_disabled',
  'user.enabled': 'com_mindstone_users_audit_enabled',
  'user.deleted': 'com_mindstone_users_audit_deleted',
  'user.work_stopped': 'com_mindstone_users_audit_work_stopped',
};

/** A delete is recorded as started, then as finished or not; each entry reads as what it says. */
const DELETE_LABELS: Record<string, TranslationKeys> = {
  pending: 'com_mindstone_users_audit_delete_started',
  failure: 'com_mindstone_users_audit_delete_failed',
};

const auditLabel = (entry: AuditItem): TranslationKeys =>
  (entry.action === 'user.deleted' && DELETE_LABELS[entry.outcome ?? '']) ||
  (ACTION_LABELS[entry.action] ?? 'com_mindstone_users_audit_other');

function errorText(error: unknown): string | undefined {
  const data = (error as { response?: { data?: { error?: unknown } } })?.response?.data;
  return typeof data?.error === 'string' ? data.error : undefined;
}

/** An account that signs in with single sign-on keeps its password with that provider. */
const isSso = (u: UserItem) => (u.provider ?? 'local') !== 'local';

/** A time as the page shows it: the date, hours and minutes, without seconds (#178). */
export const when = (iso: string | null) =>
  iso
    ? new Date(iso).toLocaleString(undefined, {
        year: 'numeric',
        month: 'numeric',
        day: 'numeric',
        hour: 'numeric',
        minute: '2-digit',
      })
    : null;

/** The same time in full, with seconds and the time zone, for a tooltip: what an incident review needs. */
export const exactWhen = (iso: string | null) =>
  iso
    ? new Date(iso).toLocaleString(undefined, {
        year: 'numeric',
        month: 'short',
        day: 'numeric',
        hour: 'numeric',
        minute: '2-digit',
        second: '2-digit',
        timeZoneName: 'short',
      })
    : undefined;

/**
 * An email that may wrap only after its "@" (#169, #178): the part before it and the domain are each one box, with a
 * <wbr> after the "@", so a line never starts with a dot and never splits at a hyphen ("finance-" / "department").
 * A part wider than the line by itself wraps inside its own box, so nothing overflows.
 */
export function breakableEmail(email: string): ReactNode[] {
  const at = email.indexOf('@');
  const parts = at < 0 ? [email] : [email.slice(0, at + 1), email.slice(at + 1)];
  return parts.flatMap((part, i) => {
    const piece = (
      <span key={`p${i}`} className="inline-block max-w-full [overflow-wrap:anywhere]">
        {part}
      </span>
    );
    return i === 0 ? [piece] : [<wbr key={i} />, piece];
  });
}

/** An address in running text: the part before "@", "@", a domain that ends in a letter or digit, and any
 *  punctuation right after it, kept in the domain's box so a "." or "," never starts a line (#178). */
const EMAIL_IN_TEXT = /([A-Za-z0-9._%+'-]+@[A-Za-z0-9.-]*[A-Za-z0-9][.,;:!?)]*)/;

/**
 * Text with every address in it made breakable the same way (the result banner, the audit list). Each address is
 * one inline box, so it moves to the next line whole when it fits there, and breaks after its "@" only when it is
 * longer than the line (#178).
 */
export function breakEmailsIn(text: string): ReactNode[] {
  return text.split(EMAIL_IN_TEXT).map((part, i) =>
    i % 2 === 1 ? (
      <span key={i} className="inline-block max-w-full">
        {breakableEmail(part)}
      </span>
    ) : (
      part
    ),
  );
}

const card = 'rounded-xl border border-border-medium bg-surface-primary p-4';
/** Every field is one height: 44 px at phone width, like the buttons, and 36 px above it (#178). */
const input =
  'h-11 w-full rounded border border-border-heavy bg-surface-primary px-2 py-1 text-sm text-text-primary sm:h-9';
/** Every button is at least 44 px tall at phone width, a finger's target, and its usual size above it (#178). */
const touch = 'min-h-11 sm:min-h-0';
const primary = `${touch} rounded border border-transparent bg-surface-submit px-3 py-1 text-sm text-white hover:bg-surface-submit-hover disabled:opacity-50`;
const secondary = `${touch} rounded border border-accent-primary px-3 py-1 text-sm text-accent-primary hover:bg-surface-hover disabled:opacity-50`;
/** The row's Delete: red text and outline, so it reads as the one that can't be undone (#178). */
const destructive = `${touch} rounded border border-border-destructive px-3 py-1 text-sm text-text-destructive hover:bg-status-error-subtle disabled:opacity-50`;
const danger = `${touch} rounded bg-red-600 px-3 py-1 text-sm text-white disabled:opacity-50`;
/** A form's buttons (Create and Cancel, Save and Cancel, a confirm and Cancel): at phone width each is a half-row
 *  cell, like the row actions; above it they keep their own widths (#178). */
const formButtons = 'grid grid-cols-2 gap-2 sm:flex';

/**
 * The result of the last change, as a banner (#178): an icon, the success or error colours, and a
 * dismiss button. It stays while the next change runs and is replaced by that change's result, or closed
 * with Dismiss. What screen readers hear is a separate status region that is always mounted and holds only
 * the words, so each result is announced once, without "Dismiss, button" read out with it.
 */
function ResultBanner({
  message,
  announce,
  onDismiss,
}: {
  message: { ok: boolean; text: string } | null;
  /** The live region's text: emptied when a change starts, so a repeat of the same words is read again. */
  announce: string;
  onDismiss: () => void;
}) {
  const localize = useLocalize();
  const Icon = message?.ok ? CircleCheck : CircleAlert;
  return (
    <>
      <p role="status" className="sr-only" data-testid="ms-users-result">
        {announce}
      </p>
      {message && (
        <div
          className={`flex items-start gap-3 rounded-lg border py-2 pl-3 pr-1 text-sm sm:py-1 ${
            message.ok
              ? 'border-status-success-border bg-status-success-subtle'
              : 'border-status-error-border bg-status-error-subtle'
          }`}
          data-testid="ms-users-banner"
          data-tone={message.ok ? 'success' : 'error'}
        >
          <Icon
            className={`mt-2.5 h-5 w-5 shrink-0 sm:mt-1.5 ${message.ok ? 'text-status-success' : 'text-status-error'}`}
            aria-hidden="true"
          />
          <p className="min-w-0 flex-1 text-pretty break-words py-2 text-text-primary sm:py-1.5">
            {breakEmailsIn(message.text)}
          </p>
          <button
            type="button"
            className="flex h-11 w-11 shrink-0 items-center justify-center rounded text-text-secondary hover:bg-surface-hover sm:h-8 sm:w-8"
            aria-label={localize('com_ui_dismiss')}
            onClick={onDismiss}
            data-testid="ms-users-banner-dismiss"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>
      )}
    </>
  );
}

/** A temporary password, shown once with a copy button. */
function OneTimePassword({ email, password }: { email: string; password: string }) {
  const localize = useLocalize();
  const [copied, setCopied] = useState(false);
  return (
    <div
      className="flex flex-col gap-2 rounded border border-border-medium bg-surface-secondary p-3"
      data-testid="ms-users-temp-password"
    >
      <p className="text-pretty text-sm">
        {localize('com_mindstone_users_temp_shown_once', { 0: email })}
      </p>
      <div className="flex flex-wrap items-center gap-2">
        <code className="select-all break-all rounded bg-surface-primary px-2 py-1 font-mono text-sm">
          {password}
        </code>
        <button
          type="button"
          className={secondary}
          onClick={() => {
            void navigator.clipboard?.writeText(password).then(() => setCopied(true));
          }}
        >
          {localize(copied ? 'com_mindstone_users_copied' : 'com_mindstone_users_copy')}
        </button>
      </div>
    </div>
  );
}

function AccountFields({
  value,
  onChange,
  disabledRole,
}: {
  value: Fields;
  onChange: (next: Fields) => void;
  disabledRole?: string;
}) {
  const localize = useLocalize();
  const id = useId();
  const field = (key: 'name' | 'email' | 'username', label: TranslationKeys, type = 'text') => (
    <label className="flex flex-col gap-1 text-sm" htmlFor={`${id}-${key}`}>
      {localize(label)}
      <input
        id={`${id}-${key}`}
        type={type}
        className={input}
        value={value[key]}
        autoComplete="off"
        onChange={(e) => onChange({ ...value, [key]: e.target.value })}
        required
      />
    </label>
  );
  return (
    <div className="grid gap-2 sm:grid-cols-2">
      {field('name', 'com_mindstone_users_name')}
      {field('email', 'com_mindstone_users_email', 'email')}
      {field('username', 'com_mindstone_users_username')}
      <label className="flex flex-col gap-1 text-sm" htmlFor={`${id}-role`}>
        {localize('com_mindstone_users_role')}
        <select
          id={`${id}-role`}
          className={input}
          value={value.role}
          disabled={disabledRole != null}
          title={disabledRole}
          onChange={(e) => onChange({ ...value, role: e.target.value })}
        >
          <option value="USER">{localize('com_mindstone_users_role_user')}</option>
          <option value="ADMIN">{localize('com_mindstone_users_role_admin')}</option>
          {value.role !== 'USER' && value.role !== 'ADMIN' && (
            <option value={value.role}>{value.role}</option>
          )}
        </select>
        {disabledRole && <span className="text-xs text-text-secondary">{disabledRole}</span>}
      </label>
    </div>
  );
}

export default function MindStoneUsersView() {
  const localize = useLocalize();
  const { user: me } = useAuthContext();
  const myId = me?.id;
  const [items, setItems] = useState<UserItem[] | null>(null);
  const [total, setTotal] = useState(0);
  const [query, setQuery] = useState('');
  const [audit, setAudit] = useState<AuditItem[]>([]);
  const [auditCursor, setAuditCursor] = useState<number | null>(null);
  const [mode, setMode] = useState<Mode>({ kind: 'none' });
  const [busy, setBusy] = useState(false);
  const [message, setMessageState] = useState<{ ok: boolean; text: string } | null>(null);
  const [announce, setAnnounce] = useState('');
  /** Shows a result in the banner and has it read out; null closes the banner. */
  const setMessage = useCallback((next: { ok: boolean; text: string } | null) => {
    setMessageState(next);
    setAnnounce(next?.text ?? '');
  }, []);
  const [shown, setShown] = useState<{ email: string; password: string } | null>(null);
  const [form, setForm] = useState<Fields>({ name: '', email: '', username: '', role: 'USER' });
  const [typedPassword, setTypedPassword] = useState(false);
  const [password, setPassword] = useState('');
  const [confirmText, setConfirmText] = useState('');
  /** Which accounts are linked to a Teams account, and since when (#491). Empty when it can't be read. */
  const [teamsLinks, setTeamsLinks] = useState<Map<string, string>>(new Map());
  const loadTeamsLinks = useCallback(async () => {
    try {
      const answer = await request.get<{ links?: { userId: string; linkedAt: string }[] }>(
        TEAMS_LINKS,
      );
      setTeamsLinks(new Map((answer.links ?? []).map((link) => [link.userId, link.linkedAt])));
    } catch {
      setTeamsLinks(new Map());
    }
  }, []);
  const searchId = useId();
  const listHeading = useRef<HTMLHeadingElement>(null);

  /** `quiet` reloads after a change: that change's own message stays, whatever the reload does. */
  const load = useCallback(
    async (q: string, count = PAGE, quiet = false) => {
      try {
        const params = new URLSearchParams({ limit: String(count) });
        if (q.trim()) params.set('q', q.trim());
        const [list, changes] = await Promise.all([
          request.get<{ users: UserItem[]; total: number; enabledAdmins: number }>(
            `${BASE}?${params}`,
          ),
          request.get<{ entries: AuditItem[]; nextCursor: number | null }>(
            `${BASE}/audit?limit=20`,
          ),
        ]);
        setItems(list.users);
        setTotal(list.total);
        setAdminCount(list.enabledAdmins);
        setAudit(changes.entries);
        setAuditCursor(changes.nextCursor ?? null);
      } catch (error) {
        if (!quiet) {
          setMessage({
            ok: false,
            text: errorText(error) ?? localize('com_mindstone_users_load_failed'),
          });
        }
      }
    },
    [localize, setMessage],
  );

  useEffect(() => {
    const timer = setTimeout(() => void load(query), query ? 250 : 0);
    return () => clearTimeout(timer);
  }, [load, query]);
  useEffect(() => {
    void loadTeamsLinks();
  }, [loadTeamsLinks]);

  /** From the server, so a search that hides the other Admins doesn't change the answer. */
  const [adminCount, setAdminCount] = useState(0);

  const loadOlder = async () => {
    if (auditCursor == null) return;
    try {
      const older = await request.get<{ entries: AuditItem[]; nextCursor: number | null }>(
        `${BASE}/audit?limit=20&cursor=${auditCursor}`,
      );
      setAudit((current) => [...current, ...older.entries]);
      setAuditCursor(older.nextCursor ?? null);
    } catch (error) {
      setMessage({
        ok: false,
        text: errorText(error) ?? localize('com_mindstone_users_load_failed'),
      });
    }
  };

  const close = () => {
    setMode({ kind: 'none' });
    setConfirmText('');
    setPassword('');
    setTypedPassword(false);
  };

  /** Runs one change; `done` gets the response. Refusals show the server's own words. */
  const run = async <T,>(action: () => Promise<T>, done: (result: T) => string) => {
    setBusy(true);
    // The last result stays on screen until this one replaces it; the live region is emptied, so the new
    // result is announced even when its words are the same.
    setAnnounce('');
    setShown(null);
    try {
      const result = await action();
      setMessage({ ok: true, text: done(result) });
      close();
    } catch (error) {
      setMessage({ ok: false, text: errorText(error) ?? localize('com_mindstone_not_changed') });
    }
    // Reload either way: a refused change can still have changed something (a delete that didn't
    // finish). Quietly, so the change's own message is what the Admin reads, and still busy, so a
    // second change or "Show more" can't race it. `load` never throws.
    await load(query, Math.max(PAGE, items?.length ?? PAGE), true);
    // A Disable or a Delete ends the account's Teams link (#491).
    await loadTeamsLinks();
    setBusy(false);
  };

  // Opening a form leaves the last result in place: only the next result or Dismiss replaces it.
  const startCreate = () => {
    setForm({ name: '', email: '', username: '', role: 'USER' });
    setShown(null);
    setMode({ kind: 'create' });
  };

  const startEdit = (u: UserItem) => {
    setForm({ name: u.name, email: u.email, username: u.username, role: u.role });
    setShown(null);
    setMode({ kind: 'edit', id: u.id });
  };

  const create = () =>
    run(
      () =>
        request.post(BASE, { ...form, ...(typedPassword ? { password } : {}) }) as Promise<{
          user: UserItem;
          temporaryPassword?: string;
        }>,
      (result) => {
        if (result.temporaryPassword) {
          setShown({ email: result.user.email, password: result.temporaryPassword });
        }
        return localize('com_mindstone_users_created', { 0: result.user.email });
      },
    );

  /** Only what was edited, so a role this page can't set (a custom one) is never sent back. */
  const changedFields = (u: UserItem) =>
    Object.fromEntries(
      (Object.keys(form) as (keyof Fields)[])
        .filter((key) => form[key] !== u[key])
        .map((key) => [key, form[key]]),
    );

  const save = (u: UserItem) =>
    run(
      () => request.patch(`${BASE}/${u.id}`, changedFields(u)) as Promise<{ user: UserItem }>,
      (result) => localize('com_mindstone_users_saved', { 0: result.user.email }),
    );

  const reset = (u: UserItem) =>
    run(
      () =>
        request.post(`${BASE}/${u.id}/reset-password`, {}) as Promise<{
          temporaryPassword: string;
        }>,
      (result) => {
        setShown({ email: u.email, password: result.temporaryPassword });
        return localize('com_mindstone_users_reset_done', { 0: u.email });
      },
    );

  /** The Admin's revoke of an account's Teams link (#491): its next Teams message is answered as an unlinked one. */
  const revokeTeamsLink = async (u: UserItem) => {
    setBusy(true);
    try {
      await request.delete(`${TEAMS_LINKS}/${u.id}`);
      setMessage({ ok: true, text: localize('com_mindstone_users_teams_revoked', { 0: u.email }) });
    } catch (error) {
      setMessage({
        ok: false,
        text: errorText(error) ?? localize('com_mindstone_users_teams_revoke_failed'),
      });
    } finally {
      setBusy(false);
      void loadTeamsLinks();
    }
  };
  const disable = (u: UserItem) =>
    run(
      () => request.post(`${BASE}/${u.id}/disable`, {}),
      () => localize('com_mindstone_users_disabled_done', { 0: u.email }),
    );

  /** #164: stops what a disabled account still has running; how a stop that wasn't confirmed is retried. */
  const stopWork = (u: UserItem) =>
    run(
      () => request.post(`${BASE}/${u.id}/stop-work`, {}),
      () => localize('com_mindstone_users_stop_work_done', { 0: u.email }),
    );

  const enable = (u: UserItem) =>
    run(
      () => request.post(`${BASE}/${u.id}/enable`, {}),
      () => localize('com_mindstone_users_enabled_done', { 0: u.email }),
    );

  const remove = (u: UserItem) =>
    run(
      () => request.deleteWithOptions(`${BASE}/${u.id}`, { data: { confirm: confirmText } }),
      () => localize('com_mindstone_users_deleted_done', { 0: u.email }),
    );

  const isOnlyAdmin = (u: UserItem) =>
    u.role === 'ADMIN' && u.status === 'active' && adminCount <= 1;

  const roleLabel = (role: string) => {
    if (role === 'ADMIN') return localize('com_mindstone_users_role_admin');
    if (role === 'USER') return localize('com_mindstone_users_role_user');
    return role;
  };

  /** Why the role can't be changed here, or undefined when it can. */
  const roleLock = (u: UserItem, self: boolean) => {
    if (self) return localize('com_mindstone_users_self_role');
    if (isOnlyAdmin(u)) return localize('com_mindstone_users_last_admin_role');
    return undefined;
  };

  return (
    <div className="h-full overflow-y-auto p-4 text-text-primary sm:p-6">
      <div className="mx-auto flex max-w-4xl flex-col gap-4">
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-surface-primary-alt px-5 py-4">
          <h1 className="text-2xl font-semibold">{localize('com_mindstone_users_title')}</h1>
          <button type="button" className={primary} onClick={startCreate} disabled={busy}>
            {localize('com_mindstone_users_add')}
          </button>
        </div>
        <p className="text-pretty text-sm text-text-secondary" data-testid="ms-users-intro">
          {localize('com_mindstone_users_intro')}
        </p>

        <ResultBanner
          message={message}
          announce={announce}
          onDismiss={() => {
            setMessage(null);
            // Focus goes to the list the banner reported on, not back to the top of the page.
            listHeading.current?.focus();
          }}
        />
        {shown && <OneTimePassword email={shown.email} password={shown.password} />}

        {mode.kind === 'create' && (
          <form
            className={`${card} flex flex-col gap-3`}
            aria-labelledby="ms-users-create"
            onSubmit={(e) => {
              e.preventDefault();
              void create();
            }}
          >
            <h2 id="ms-users-create" className="text-lg font-medium">
              {localize('com_mindstone_users_add')}
            </h2>
            <AccountFields value={form} onChange={setForm} />
            <fieldset className="flex flex-col gap-1 text-sm">
              <legend className="mb-1">{localize('com_mindstone_users_password')}</legend>
              <label className="flex items-start gap-2">
                {/* As tall as the label's first line, so the radio sits on its centre (#178). */}
                <span className="flex h-5 shrink-0 items-center">
                  <input
                    type="radio"
                    className={radio}
                    name="ms-users-password"
                    checked={!typedPassword}
                    onChange={() => setTypedPassword(false)}
                  />
                </span>
                <span className="text-pretty">{localize('com_mindstone_users_password_temp')}</span>
              </label>
              <label className="flex items-start gap-2">
                <span className="flex h-5 shrink-0 items-center">
                  <input
                    type="radio"
                    className={radio}
                    name="ms-users-password"
                    checked={typedPassword}
                    onChange={() => setTypedPassword(true)}
                  />
                </span>
                <span className="text-pretty">
                  {localize('com_mindstone_users_password_typed')}
                </span>
              </label>
              {typedPassword && (
                <input
                  type="password"
                  aria-label={localize('com_mindstone_users_password')}
                  className={input}
                  value={password}
                  maxLength={128}
                  autoComplete="new-password"
                  onChange={(e) => setPassword(e.target.value)}
                  required
                />
              )}
            </fieldset>
            <div className={formButtons}>
              <button type="submit" className={primary} disabled={busy}>
                {localize('com_mindstone_users_create')}
              </button>
              <button type="button" className={secondary} onClick={close} disabled={busy}>
                {localize('com_mindstone_users_cancel')}
              </button>
            </div>
          </form>
        )}

        <section className={card} aria-labelledby="ms-users-list">
          {/* The heading is as tall as the search field and ends level with it, so the two share a line (#178). */}
          <div className="mb-3 flex flex-col gap-2 sm:flex-row sm:items-end sm:justify-between">
            <h2
              id="ms-users-list"
              ref={listHeading}
              tabIndex={-1}
              className="-mx-1 rounded px-1 text-lg font-medium focus:outline-none focus:ring-2 focus:ring-ring-primary sm:flex sm:h-9 sm:items-center"
            >
              {localize('com_mindstone_users_count', { 0: String(total) })}
            </h2>
            <label className="flex w-full flex-col gap-1 text-sm sm:w-64" htmlFor={searchId}>
              {localize('com_mindstone_users_search')}
              <input
                id={searchId}
                type="search"
                className={input}
                value={query}
                onChange={(e) => setQuery(e.target.value)}
              />
            </label>
          </div>
          {items && items.length === 0 && (
            <p className="text-sm text-text-secondary">{localize('com_mindstone_users_none')}</p>
          )}
          {/* An inline-size container: a row puts its details beside its actions only when the list itself is
              wide enough (50rem), whatever the window and the sidebar leave it (#178). */}
          <ul
            className="flex flex-col divide-y divide-border-light [container-type:inline-size]"
            data-testid="ms-users-list"
          >
            {items?.map((u) => {
              const self = u.id === myId;
              const active = mode.kind !== 'none' && 'id' in mode && mode.id === u.id;
              /** The actions before Delete. With an odd number past Edit and its partner, the last one would sit
               *  alone in half a row at phone width, so it spans the row; Edit itself never spans (#178). */
              const after = (() => {
                if (self) return 0;
                if (u.status === 'disabled') return 2;
                return isOnlyAdmin(u) ? 0 : 1;
              })();
              const actionCount = 1 + (isSso(u) ? 0 : 1) + after;
              const lone =
                actionCount >= 3 && actionCount % 2 === 1 ? ' col-span-2 sm:col-span-1' : '';
              return (
                <li
                  key={u.id}
                  className="flex flex-col gap-2 py-3"
                  data-testid={`ms-user-${u.email}`}
                >
                  {/* Once the list is 50rem wide (an inline-size container) the details and the actions share the row: the
                      details shrink and wrap, and keep at least 24 px from the actions (#178). */}
                  <div className="flex flex-col gap-3 [@container(min-width:50rem)]:flex-row [@container(min-width:50rem)]:items-start [@container(min-width:50rem)]:gap-6">
                    <div
                      className="min-w-0 [@container(min-width:50rem)]:flex-1"
                      data-testid="ms-user-details"
                    >
                      <p className="break-words font-medium">
                        {u.name}{' '}
                        {self && (
                          <span className="text-xs font-normal text-text-secondary">
                            {localize('com_mindstone_users_you')}
                          </span>
                        )}
                      </p>
                      <p className="flex flex-col break-words text-sm text-text-secondary">
                        {/* The email may wrap, but only after its "@"; a username is never broken. Each is on its
                            own line at every width, so no separator hangs at a line's end, now that the details
                            can share the row with the actions (#169, #178). */}
                        <span>{breakableEmail(u.email)}</span>
                        <span className="inline-flex max-w-full items-baseline gap-1 align-bottom">
                          <span className="shrink-0">
                            {localize('com_mindstone_users_username_prefix')}
                          </span>
                          <span
                            className="min-w-0 truncate"
                            title={u.username}
                            data-testid="ms-user-username"
                          >
                            {u.username}
                          </span>
                        </span>
                      </p>
                      {/* Balanced, so when it wraps no word is left alone on the last line ("sign-in"). */}
                      <p className="text-balance text-xs text-text-secondary">
                        {roleLabel(u.role)}
                        {' · '}
                        <span className={u.status === 'disabled' ? 'text-status-error' : undefined}>
                          {localize(
                            u.status === 'disabled'
                              ? 'com_mindstone_users_status_disabled'
                              : 'com_mindstone_users_status_active',
                          )}
                        </span>
                        {u.mustChangePassword && (
                          <> · {localize('com_mindstone_users_must_change')}</>
                        )}
                        {isSso(u) && (
                          <>
                            {' '}
                            ·{' '}
                            {localize('com_mindstone_users_signs_in_with', { 0: u.provider ?? '' })}
                          </>
                        )}
                      </p>
                      {/* Each fact stays on one line, so a time is never left alone, and gets its own line at
                          every width (#169, #178). */}
                      <p className="flex flex-col text-xs text-text-secondary">
                        <span className="whitespace-nowrap" title={exactWhen(u.createdAt)}>
                          {localize('com_mindstone_users_created_at', {
                            0: when(u.createdAt) ?? '',
                          })}
                        </span>
                        <span className="whitespace-nowrap" title={exactWhen(u.lastLoginAt)}>
                          {u.lastLoginAt
                            ? localize('com_mindstone_users_last_sign_in', {
                                0: when(u.lastLoginAt) ?? '',
                              })
                            : localize('com_mindstone_users_never_signed_in')}
                        </span>
                        {teamsLinks.has(u.id) && (
                          <span className="whitespace-nowrap" data-testid="ms-user-teams-link">
                            <span title={exactWhen(teamsLinks.get(u.id) ?? null)}>
                              {localize('com_mindstone_users_teams_linked', {
                                0: when(teamsLinks.get(u.id) ?? null) ?? '',
                              })}
                            </span>{' '}
                            <button
                              type="button"
                              className="underline"
                              disabled={busy}
                              onClick={() => void revokeTeamsLink(u)}
                              data-testid="ms-user-teams-revoke"
                            >
                              {localize('com_mindstone_users_teams_revoke')}
                            </button>
                          </span>
                        )}
                      </p>
                    </div>
                    {!active && (
                      // At phone width the actions are a two-column grid, every one a cell (a lone last one spans
                      // the row), so Edit is the same width in every row; Delete has its own row, set apart. Wider,
                      // they are one row under the details, Delete at its end. Once the list is 50rem wide they move
                      // beside the details in a column of one width: 31rem holds the longest set (Edit, Reset
                      // password, Enable, Stop running work, Delete) on one line, so every account has one row of
                      // actions, Edit and Delete each at one x down the list, and the details keep the rest of the
                      // row (at least 17.5rem). A longer translation still wraps rather than overflowing (#178).
                      <div
                        className="grid w-full grid-cols-2 gap-2 sm:flex sm:flex-wrap sm:justify-start [@container(min-width:50rem)]:w-[31rem] [@container(min-width:50rem)]:shrink-0"
                        data-testid="ms-user-actions"
                      >
                        <button
                          type="button"
                          className={secondary}
                          disabled={busy}
                          onClick={() => startEdit(u)}
                        >
                          {localize('com_mindstone_users_edit')}
                        </button>
                        {!isSso(u) && (
                          <button
                            type="button"
                            className={secondary}
                            disabled={busy}
                            onClick={() => setMode({ kind: 'reset', id: u.id })}
                          >
                            {localize('com_mindstone_users_reset')}
                          </button>
                        )}
                        {!self &&
                          (u.status === 'disabled' ? (
                            <>
                              {/* For a disabled account, Enable is the next step (#178). */}
                              <button
                                type="button"
                                className={primary}
                                disabled={busy}
                                onClick={() => void enable(u)}
                              >
                                {localize('com_mindstone_users_enable')}
                              </button>
                              <button
                                type="button"
                                className={`${secondary}${lone}`}
                                disabled={busy}
                                onClick={() => void stopWork(u)}
                              >
                                {localize('com_mindstone_users_stop_work')}
                              </button>
                            </>
                          ) : (
                            !isOnlyAdmin(u) && (
                              <button
                                type="button"
                                className={`${secondary}${lone}`}
                                disabled={busy}
                                onClick={() => setMode({ kind: 'disable', id: u.id })}
                              >
                                {localize('com_mindstone_users_disable')}
                              </button>
                            )
                          ))}
                        {!self && !isOnlyAdmin(u) && (
                          <button
                            type="button"
                            className={`${destructive} col-span-2 mt-2 sm:col-span-1 sm:ml-auto sm:mt-0`}
                            disabled={busy}
                            onClick={() => setMode({ kind: 'delete', id: u.id })}
                            data-testid="ms-user-delete"
                          >
                            {localize('com_mindstone_users_delete')}
                          </button>
                        )}
                      </div>
                    )}
                  </div>
                  {(self || isOnlyAdmin(u)) && !active && (
                    <p className="text-pretty text-xs text-text-secondary">
                      {localize(
                        self
                          ? 'com_mindstone_users_self_note'
                          : 'com_mindstone_users_last_admin_note',
                      )}
                    </p>
                  )}

                  {mode.kind === 'edit' && active && (
                    <form
                      className="flex flex-col gap-3 rounded bg-surface-secondary p-3"
                      aria-label={localize('com_mindstone_users_edit_label', { 0: u.email })}
                      onSubmit={(e) => {
                        e.preventDefault();
                        void save(u);
                      }}
                    >
                      <AccountFields
                        value={form}
                        onChange={setForm}
                        disabledRole={roleLock(u, self)}
                      />
                      <div className={formButtons}>
                        <button type="submit" className={primary} disabled={busy}>
                          {localize('com_mindstone_users_save')}
                        </button>
                        <button type="button" className={secondary} onClick={close} disabled={busy}>
                          {localize('com_mindstone_users_cancel')}
                        </button>
                      </div>
                    </form>
                  )}

                  {mode.kind === 'reset' && active && (
                    <div className="flex flex-col gap-2 rounded bg-surface-secondary p-3">
                      <p className="text-pretty text-sm">
                        {localize('com_mindstone_users_reset_confirm', { 0: u.email })}
                      </p>
                      <div className={formButtons}>
                        <button
                          type="button"
                          className={primary}
                          disabled={busy}
                          onClick={() => void reset(u)}
                        >
                          {localize('com_mindstone_users_reset_go')}
                        </button>
                        <button type="button" className={secondary} onClick={close} disabled={busy}>
                          {localize('com_mindstone_users_cancel')}
                        </button>
                      </div>
                    </div>
                  )}

                  {mode.kind === 'disable' && active && (
                    <div className="flex flex-col gap-2 rounded bg-surface-secondary p-3">
                      <p className="text-pretty text-sm">
                        {localize('com_mindstone_users_disable_confirm', { 0: u.email })}
                      </p>
                      <div className={formButtons}>
                        <button
                          type="button"
                          className={danger}
                          disabled={busy}
                          onClick={() => void disable(u)}
                        >
                          {localize('com_mindstone_users_disable_go')}
                        </button>
                        <button type="button" className={secondary} onClick={close} disabled={busy}>
                          {localize('com_mindstone_users_cancel')}
                        </button>
                      </div>
                    </div>
                  )}

                  {mode.kind === 'delete' && active && (
                    <form
                      className="flex flex-col gap-2 rounded bg-surface-secondary p-3"
                      aria-label={localize('com_mindstone_users_delete_label', { 0: u.email })}
                      onSubmit={(e) => {
                        e.preventDefault();
                        void remove(u);
                      }}
                    >
                      <p className="text-pretty text-sm">
                        {localize('com_mindstone_users_delete_confirm', { 0: u.email })}
                      </p>
                      <label className="flex flex-col gap-1 text-sm">
                        {localize('com_mindstone_users_delete_type', { 0: u.email })}
                        <input
                          className={input}
                          value={confirmText}
                          autoComplete="off"
                          onChange={(e) => setConfirmText(e.target.value)}
                        />
                      </label>
                      <div className={formButtons}>
                        <button
                          type="submit"
                          className={danger}
                          disabled={
                            busy || confirmText.trim().toLowerCase() !== u.email.toLowerCase()
                          }
                        >
                          {localize('com_mindstone_users_delete_go')}
                        </button>
                        <button type="button" className={secondary} onClick={close} disabled={busy}>
                          {localize('com_mindstone_users_cancel')}
                        </button>
                      </div>
                    </form>
                  )}
                </li>
              );
            })}
          </ul>
          {items && items.length < total && (
            <button
              type="button"
              className={`${secondary} mt-3`}
              disabled={busy}
              onClick={() => void load(query, items.length + PAGE)}
            >
              {localize('com_mindstone_users_more')}
            </button>
          )}
        </section>

        <section className={card} aria-labelledby="ms-users-audit">
          <h2 id="ms-users-audit" className="mb-2 text-lg font-medium">
            {localize('com_mindstone_users_audit_title')}
          </h2>
          {audit.length === 0 ? (
            <p className="text-sm text-text-secondary">
              {localize('com_mindstone_users_audit_none')}
            </p>
          ) : (
            <ul className="flex flex-col gap-1 text-sm" data-testid="ms-users-audit">
              {audit.map((entry) => (
                <li key={entry.id} className="break-words">
                  <time
                    className="text-text-secondary"
                    dateTime={entry.at}
                    title={exactWhen(entry.at)}
                  >
                    {when(entry.at)}
                  </time>{' '}
                  {breakEmailsIn(
                    localize(auditLabel(entry), {
                      0: entry.actor,
                      1: entry.target,
                    }),
                  )}
                </li>
              ))}
            </ul>
          )}
          {auditCursor != null && (
            <button type="button" className={`${secondary} mt-3`} onClick={() => void loadOlder()}>
              {localize('com_mindstone_users_audit_older')}
            </button>
          )}
        </section>
      </div>
    </div>
  );
}
