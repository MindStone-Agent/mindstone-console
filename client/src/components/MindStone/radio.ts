/**
 * Themed radios for the MindStone pages (#178), in place of the browser's own (blue, and a bright white disc in
 * dark mode). Both keep the chosen one visible, with a ring and an inner dot and the card's own surface between
 * them; themeContrast.spec checks every colour used here on every surface.
 */
const base =
  'size-4 shrink-0 appearance-none rounded-full border-2 bg-transparent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring-primary focus-visible:ring-offset-2 focus-visible:ring-offset-surface-primary checked:shadow-[inset_0_0_0_2px_rgb(var(--surface-primary))]';

/** A radio that can be picked: unchosen ring `border-heavy` (3:1 or more), chosen ring and dot `text-primary` (4.5:1 or more). */
export const radio = `${base} cursor-pointer border-border-heavy checked:border-text-primary checked:bg-text-primary`;

/**
 * A radio in a locked group: a neutral ring and dot in `text-tertiary` (4.5:1 or more, still showing which one is
 * chosen), so it doesn't look like a radio that can be picked; the group says why it is locked.
 */
export const radioLocked = `${base} cursor-not-allowed border-text-tertiary checked:border-text-tertiary checked:bg-text-tertiary`;
