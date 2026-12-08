/**
 * What chat attachments are, next to every list of them (console #153): files attached to chat
 * messages, sent with the message they were attached to, and not added to the knowledge base
 * (fileSearch is off in mindstone/librechat.yaml). It says no more than that on purpose: for an
 * Admin, a text file's extracted text is part of that message, which the gateway's transcript index
 * keeps and later chats can recall, so "used only in that chat" would be false; and the gateway
 * can't yet read a non-text file it's sent. The second line differs by role. An Admin is pointed to the knowledge base, which the agent uses in all the Admin's chats. A
 * User's chats don't use the knowledge base (the gateway gives non-owner turns no recall), so a User
 * is told how to reuse a file instead, except in the side panel, where the click-to-attach line says it.
 */
import { useContext } from 'react';
import { Link } from 'react-router-dom';
import { SystemRoles } from 'librechat-data-provider';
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
  const followLink = () => {
    onNavigate?.();
    closeSettings?.();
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
          {localize('com_mindstone_chat_attachments_kb_admin')}{' '}
          <Link
            to="/mindstone/documents"
            onClick={followLink}
            className="text-link underline hover:text-link-hover"
          >
            {localize('com_mindstone_chat_attachments_kb_link')}
          </Link>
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
