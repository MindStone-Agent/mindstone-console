/**
 * What chat attachments are, next to every list of them (console #153): files attached to chat
 * messages, each used only in its own chat. They aren't indexed (fileSearch is off in
 * mindstone/librechat.yaml), so the agent can't use them anywhere else. The second line differs by
 * role. An Admin is pointed to the knowledge base, which the agent uses in all the Admin's chats. A
 * User's chats don't use the knowledge base (the gateway gives non-owner turns no recall), so a User
 * is told how to reuse a file instead, except in the side panel, where the click-to-attach line says it.
 */
import { Link } from 'react-router-dom';
import { SystemRoles } from 'librechat-data-provider';
import { useAuthContext, useLocalize } from '~/hooks';
import { cn } from '~/utils';

export default function ChatAttachmentsScope({
  clickToAttach = false,
  onNavigate,
  className,
}: {
  /** The side panel attaches a file to the current chat when its row is clicked; say so there. */
  clickToAttach?: boolean;
  /** Called when the knowledge base link is followed, so a dialog showing this can close. */
  onNavigate?: () => void;
  className?: string;
}) {
  const localize = useLocalize();
  const { user } = useAuthContext();
  const isAdmin = user?.role === SystemRoles.ADMIN;
  return (
    <div
      className={cn('flex flex-col gap-1 text-sm text-text-secondary', className)}
      data-testid="ms-chat-attachments-scope"
    >
      <p>
        {localize('com_mindstone_chat_attachments_scope')}
        {clickToAttach && <> {localize('com_mindstone_chat_attachments_reuse')}</>}
      </p>
      {isAdmin ? (
        <p data-testid="ms-chat-attachments-kb">
          {localize('com_mindstone_chat_attachments_kb_admin')}{' '}
          <Link
            to="/mindstone/documents"
            onClick={onNavigate}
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
