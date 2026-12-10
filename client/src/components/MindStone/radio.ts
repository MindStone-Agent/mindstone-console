/**
 * A themed radio for the MindStone pages (#178), in place of the browser's own (blue, and a bright white disc in
 * dark mode). Unchosen: a ring in the control-border colour (`border-heavy`, 3:1 or more on every surface). Chosen:
 * the ring and an inner dot in the text colour (`text-primary`, 4.5:1 or more on every surface), with the card's
 * own surface between them; themeContrast.spec checks both colours on every surface. It looks the same disabled,
 * so the chosen option stays visible while a card is locked; the card says why it is locked.
 */
export const radio =
  'size-4 shrink-0 cursor-pointer appearance-none rounded-full border-2 border-border-heavy bg-transparent checked:border-text-primary checked:bg-text-primary checked:shadow-[inset_0_0_0_2px_rgb(var(--surface-primary))] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring-primary focus-visible:ring-offset-2 disabled:cursor-not-allowed';
