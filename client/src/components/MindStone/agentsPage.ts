import { MINDSTONE_PAGES } from './MindStoneSection';

/** Where the Agents page lives (MindStone-Agent #534). */
export const AGENTS_PAGE = '/mindstone/agents';

/**
 * The Agents page's address once the MindStone section lists it, else undefined. The Models page
 * and the raw config editor link to it only then, so a Console without the page shows no dead link.
 */
export function agentsPageLink(pages: ReadonlyArray<{ to: string }> = MINDSTONE_PAGES) {
  return pages.some((page) => page.to === AGENTS_PAGE) ? AGENTS_PAGE : undefined;
}
