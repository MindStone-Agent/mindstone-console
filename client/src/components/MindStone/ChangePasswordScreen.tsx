/**
 * MindStone Console #160: after signing in with a temporary password, the person sees only this screen
 * until they choose their own. The server refuses everything else meanwhile (403
 * password_change_required), so this is the way through, not a courtesy.
 */
import { useAuthContext, useLocalize } from '~/hooks';
import ChangePasswordForm from './ChangePasswordForm';

export default function ChangePasswordScreen() {
  const localize = useLocalize();
  const { user, logout } = useAuthContext();

  return (
    <main
      className="flex min-h-[100dvh] items-start justify-center overflow-y-auto bg-surface-primary-alt px-4 py-10 text-text-primary"
      data-testid="ms-change-password"
    >
      <ChangePasswordForm
        className="flex w-full max-w-sm flex-col gap-4 rounded-xl border border-border-medium bg-surface-primary p-5"
        heading={<h1 className="text-xl font-semibold">{localize('com_mindstone_pw_title')}</h1>}
        intro={
          <p className="text-sm text-text-secondary">
            {localize('com_mindstone_pw_intro', { 0: user?.email ?? '' })}
          </p>
        }
        extra={
          <button
            type="button"
            className="text-sm text-link underline hover:text-link-hover"
            onClick={() => logout('/login?redirect=false')}
          >
            {localize('com_mindstone_pw_sign_out')}
          </button>
        }
      />
    </main>
  );
}
