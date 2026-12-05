/**
 * Starter prompts on the welcome screen (punch list #18): a few chips that show
 * what the agent can do (memory, a skill, writing, and for an admin, whose chats
 * get the allowed web tools, a search). A chip puts its text in the composer
 * for the person to finish or send; nothing is sent until they do. When the
 * conversation's model spec brings its own starters, those show instead.
 */
import { useCallback } from 'react';
import { SystemRoles } from 'librechat-data-provider';
import type { TranslationKeys } from '~/hooks';
import { useConversationStarterList } from '~/components/Chat/Input/ConversationStarters';
import { useAuthContext } from '~/hooks/AuthContext';
import { useChatFormContext } from '~/Providers';
import { mainTextareaId } from '~/common';
import { useLocalize } from '~/hooks';

type Starter = { label: TranslationKeys; text: TranslationKeys; adminOnly?: boolean };

export const STARTERS: Starter[] = [
  {
    label: 'com_mindstone_starter_memory_label',
    text: 'com_mindstone_starter_memory',
  },
  {
    label: 'com_mindstone_starter_notes_label',
    text: 'com_mindstone_starter_notes',
  },
  {
    label: 'com_mindstone_starter_email_label',
    text: 'com_mindstone_starter_email',
  },
  {
    label: 'com_mindstone_starter_search_label',
    text: 'com_mindstone_starter_search',
    adminOnly: true,
  },
];

export default function MindStoneStarterPrompts() {
  const localize = useLocalize();
  const { user } = useAuthContext();
  const { setValue } = useChatFormContext();
  const isAdmin = user?.role === SystemRoles.ADMIN;
  /** A model spec (or agent) with its own starters shows those instead: one set, not two. */
  const ownStarters = useConversationStarterList();

  const fill = useCallback(
    (text: string) => {
      setValue('text', text, { shouldDirty: true });
      /** After the composer renders the text: focus it with the cursor at the end, ready to finish. */
      requestAnimationFrame(() => {
        const textarea = document.getElementById(mainTextareaId);
        if (!(textarea instanceof HTMLTextAreaElement)) {
          return;
        }
        textarea.focus();
        textarea.setSelectionRange(textarea.value.length, textarea.value.length);
      });
    },
    [setValue],
  );

  if (!user || ownStarters.length > 0) {
    return null;
  }

  return (
    <div
      className="mb-4 mt-2 flex w-full flex-wrap items-stretch justify-center gap-2 px-4"
      role="group"
      aria-label={localize('com_mindstone_starters')}
      data-testid="mindstone-starters"
    >
      {STARTERS.filter((starter) => isAdmin || !starter.adminOnly).map((starter, index) => (
        <button
          key={starter.label}
          type="button"
          onClick={() => fill(localize(starter.text))}
          style={{ animationDelay: `${index * 75}ms`, animationFillMode: 'backwards' }}
          className="flex max-w-[16rem] cursor-pointer items-center justify-center rounded-2xl border border-border-medium bg-surface-secondary px-4 py-2.5 text-center text-sm text-text-secondary shadow-sm transition-colors duration-200 fade-in hover:border-border-heavy hover:bg-surface-tertiary hover:text-text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring-primary"
        >
          <span className="line-clamp-2 text-balance break-words">{localize(starter.label)}</span>
        </button>
      ))}
    </div>
  );
}
