/**
 * MindStone > Users (console #160): an Admin makes and manages every account. There is no sign-up page;
 * multi-user is an enterprise feature. Admins manage MindStone; Users chat with the agent.
 *
 * The server holds every rule (not yourself, never the last Admin, sessions end, the audit log); this
 * page says them before an action and shows the server's words when one is refused.
 */
import { useCallback, useEffect, useId, useState } from 'react';
import { request } from 'librechat-data-provider';
import type { ReactNode } from 'react';
import type { TranslationKeys } from '~/hooks';
import { useAuthContext, useLocalize } from '~/hooks';

const BASE = '/api/mindstone-users';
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

const when = (iso: string | null) => (iso ? new Date(iso).toLocaleString() : null);

/**
 * An email that may wrap only after its "@" or before a "." (#169): the text with a <wbr> at each
 * of those points. The line still breaks elsewhere only when one piece is wider than the column.
 */
export function breakableEmail(email: string): ReactNode[] {
  return email
    .split(/(?<=@)|(?=\.)/)
    .flatMap((part, i) => (i === 0 ? [part] : [<wbr key={i} />, part]));
}

const card = 'rounded-xl border border-border-medium bg-surface-primary p-4';
const input =
  'w-full rounded border border-border-medium bg-surface-primary px-2 py-1 text-sm text-text-primary';
const primary =
  'rounded bg-surface-submit px-3 py-1 text-sm text-white hover:bg-surface-submit-hover disabled:opacity-50';
const secondary =
  'rounded border border-accent-primary px-3 py-1 text-sm text-accent-primary hover:bg-surface-hover disabled:opacity-50';
const danger = 'rounded bg-red-600 px-3 py-1 text-sm text-white disabled:opacity-50';

