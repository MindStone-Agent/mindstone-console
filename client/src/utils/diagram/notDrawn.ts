/** Why a diagram is shown as its source text instead of drawn. */
export type DiagramNotDrawnReason = 'too-large' | 'too-many-sources' | 'renderer-unavailable';

const MESSAGES: Record<DiagramNotDrawnReason, string> = {
  'too-large': 'This diagram is too large to draw.',
  'too-many-sources': 'This diagram names too many images or styles to check.',
  'renderer-unavailable': "The diagram renderer didn't start.",
};

/**
 * A diagram the chat shows as its source with a one-line reason, at once and with no retry: its
 * text or SVG is too long, it names more sources than the check reads, or the frame that would
 * render it never reported ready. The reason is decided without asking again, so it isn't retried.
 */
export class DiagramNotDrawnError extends Error {
  readonly reason: DiagramNotDrawnReason;

  constructor(reason: DiagramNotDrawnReason) {
    super(MESSAGES[reason]);
    this.name = 'DiagramNotDrawnError';
    this.reason = reason;
  }
}

export const isDiagramNotDrawnError = (error: unknown): error is DiagramNotDrawnError =>
  error instanceof DiagramNotDrawnError;
