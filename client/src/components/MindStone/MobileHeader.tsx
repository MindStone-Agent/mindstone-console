/**
 * The MindStone pages' top bar on a phone (punch list #7): the same sidebar
 * toggle and new-chat button the chat view's header has, so a page that fills
 * the screen still has a way back to the chats. Hidden from md up, where the
 * sidebar rail is always there.
 */
import { NewChat, OpenSidebar } from '~/components/Chat/Menus';
import { useLocalize } from '~/hooks';

export default function MindStoneMobileHeader() {
  const localize = useLocalize();
  return (
    <div
      className="flex h-[52px] flex-shrink-0 items-center gap-2 bg-presentation p-2 font-semibold text-text-primary md:hidden"
      data-testid="mindstone-mobile-header"
    >
      <OpenSidebar testId="mindstone-open-sidebar-button" />
      <span className="min-w-0 flex-1 truncate">{localize('com_mindstone_nav')}</span>
      <NewChat />
    </div>
  );
}
