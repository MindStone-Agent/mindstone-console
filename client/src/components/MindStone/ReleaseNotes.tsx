/**
 * A release's notes as formatted text (console #173). The notes come from GitHub through the
 * gateway, so they are untrusted:
 * - raw HTML is dropped (`skipHtml`), never rendered;
 * - images are dropped, so nothing is loaded from outside;
 * - a link is a link only when it is `https://`, and opens in a new tab with
 *   `rel="noopener noreferrer"`; any other link (`javascript:`, `http:`, relative) is plain text.
 * Headings render as small section labels, so "### Changed" doesn't look like a page title.
 * Line breaks inside a paragraph are kept, as GitHub shows them, so plain-text notes read as written. In a
 * list item that isn't a paragraph (a tight list), a line break folds into a space, as Markdown does.
 */
import { useCallback, useEffect, useId, useRef, useState } from 'react';
import remarkGfm from 'remark-gfm';
import ReactMarkdown from 'react-markdown';
import type { Components } from 'react-markdown';
import ScrollCue from '~/components/Nav/Settings/ScrollCue';
import { useLocalize } from '~/hooks';

const HTTPS = /^https:\/\//i;

/** An inline code span: one box that moves whole, wrapping inside only when wider than the line. */
export const INLINE_CODE =
  'inline-block max-w-full rounded bg-surface-tertiary px-1 align-baseline font-mono text-[0.95em] [overflow-wrap:anywhere]';

/**
 * A path in code may break after each "/" (#178), so a long one wraps between its parts rather than inside
 * a word ("fil" / "e"); overflow-wrap still breaks a part that is wider than the line by itself.
 */
export function breakAfterSlashes(children: React.ReactNode): React.ReactNode {
  if (typeof children !== 'string' || !children.includes('/')) return children;
  return children
    .split(/(?<=\/)/)
    .flatMap((part, i) => (i === 0 ? [part] : [<wbr key={i} />, part]));
}

function Heading({ children }: { children?: React.ReactNode }) {
  return <h4 className="mt-3 text-xs font-semibold text-text-primary first:mt-0">{children}</h4>;
}

const components: Components = {
  h1: ({ node: _n, children }) => <Heading>{children}</Heading>,
  h2: ({ node: _n, children }) => <Heading>{children}</Heading>,
  h3: ({ node: _n, children }) => <Heading>{children}</Heading>,
  h4: ({ node: _n, children }) => <Heading>{children}</Heading>,
  h5: ({ node: _n, children }) => <Heading>{children}</Heading>,
  h6: ({ node: _n, children }) => <Heading>{children}</Heading>,
  p: ({ node: _n, children }) => <p className="mt-2 whitespace-pre-line first:mt-0">{children}</p>,
  ul: ({ node: _n, children }) => <ul className="mt-1 list-disc space-y-1 pl-5">{children}</ul>,
  ol: ({ node: _n, children }) => <ol className="mt-1 list-decimal space-y-1 pl-5">{children}</ol>,
  // No pre-line on list items: react-markdown puts a newline between an item's block children, and
  // pre-line would show each one as a blank line in a nested or loose list.
  li: ({ node: _n, children }) => <li>{children}</li>,
  // An inline code span is one box (#178): one that fits on a line moves to the next line whole instead
  // of splitting into two pills, and one wider than the line wraps inside its own box, so it never
  // overflows at phone width. No length threshold: what fits is decided by the line itself.
  code: ({ node: _n, children }) => (
    <code className={INLINE_CODE}>{breakAfterSlashes(children)}</code>
  ),
  // A code block keeps its own lines: `[&_code]` undoes the inline span's box for the code inside.
  pre: ({ node: _n, children }) => (
    <pre className="mt-2 overflow-auto whitespace-pre-wrap break-words rounded bg-surface-tertiary p-2 [&_code]:inline [&_code]:max-w-none [&_code]:bg-transparent [&_code]:p-0">
      {children}
    </pre>
  ),
  table: ({ node: _n, children }) => (
    <div className="mt-2 overflow-x-auto">
      <table className="border-collapse text-left">{children}</table>
    </div>
  ),
  // The style carries a column's alignment (GFM's :-: and --:), so it is passed on.
  th: ({ node: _n, style, children }) => (
    <th style={style} className="border border-border-light px-2 py-1 font-semibold">
      {children}
    </th>
  ),
  td: ({ node: _n, style, children }) => (
    <td style={style} className="border border-border-light px-2 py-1">
      {children}
    </td>
  ),
  a: ({ node: _n, href, children }) =>
    typeof href === 'string' && HTTPS.test(href) ? (
      <a
        href={href}
        target="_blank"
        rel="noopener noreferrer"
        className="text-link underline hover:text-link-hover"
      >
        {children}
      </a>
    ) : (
      <span>{children}</span>
    ),
};

