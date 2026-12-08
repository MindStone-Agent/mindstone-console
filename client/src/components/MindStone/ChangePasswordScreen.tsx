/**
 * MindStone Console #160: after signing in with a temporary password, the person sees only this screen
 * until they choose their own. The server refuses everything else meanwhile (403
 * password_change_required), so this is the way through, not a courtesy.
 */
import { useId, useState } from 'react';
import { request } from 'librechat-data-provider';
import { useAuthContext, useLocalize } from '~/hooks';
import openApp from './openApp';

const input =
  'w-full rounded border border-border-medium bg-surface-primary px-2 py-1.5 text-sm text-text-primary';

function errorText(error: unknown): string | undefined {
  const data = (error as { response?: { data?: { message?: unknown } } })?.response?.data;
  return typeof data?.message === 'string' ? data.message : undefined;
}

export default function ChangePasswordScreen() {
  const localize = useLocalize();
  const { user, logout } = useAuthContext();
  const id = useId();
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [again, setAgain] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async () => {
    if (next !== again) {
      setError(localize('com_mindstone_pw_mismatch'));
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await request.post('/api/user/password', { currentPassword: current, newPassword: next });
      /** The server ended every session and set a fresh one in its cookie; a full load picks it up. */
      openApp();
    } catch (err) {
      setError(errorText(err) ?? localize('com_mindstone_pw_failed'));
      setBusy(false);
    }
  };

  const field = (
    key: string,
    label: string,
    value: string,
    set: (v: string) => void,
    auto: string,
  ) => (
    <label className="flex flex-col gap-1 text-sm" htmlFor={`${id}-${key}`}>
      {label}
      <input
        id={`${id}-${key}`}
        type="password"
        className={input}
        value={value}
        autoComplete={auto}
        onChange={(e) => set(e.target.value)}
        required
      />
    </label>
  );

  return (
    <main
      className="flex min-h-[100dvh] items-start justify-center overflow-y-auto bg-surface-primary-alt px-4 py-10 text-text-primary"
      data-testid="ms-change-password"
    >
      <form
        className="flex w-full max-w-sm flex-col gap-4 rounded-xl border border-border-medium bg-surface-primary p-5"
        aria-labelledby={`${id}-title`}
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        <h1 id={`${id}-title`} className="text-xl font-semibold">
          {localize('com_mindstone_pw_title')}
        </h1>
        <p className="text-sm text-text-secondary">
          {localize('com_mindstone_pw_intro', { 0: user?.email ?? '' })}
        </p>
        {field(
          'current',
          localize('com_mindstone_pw_current'),
          current,
          setCurrent,
          'current-password',
        )}
        {field('new', localize('com_mindstone_pw_new'), next, setNext, 'new-password')}
        {field('again', localize('com_mindstone_pw_confirm'), again, setAgain, 'new-password')}
        {error && (
          <p role="alert" className="text-sm text-status-error">
            {error}
          </p>
        )}
        <div className="flex flex-wrap items-center justify-between gap-2">
          <button
            type="submit"
            className="rounded bg-surface-submit px-4 py-1.5 text-sm text-white hover:bg-surface-submit-hover disabled:opacity-50"
            disabled={busy}
          >
            {localize('com_mindstone_pw_submit')}
          </button>
          <button
            type="button"
            className="text-sm text-link underline hover:text-link-hover"
            onClick={() => logout('/login?redirect=false')}
          >
            {localize('com_mindstone_pw_sign_out')}
          </button>
        </div>
      </form>
    </main>
  );
}