/** A temporary password, shown once with a copy button. */
function OneTimePassword({ email, password }: { email: string; password: string }) {
  const localize = useLocalize();
  const [copied, setCopied] = useState(false);
  return (
    <div
      className="flex flex-col gap-2 rounded border border-border-medium bg-surface-secondary p-3"
      data-testid="ms-users-temp-password"
    >
      <p className="text-sm">{localize('com_mindstone_users_temp_shown_once', { 0: email })}</p>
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
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const [shown, setShown] = useState<{ email: string; password: string } | null>(null);
  const [form, setForm] = useState<Fields>({ name: '', email: '', username: '', role: 'USER' });
  const [typedPassword, setTypedPassword] = useState(false);
  const [password, setPassword] = useState('');
  const [confirmText, setConfirmText] = useState('');
  const searchId = useId();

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
    [localize],
  );

  useEffect(() => {
    const timer = setTimeout(() => void load(query), query ? 250 : 0);
    return () => clearTimeout(timer);
  }, [load, query]);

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
    setMessage(null);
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
    setBusy(false);
  };

  const startCreate = () => {
    setForm({ name: '', email: '', username: '', role: 'USER' });
    setShown(null);
    setMessage(null);
    setMode({ kind: 'create' });
  };

  const startEdit = (u: UserItem) => {
    setForm({ name: u.name, email: u.email, username: u.username, role: u.role });
    setShown(null);
    setMessage(null);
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
        <p className="text-sm text-text-secondary" data-testid="ms-users-intro">
          {localize('com_mindstone_users_intro')}
        </p>

        {message && (
          <p role="status" className={message.ok ? 'text-status-success' : 'text-status-error'}>
            {message.text}
          </p>
        )}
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
                <input
                  type="radio"
                  name="ms-users-password"
                  checked={!typedPassword}
                  onChange={() => setTypedPassword(false)}
                />
                <span>{localize('com_mindstone_users_password_temp')}</span>
              </label>
              <label className="flex items-start gap-2">
                <input
                  type="radio"
                  name="ms-users-password"
                  checked={typedPassword}
                  onChange={() => setTypedPassword(true)}
                />
                <span>{localize('com_mindstone_users_password_typed')}</span>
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
            <div className="flex gap-2">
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
          <div className="mb-3 flex flex-wrap items-end justify-between gap-2">
            <h2 id="ms-users-list" className="text-lg font-medium">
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
          <ul className="flex flex-col divide-y divide-border-light" data-testid="ms-users-list">
            {items?.map((u) => {
              const self = u.id === myId;
              const active = mode.kind !== 'none' && 'id' in mode && mode.id === u.id;
              return (
                <li
                  key={u.id}
                  className="flex flex-col gap-2 py-3"
                  data-testid={`ms-user-${u.email}`}
                >
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div className="min-w-0">
                      <p className="break-words font-medium">
                        {u.name}{' '}
                        {self && (
                          <span className="text-xs font-normal text-text-secondary">
                            {localize('com_mindstone_users_you')}
                          </span>
                        )}
                      </p>
                      <p className="flex flex-col break-words text-sm text-text-secondary sm:block">
                        {/* The email may wrap, but only at "@" or "."; a username is never broken. At phone
                            width each is on its own line, so no separator hangs at a line's end (#169). */}
                        <span>{breakableEmail(u.email)}</span>
                        <span className="hidden sm:inline" aria-hidden="true">
                          {' · '}
                        </span>
                        <span
                          className="inline-block max-w-full truncate align-bottom"
                          title={u.username}
                          data-testid="ms-user-username"
                        >
                          {u.username}
                        </span>
                      </p>
                      <p className="text-xs text-text-secondary">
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
                      {/* Each fact stays on one line, so a time is never left alone; at phone width each
                          fact gets its own line (#169). */}
                      <p className="flex flex-col text-xs text-text-secondary sm:block">
                        <span className="whitespace-nowrap">
                          {localize('com_mindstone_users_created_at', {
                            0: when(u.createdAt) ?? '',
                          })}
                        </span>
                        <span className="hidden sm:inline" aria-hidden="true">
                          {' · '}
                        </span>
                        <span className="whitespace-nowrap">
                          {u.lastLoginAt
                            ? localize('com_mindstone_users_last_sign_in', {
                                0: when(u.lastLoginAt) ?? '',
                              })
                            : localize('com_mindstone_users_never_signed_in')}
                        </span>
                      </p>
                    </div>
                    {!active && (
                      // At phone width the actions are a two-column grid, so they wrap as a group and
                      // Delete never sits alone on a line of its own (#169).
                      <div
                        className="grid w-full grid-cols-2 gap-2 sm:flex sm:w-auto sm:flex-wrap"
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
                              <button
                                type="button"
                                className={secondary}
                                disabled={busy}
                                onClick={() => void enable(u)}
                              >
                                {localize('com_mindstone_users_enable')}
                              </button>
                              <button
                                type="button"
                                className={secondary}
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
                                className={secondary}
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
                            className={secondary}
                            disabled={busy}
                            onClick={() => setMode({ kind: 'delete', id: u.id })}
                          >
                            {localize('com_mindstone_users_delete')}
                          </button>
                        )}
                      </div>
                    )}
                  </div>
                  {(self || isOnlyAdmin(u)) && !active && (
                    <p className="text-xs text-text-secondary">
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
                      <div className="flex gap-2">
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
                      <p className="text-sm">
                        {localize('com_mindstone_users_reset_confirm', { 0: u.email })}
                      </p>
                      <div className="flex gap-2">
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
                      <p className="text-sm">
                        {localize('com_mindstone_users_disable_confirm', { 0: u.email })}
                      </p>
                      <div className="flex gap-2">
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
                      <p className="text-sm">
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
                      <div className="flex gap-2">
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
                  <span className="text-text-secondary">{when(entry.at)}</span>{' '}
                  {localize(auditLabel(entry), {
                    0: entry.actor,
                    1: entry.target,
                  })}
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
