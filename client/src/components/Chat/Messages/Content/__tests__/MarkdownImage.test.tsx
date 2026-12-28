import React from 'react';
import userEvent from '@testing-library/user-event';
import { render, screen } from '@testing-library/react';
import type { TAttachment } from 'librechat-data-provider';
import { img as MarkdownImage } from '../MarkdownComponents';
import { MediaContext } from '~/Providers/MediaContext';
import { buildAttachmentsByName } from '~/utils/media';

jest.mock('librechat-data-provider', () => ({
  ...jest.requireActual('librechat-data-provider'),
  apiBaseUrl: () => 'https://chat.example.com',
}));

const chart: TAttachment = {
  filename: '5_dti.png',
  filepath: '/api/files/code/download/sess/abc/5_dti.png',
  conversationId: 'c1',
} as unknown as TAttachment;

const renderImage = (src: string, attachments?: TAttachment[]) => {
  const { container } = render(
    <MediaContext.Provider value={{ attachmentsByName: buildAttachmentsByName(attachments) }}>
      <MarkdownImage src={src} alt="DTI" />
    </MediaContext.Provider>,
  );
  return container.querySelector('img');
};

describe('markdown img', () => {
  const served = `https://chat.example.com${chart.filepath}`;

  it('resolves a filename the run produced to the real file', () => {
    expect(renderImage('5_dti.png', [chart])).toHaveAttribute('src', served);
  });

  it('resolves the bare sandbox path the model tends to write', () => {
    expect(renderImage('/mnt/data/5_dti.png', [chart])).toHaveAttribute('src', served);
  });

  it('leaves a sandbox: scheme unresolved, with nothing to load or open', () => {
    // react-markdown's default urlTransform allows only http/https/irc/mailto/
    // xmpp, so this source is blanked before `img` is called at all. Resolving
    // it here would only be reachable from a test that skips the pipeline.
    expect(renderImage('sandbox:/mnt/data/5_dti.png', [chart])).toBeNull();
    expect(screen.queryByRole('link')).toBeNull();
    expect(screen.getByText("Its address can't be opened")).toBeInTheDocument();
  });

  it('keeps an explicitly addressed server path over a same-named attachment', () => {
    // The author addressed one file. Resolving by basename would display the
    // unrelated attachment instead.
    const other = { ...chart, filepath: '/api/files/other/5_dti.png' } as TAttachment;
    expect(renderImage('/api/files/explicit/5_dti.png', [other])).toHaveAttribute(
      'src',
      'https://chat.example.com/api/files/explicit/5_dti.png',
    );
  });

  it('leaves an unmatched reference exactly as it was', () => {
    expect(renderImage('missing.png', [chart])).toHaveAttribute('src', 'missing.png');
  });

  it('does not load an absolute URL on another host, even one sharing an attachment name', () => {
    expect(renderImage('https://example.com/5_dti.png', [chart])).toBeNull();
    expect(screen.getByRole('link')).toHaveAttribute('href', 'https://example.com/5_dti.png');
  });

  it('still prefixes the API base onto a bare /images/ path', () => {
    expect(renderImage('/images/user/pic.png')).toHaveAttribute(
      'src',
      'https://chat.example.com/images/user/pic.png',
    );
  });

  it('prefixes the API base onto a resolved /api/ attachment', () => {
    // The default filepath shape for code-execution artifacts. Without the
    // prefix this 404s on any subpath deployment.
    expect(renderImage('5_dti.png', [chart])).toHaveAttribute(
      'src',
      `https://chat.example.com${chart.filepath}`,
    );
  });

  it('prefixes the API base onto a resolved /images/ attachment', () => {
    const upload = { ...chart, filepath: '/images/user/5_dti.png' } as TAttachment;
    expect(renderImage('5_dti.png', [upload])).toHaveAttribute(
      'src',
      'https://chat.example.com/images/user/5_dti.png',
    );
  });

  it('renders unchanged with no media context at all', () => {
    const { container } = render(<MarkdownImage src="5_dti.png" alt="DTI" />);
    expect(container.querySelector('img')).toHaveAttribute('src', '5_dti.png');
  });
});

