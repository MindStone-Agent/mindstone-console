import { Navigate } from 'react-router-dom';
import { SystemRoles } from 'librechat-data-provider';
import type { ReactNode } from 'react';
import { useAuthContext } from '~/hooks';

/**
 * The MindStone pages are for admins: the rail and the account menu show them
 * only to an admin, and every server route they call enforces it. A signed-in
 * user who opens one by its address goes to a new chat, instead of a page whose
 * forms they can't use and whose 403s read as "could not reach the gateway".
 */
export default function MindStoneAdminRoute({ children }: { children: ReactNode }) {
  const { user } = useAuthContext();
  if (!user) {
    return null;
  }
  if (user.role !== SystemRoles.ADMIN) {
    return <Navigate to="/c/new" replace={true} />;
  }
  return <>{children}</>;
}
