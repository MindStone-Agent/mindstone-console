/**
 * Themed radios for the MindStone pages (#178), in place of the browser's own (blue, and a bright white disc in
 * dark mode). Both keep the chosen one visible, with a ring and an inner dot and, between them, the surface the
 * radio sits on: the card's for a live radio, the locked group's for a locked one. themeContrast.spec checks every
 * color the live radio uses on every surface.
 */
const base =
  'size-4 shrink-0 appearance-none rounded-full border-2 bg-transparent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring-primary focus-visible:ring-offset-2 focus-visible:ring-offset-surface-primary';

/** Unchosen ring `border-heavy` (3:1 or more), chosen ring and dot `text-primary` (4.5:1 or more). */
const colors = 'border-border-heavy checked:border-text-primary checked:bg-text-primary';

/** A radio that can be picked, on a card (`surface-primary`). */
export const radio = `${base} ${colors} cursor-pointer checked:shadow-[inset_0_0_0_2px_rgb(var(--surface-primary))]`;

/**
 * A radio in a locked group (`surface-secondary`): the live radio at half strength, the standard disabled look, the
 * same in every theme. WCAG 1.4.3 and 1.4.11 exempt an inactive control from contrast; the group says why it is
 * locked, and the chosen mode also says so in words at full strength.
 */
export const radioLocked = `${base} ${colors} cursor-not-allowed opacity-50 checked:shadow-[inset_0_0_0_2px_rgb(var(--surface-secondary))]`;
