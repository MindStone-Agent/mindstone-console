/**
 * What chat attachments are, next to every list of them (console #153): files attached to chat
 * messages, sent with the message they were attached to, and not added to the knowledge base
 * (fileSearch is off in mindstone/librechat.yaml). It says no more than that on purpose: what the
 * agent gets from a file depends on its type and the model (text is extracted into the message, which
 * an Admin's later chats can recall; images reach a model that can see them; other files aren't read
 * yet), so no single sentence about reuse is true for every file and role. The second line differs by role. An Admin is pointed to the knowledge base, which the agent uses in all the Admin's chats. A
 * User's chats don't use the knowledge base (the gateway gives non-owner turns no recall), so a User
 * is told how to reuse a file instead, except in the side panel, where the click-to-attach line says it.
 */
import { useContext } from 'react';
import { useMediaQuery } from '@librechat/client';
import { Link, useLocation } from 'react-router-dom';
import { SystemRoles } from 'librechat-data-provider';
import useSidebarToggle from '~/hooks/Nav/useSidebarToggle';
import { CloseSettingsContext } from './closeSettings';
import { useAuthContext, useLocalize } from '~/hooks';
import { cn } from '~/utils';

export default function ChatAttachmentsScope({
  clickToAttach = false,
  onNavigate,
  className,
}: {
  /** The side panel attaches a file to the current chat when its row is clicked; say so there. */
  clickToAttach?: boolean;
  /** Called when the knowledge base link is followed, so a dialog showing this can close. Settings closes itself through CloseSettingsContext. */
  onNavigate?: () => void;
  className?: string;
}) {
  const localize = useLocalize();
  const { user } = useAuthContext();
  const isAdmin = user?.role === SystemRoles.ADMIN;
  const closeSettings = useContext(CloseSettingsContext);
  // Opened from the knowledge base page itself, a link to that page would go nowhere.
  const onKbPage = useLocation().pathname.replace(/\/+$/, '') === '/mindstone/documents';
  // On a phone the sidebar drawer (which holds the side panel, and Settings' way in) covers the page.
  const isSmallScreen = useMediaQuery('(max-width: 768px)');
  const { setSidebarOpen } = useSidebarToggle();
  const followLink = () => {
    onNavigate?.();
    closeSettings?.();
    if (isSmallScreen) setSidebarOpen(false);
  };
  return (
    <div
      className={cn('flex flex-col gap-1 text-sm text-text-secondary', className)}
      data-testid="ms-chat-attachments-scope"
    >
      <p>
        {localize('com_mindstone_chat_attachments_scope')}
        {isAdmin && <> {localize('com_mindstone_chat_attachments_not_kb')}</>}
        {clickToAttach && <> {localize('com_mindstone_chat_attachments_reuse')}</>}
      </p>
      {isAdmin ? (
        <p data-testid="ms-chat-attachments-kb">
          {localize('com_mindstone_chat_attachments_kb_admin')}
          {!onKbPage && (
            <>
              {' '}
              <Link
                to="/mindstone/documents"
                onClick={followLink}
                className="text-link underline hover:text-link-hover"
              >
                {localize('com_mindstone_chat_attachments_kb_link')}
              </Link>
            </>
          )}
        </p>
      ) : (
        // In the side panel the click-to-attach line already says how to reuse a file.
        !clickToAttach && (
          <p data-testid="ms-chat-attachments-kb">
            {localize('com_mindstone_chat_attachments_kb_user')}
          </p>
        )
      )}
    </div>
  );
}