export default function ReleaseNotes({ notes }: { notes: string }) {
  const localize = useLocalize();
  const id = useId();
  const holder = useRef<HTMLDivElement>(null);
  const [expanded, setExpanded] = useState(false);
  /** Keeps the toggle while it has focus after Show less, even if the notes now fit, so focus isn't dropped. Set
   *  only when the toggle has focus as it is pressed: Safari doesn't focus a button on a mouse click, so there
   *  is no focus to keep, and no blur would come to clear the flag (#178). */
  const [keep, setKeep] = useState(false);
  /** Whether the notes are taller than the box: then the box offers Show all (#178). */
  const [overflows, setOverflows] = useState(false);
  const measure = useCallback(() => {
    const box = holder.current?.firstElementChild as HTMLElement | null;
    if (box && !expanded) setOverflows(box.scrollHeight - box.clientHeight > 1);
  }, [expanded]);
  useEffect(() => {
    measure();
    window.addEventListener('resize', measure);
    const resize = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(measure) : undefined;
    const box = holder.current?.firstElementChild;
    if (box) resize?.observe(box);
    return () => {
      window.removeEventListener('resize', measure);
      resize?.disconnect();
    };
  }, [measure, notes]);

  return (
    <div ref={holder}>
      {/* The box scrolls past 20rem, and fades at the bottom while there is more below, in its own colour
          (light and dark), so notes cut off at the edge don't read as the end (#178). The fade spans the
          box's padding (-mx-3, translate-y-3), so no sliced line shows below or beside it. Show all lifts
          the height cap: a scrollbar isn't shown on every phone, so the toggle is the cue that works. */}
      <ScrollCue
        id={id}
        className={`mt-2 break-words rounded bg-surface-secondary p-3 text-sm text-text-secondary ${
          expanded ? '' : 'max-h-80 overflow-auto'
        }`}
        fadeClassName="-mx-3 translate-y-3 from-surface-secondary"
        cueTestId="ms-release-notes-cue"
        data-testid="ms-release-notes"
      >
        {/* The box stays full width; the text is capped at about 75 characters a line (#178). A ch is the width
            of "0", wider than Inter's average letter, so the cap is measured: on the published 0.3.5-beta and
            0.2.4-beta notes, 56ch gives at most 74 to 76 characters a line, including spaces (60ch gave 84). */}
        <div className="max-w-[56ch]" data-testid="ms-release-notes-text">
          <ReactMarkdown
            remarkPlugins={[remarkGfm]}
            skipHtml={true}
            disallowedElements={['img']}
            components={components}
          >
            {notes}
          </ReactMarkdown>
        </div>
      </ScrollCue>
      {(overflows || expanded || keep) && (
        <button
          type="button"
          className="mt-2 min-h-11 rounded border border-accent-primary px-3 py-1 text-sm text-accent-primary hover:bg-surface-hover sm:min-h-0"
          aria-expanded={expanded}
          aria-controls={id}
          onClick={(e) => {
            setKeep(document.activeElement === e.currentTarget);
            setExpanded((open) => !open);
          }}
          onBlur={() => setKeep(false)}
          data-testid="ms-release-notes-toggle"
        >
          {localize(
            expanded
              ? 'com_mindstone_updates_notes_show_less'
              : 'com_mindstone_updates_notes_show_all',
          )}
        </button>
      )}
    </div>
  );
}
