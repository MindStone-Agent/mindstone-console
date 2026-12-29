import { act, fireEvent, render, screen } from '@testing-library/react';
import english from '~/locales/en/translation.json';
import ReleaseNotes from '../ReleaseNotes';

const mockLocalize = (key: string) => (english as Record<string, string>)[key] ?? key;
jest.mock('~/hooks', () => ({ useLocalize: () => mockLocalize }));

const notes = [
  '### Changed',
  '',
  '- **Users page** for Admins',
  '- Set `LOGIN_MAX` to raise the limit',
  '',
  'See [the release](https://github.com/MindStone-Agent/MindStone-Agent/releases/tag/v0.3.4-beta).',
].join('\n');

describe('ReleaseNotes (console #173)', () => {
  it('renders Markdown: a heading, a list item, bold, a code span and an https link', () => {
    const { container } = render(<ReleaseNotes notes={notes} />);
    const heading = screen.getByRole('heading', { name: 'Changed' });
    // A release-note heading is a small section label, never a page-sized title.
    expect(heading.tagName).toBe('H4');
    expect(heading).toHaveClass('text-xs');
    expect(screen.getAllByRole('listitem')).toHaveLength(2);
    expect(container.querySelector('strong')).toHaveTextContent('Users page');
    expect(container.querySelector('code')).toHaveTextContent('LOGIN_MAX');
    const link = screen.getByRole('link', { name: 'the release' });
    expect(link).toHaveAttribute(
      'href',
      'https://github.com/MindStone-Agent/MindStone-Agent/releases/tag/v0.3.4-beta',
    );
    expect(link).toHaveAttribute('target', '_blank');
    expect(link).toHaveAttribute('rel', 'noopener noreferrer');
    expect(container.textContent).not.toMatch(/###|\*\*|`/);
  });

  it('renders no image and no HTML: not a Markdown image, an <img> or a <script>', () => {
    const { container } = render(
      <ReleaseNotes
        notes={[
          'Before ![logo](https://evil.example/pixel.png) after',
          '',
          '<img src="https://evil.example/x.png" onerror="alert(1)">',
          '',
          '<script>alert(1)</script>',
          '',
          'Inline <b>html</b> text',
        ].join('\n')}
      />,
    );
    expect(container.querySelector('img')).toBeNull();
    expect(container.querySelector('script')).toBeNull();
    expect(container.querySelector('b')).toBeNull();
    expect(container.textContent).not.toMatch(/evil\.example|onerror|alert|<script|<img/);
    expect(container.textContent).toContain('Before');
    expect(container.textContent).toContain('after');
  });

  it('makes only https links into links: javascript:, data:, http: and relative ones are text', () => {
    const { container } = render(
      <ReleaseNotes
        notes={[
          '[run](javascript:alert(1))',
          '[data](data:text/html,<script>alert(1)</script>)',
          '[plain](http://example.com/x)',
          '[relative](/admin)',
          '[safe](https://example.com/ok)',
        ].join('\n\n')}
      />,
    );
    const links = screen.getAllByRole('link');
    expect(links).toHaveLength(1);
    expect(links[0]).toHaveTextContent('safe');
    for (const name of ['run', 'data', 'plain', 'relative']) {
      expect(screen.getByText(name).closest('a')).toBeNull();
    }
    expect(container.innerHTML).not.toMatch(/javascript:|data:text|href="http:|href="\/admin/);
  });

  it('keeps nested and loose lists free of blank lines: no list element keeps line breaks', () => {
    const { container } = render(
      <ReleaseNotes
        notes={'- **One** thing\n  - sub a\n  - sub b\n- Two\n\n- loose a\n\n- loose b'}
      />,
    );
    expect(container.querySelectorAll('li').length).toBeGreaterThanOrEqual(4);
    // react-markdown puts a newline between a list item's block children; pre-line on a list
    // element would show each one as an empty line.
    for (const element of container.querySelectorAll('ul, ol, li')) {
      expect(element.className).not.toMatch(/whitespace-pre/);
    }
  });

  it("keeps a table column's alignment", () => {
    const { container } = render(
      <ReleaseNotes notes={'| L | C | R |\n|:--|:-:|--:|\n| a | b | c |'} />,
    );
    const cells = [...container.querySelectorAll('td')] as HTMLElement[];
    expect(cells.map((cell) => cell.style.textAlign)).toEqual(['left', 'center', 'right']);
  });

  it('still shows plain-text notes, line by line', () => {
    render(<ReleaseNotes notes={'Fixed the sign-in page.\nAdded the Users page.'} />);
    const notesBox = screen.getByTestId('ms-release-notes');
    expect(notesBox).toHaveTextContent('Fixed the sign-in page.');
    expect(notesBox).toHaveTextContent('Added the Users page.');
    // The line break is kept (as GitHub shows it), not folded into one run-on line.
    expect(notesBox.querySelector('p')).toHaveClass('whitespace-pre-line');
    expect(notesBox.querySelector('p')?.textContent).toBe(
      'Fixed the sign-in page.\nAdded the Users page.',
    );
  });
});

describe('ReleaseNotes readability (#178)', () => {
  it('caps the text at about 75 characters a line (56ch), inside the full-width box', () => {
    render(<ReleaseNotes notes={notes} />);
    const box = screen.getByTestId('ms-release-notes');
    const text = screen.getByTestId('ms-release-notes-text');
    expect(box.className).not.toMatch(/max-w-/);
    expect(text).toHaveClass('max-w-[56ch]');
    expect(box).toContainElement(screen.getByRole('heading', { name: 'Changed' }));
    expect(text).toContainElement(screen.getByRole('heading', { name: 'Changed' }));
  });

  it('keeps an inline code span in one piece unless it is wider than the line', () => {
    const { container } = render(
      <ReleaseNotes
        notes={
          'Run `npm run create-user` to make one, or see `a/very/long/path/that/cannot/fit/on/one/line.md`.'
        }
      />,
    );
    const spans = [...container.querySelectorAll('code')];
    expect(spans).toHaveLength(2);
    for (const code of spans) {
      // One box: it moves to the next line whole, and wraps inside only past the line's width.
      expect(code).toHaveClass('inline-block', 'max-w-full', '[overflow-wrap:anywhere]');
      // No fixed nowrap, which would push a long span out of the box at phone width.
      expect(code).not.toHaveClass('whitespace-nowrap');
    }
  });

  it('lets a path in inline code break after each slash, never inside a word', () => {
    const { container } = render(<ReleaseNotes notes={'See `deploy/docker/compose.yml` now.'} />);
    const code = container.querySelector('code')!;
    expect(code.innerHTML).toBe('deploy/<wbr>docker/<wbr>compose.yml');
    expect(code.textContent).toBe('deploy/docker/compose.yml');
  });

  it('a code block keeps its lines: the inline box is undone inside pre', () => {
    const { container } = render(<ReleaseNotes notes={'```\nline one\nline two\n```'} />);
    const pre = container.querySelector('pre');
    expect(pre).toHaveClass('whitespace-pre-wrap', '[&_code]:inline', '[&_code]:max-w-none');
    expect(pre?.querySelector('code')).toHaveTextContent('line one line two');
  });
});

describe('ReleaseNotes scroll cue (#178)', () => {
  /** Gives the box the sizes jsdom doesn't compute, then lets it read them. */
  const sized = (box: HTMLElement, scrollHeight: number, clientHeight: number, scrollTop = 0) => {
    Object.defineProperty(box, 'scrollHeight', { configurable: true, value: scrollHeight });
    Object.defineProperty(box, 'clientHeight', { configurable: true, value: clientHeight });
    act(() => {
      box.scrollTop = scrollTop;
      box.dispatchEvent(new Event('scroll'));
    });
  };

  it('fades the bottom of the notes box while there is more below, and not at the end', () => {
    render(<ReleaseNotes notes={notes} />);
    const box = screen.getByTestId('ms-release-notes');
    expect(box).toHaveClass('max-h-80', 'overflow-auto');
    sized(box, 900, 320);
    const cue = screen.getByTestId('ms-release-notes-cue');
    expect(box).toContainElement(cue);
    // Decorative, and clicks go through to the notes.
    expect(cue).toHaveAttribute('aria-hidden', 'true');
    expect(cue).toHaveClass('pointer-events-none', 'sticky', 'bottom-0', 'bg-gradient-to-t');
    // In the box's own colour, a theme token, so it matches in light and dark mode.
    expect(cue).toHaveClass('from-surface-secondary');
    expect(cue).not.toHaveClass('from-surface-dialog');
    // Across the box's padding too (p-3), to its edges.
    expect(cue).toHaveClass('-mx-3', 'translate-y-3');
    // It doesn't move: nothing for reduced motion to stop.
    expect(cue.className).not.toMatch(/transition|animate/);
    sized(box, 900, 320, 580);
    expect(screen.queryByTestId('ms-release-notes-cue')).toBeNull();
  });

  it('shows no fade when the notes fit', () => {
    render(<ReleaseNotes notes={notes} />);
    sized(screen.getByTestId('ms-release-notes'), 200, 200);
    expect(screen.queryByTestId('ms-release-notes-cue')).toBeNull();
  });
});

describe('ReleaseNotes Show all (#178)', () => {
  /** Gives the box the sizes jsdom doesn't compute, then has the component measure again. */
  const sized = (scrollHeight: number, clientHeight: number) => {
    const box = screen.getByTestId('ms-release-notes');
    Object.defineProperty(box, 'scrollHeight', { configurable: true, value: scrollHeight });
    Object.defineProperty(box, 'clientHeight', { configurable: true, value: clientHeight });
    act(() => {
      window.dispatchEvent(new Event('resize'));
    });
  };

  it('offers Show all when the notes are taller than the box, and it lifts the cap', () => {
    render(<ReleaseNotes notes={notes} />);
    sized(900, 320);
    const toggle = screen.getByRole('button', { name: 'Show all' });
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    expect(toggle).toHaveAttribute('aria-controls', screen.getByTestId('ms-release-notes').id);
    // A finger's target at phone width.
    expect(toggle).toHaveClass('min-h-11', 'sm:min-h-0');
    fireEvent.click(toggle);
    const box = screen.getByTestId('ms-release-notes');
    expect(box).not.toHaveClass('max-h-80');
    expect(screen.getByRole('button', { name: 'Show less' })).toHaveAttribute(
      'aria-expanded',
      'true',
    );
    fireEvent.click(screen.getByRole('button', { name: 'Show less' }));
    expect(screen.getByTestId('ms-release-notes')).toHaveClass('max-h-80', 'overflow-auto');
  });

  it('offers no toggle when the notes fit', () => {
    render(<ReleaseNotes notes={notes} />);
    sized(200, 200);
    expect(screen.queryByTestId('ms-release-notes-toggle')).toBeNull();
  });
});

it('keeps the toggle, and its focus, after Show less when the notes now fit (#178)', () => {
  render(<ReleaseNotes notes={notes} />);
  const box = () => screen.getByTestId('ms-release-notes');
  const size = (scrollHeight: number, clientHeight: number) => {
    Object.defineProperty(box(), 'scrollHeight', { configurable: true, value: scrollHeight });
    Object.defineProperty(box(), 'clientHeight', { configurable: true, value: clientHeight });
    act(() => {
      window.dispatchEvent(new Event('resize'));
    });
  };
  size(900, 320);
  const toggle = screen.getByRole('button', { name: 'Show all' });
  toggle.focus();
  fireEvent.click(toggle);
  // The window widened while expanded: the notes now fit.
  size(300, 300);
  fireEvent.click(screen.getByRole('button', { name: 'Show less' }));
  size(300, 300);
  const after = screen.getByTestId('ms-release-notes-toggle');
  expect(after).toHaveFocus();
  // Once focus leaves, the toggle goes, since the notes fit.
  act(() => {
    after.blur();
  });
  size(300, 300);
  expect(screen.queryByTestId('ms-release-notes-toggle')).toBeNull();
});

it('a click that leaves the toggle unfocused (Safari) keeps nothing: it goes once the notes fit (#178)', () => {
  render(<ReleaseNotes notes={notes} />);
  const box = () => screen.getByTestId('ms-release-notes');
  const size = (scrollHeight: number, clientHeight: number) => {
    Object.defineProperty(box(), 'scrollHeight', { configurable: true, value: scrollHeight });
    Object.defineProperty(box(), 'clientHeight', { configurable: true, value: clientHeight });
    act(() => {
      window.dispatchEvent(new Event('resize'));
    });
  };
  size(900, 320);
  // Safari: a mouse click on a button doesn't focus it, so no blur ever follows.
  fireEvent.click(screen.getByRole('button', { name: 'Show all' }));
  size(300, 300);
  const less = screen.getByRole('button', { name: 'Show less' });
  expect(less).not.toHaveFocus();
  fireEvent.click(less);
  size(300, 300);
  expect(screen.queryByTestId('ms-release-notes-toggle')).toBeNull();
});