describe('markdown img from another host', () => {
  const remote = 'https://images.example.net/charts/q3.png?session=abc123#top';

  const renderSource = (src: string | undefined, alt = 'Q3 revenue') =>
    render(<MarkdownImage src={src} alt={alt} />).container;

  it('renders a placeholder and no img element with that source before any click', () => {
    const container = renderSource(remote);

    expect(container.querySelector('img')).toBeNull();
    expect(container.querySelector('[src*="images.example.net"]')).toBeNull();
    expect(screen.getByTestId('markdown-image-placeholder')).toBeInTheDocument();
  });

  it('shows the alt text and the destination host, never the path or query', () => {
    const placeholder = renderSource(remote).querySelector(
      '[data-testid="markdown-image-placeholder"]',
    );

    expect(placeholder).toHaveTextContent('Q3 revenue');
    expect(placeholder).toHaveTextContent(
      'Image from images.example.net, click to open it in a new tab',
    );
    for (const hidden of ['charts', 'q3.png', 'session', 'abc123', 'top']) {
      expect(placeholder?.textContent).not.toContain(hidden);
    }
  });

  it('shows a port that is part of the destination', () => {
    renderSource('https://images.example.net:8443/a.png');

    expect(screen.getByRole('link')).toHaveTextContent('Image from images.example.net:8443,');
  });

  it('shows a non-ASCII host in its punycode form', () => {
    renderSource('https://bücher.example/cover.png');

    expect(screen.getByRole('link')).toHaveTextContent('Image from xn--bcher-kva.example,');
    expect(screen.getByRole('link')).not.toHaveTextContent('bücher');
  });

  it('opens the image in a new tab with no referrer and no opener when clicked', () => {
    renderSource(remote);
    const link = screen.getByRole('link');

    expect(link).toHaveAttribute('href', remote);
    expect(link).toHaveAttribute('target', '_blank');
    expect(link).toHaveAttribute('rel', 'noopener noreferrer');
    expect(link).toHaveAttribute('referrerpolicy', 'no-referrer');
  });

  it.each([
    ['a host with a space', 'https://exa mple.net/a.png'],
    ['an unclosed IPv6 host', 'http://[::1/a.png'],
    ['a scheme with no host', 'https://'],
  ])('shows no host and nothing to click for %s', (_label, src) => {
    const container = renderSource(src);

    expect(container.querySelector('img')).toBeNull();
    expect(screen.queryByRole('link')).toBeNull();
    expect(container).not.toHaveTextContent('Image from');
    expect(screen.getByText("Its address can't be opened")).toBeInTheDocument();
  });

  it.each([
    ['javascript:', 'javascript:alert(1)'],
    ['file:', 'file:///etc/hosts'],
    ['ftp:', 'ftp://files.example.net/a.png'],
  ])('never offers a %s address as a link', (_label, src) => {
    const container = renderSource(src);

    expect(container.querySelector('img')).toBeNull();
    expect(screen.queryByRole('link')).toBeNull();
  });

  it('shows a placeholder with nothing to open for an empty source', () => {
    const container = renderSource(undefined);

    expect(container.querySelector('img')).toBeNull();
    expect(screen.queryByRole('link')).toBeNull();
  });

  it('is a labelled group whose link a keyboard user reaches with Tab', async () => {
    const user = userEvent.setup();
    renderSource(remote);

    expect(screen.getByRole('group', { name: 'Image not loaded' })).toBeInTheDocument();
    await user.tab();
    expect(screen.getByRole('link')).toHaveFocus();
  });

  it('hides the decorative icon from assistive technology', () => {
    const icon = renderSource(remote).querySelector('svg');

    expect(icon).toHaveAttribute('aria-hidden', 'true');
  });
});

describe('markdown img from the install', () => {
  /** The rendered img's src, or null when no img rendered: a missing image fails on `toBe`. */
  const srcOf = (src: string, attachments?: TAttachment[]) =>
    render(
      <MediaContext.Provider value={{ attachmentsByName: buildAttachmentsByName(attachments) }}>
        <MarkdownImage src={src} alt="pic" />
      </MediaContext.Provider>,
    )
      .container.querySelector('img')
      ?.getAttribute('src') ?? null;

  it("loads a turn's attachment directly, wherever its file is stored", () => {
    const stored = {
      ...chart,
      filepath: 'https://storage.example.org/bucket/5_dti.png',
    } as unknown as TAttachment;

    expect(srcOf('5_dti.png', [stored])).toBe('https://storage.example.org/bucket/5_dti.png');
  });

  it("loads an absolute URL on the page's own origin directly", () => {
    const src = 'http://localhost:3080/images/u/pic.png';
    expect(srcOf(src)).toBe(src);
  });

  it('loads a data: image directly', () => {
    const src = 'data:image/png;base64,iVBORw0KGgo=';
    expect(srcOf(src)).toBe(src);
  });

  it("loads a blob: image from the page's own origin directly", () => {
    const src = 'blob:http://localhost:3080/6c1f0a8e-6c55-4f53-9d0a-2f3b8f1d1c2e';
    expect(srcOf(src)).toBe(src);
  });

  it('does not load a blob: image from another origin, or offer it as a link', () => {
    expect(srcOf('blob:https://images.example.net/6c1f0a8e')).toBeNull();
    expect(screen.queryByRole('link')).toBeNull();
  });
});
