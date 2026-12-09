import { render, screen } from '@testing-library/react';
import ReleaseNotes from '../ReleaseNotes';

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
