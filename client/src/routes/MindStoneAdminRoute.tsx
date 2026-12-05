import { useEffect } from 'react';
import { Link } from 'react-router-dom';
import { SystemRoles } from 'librechat-data-provider';
import type { ReactNode } from 'react';
import MindStoneMobileHeader from '~/components/MindStone/MobileHeader';
import { useAuthContext, useLocalize } from '~/hooks';
import { useGetStartupConfig } from '~/data-provider';
import { getAppTitle } from '~/utils';

/** The tab reads the deployment's name on a MindStone page too, not a chat's title or the build's. */
function useAppTitle() {
  const { data: startupConfig } = useGetStartupConfig();
  const appTitle = startupConfig?.appTitle;
  useEffect(() => {
    document.title = appTitle || getAppTitle();
  }, [appTitle]);
}

/** What a signed-in user who isn't an admin sees at a MindStone address, with a way back. */
function AdminsOnly() {
  const localize = useLocalize();
  return (
    <main
      className="flex h-full items-center justify-center p-6 text-text-primary"
      data-testid="mindstone-admins-only"
    >
      <div className="flex max-w-md flex-col items-center gap-3 text-center">
        <h1 className="text-xl font-semibold">{localize('com_mindstone_admins_only_title')}</h1>
        <p className="text-sm text-text-secondary">{localize('com_mindstone_admins_only_body')}</p>
        <Link
          to="/c/new"
          className="rounded-lg bg-surface-submit px-4 py-2 text-sm font-medium text-white hover:bg-surface-submit-hover"
        >
          {localize('com_mindstone_admins_only_back')}
        </Link>
      </div>
    </main>
  );
}

/**
 * The MindStone pages are for admins: the rail and the account menu show them
 * only to an admin, and every server route they call enforces it. A signed-in
 * user who opens one by its address (a shared link, say) is told so, with a
 * link back to chat, instead of a page whose forms they can't use and whose
 * 403s read as "could not reach the gateway". This is display only: the
 * server refuses the page's requests either way.
 */
export default function MindStoneAdminRoute({ children }: { children: ReactNode }) {
  const { user } = useAuthContext();
  useAppTitle();
  if (!user) {
    return null;
  }
  /** The phone's top bar (punch list #7) sits above the page, which keeps its own scroll. */
  return (
    <div className="flex h-full flex-col">
      <MindStoneMobileHeader />
      <div className="min-h-0 flex-1">
        {user.role === SystemRoles.ADMIN ? children : <AdminsOnly />}
      </div>
    </div>
  );
}
