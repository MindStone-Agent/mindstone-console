import React from 'react';
import { RecoilRoot } from 'recoil';
import { MemoryRouter } from 'react-router-dom';
import userEvent from '@testing-library/user-event';
import { render, screen } from '@testing-library/react';
import { ArtifactProvider, CodeBlockProvider } from '~/Providers';
import { recordRequests } from 'test/requests';
import Markdown from '../Markdown';

const renderReply = (content: string) =>
  render(
    <MemoryRouter>
      <RecoilRoot>
        <ArtifactProvider>
          <CodeBlockProvider>
            <Markdown content={content} isLatestMessage={false} />
          </CodeBlockProvider>
        </ArtifactProvider>
      </RecoilRoot>
    </MemoryRouter>,
  );

const REMOTE_HOST = 'images.example.net';
const REPLY = [
  'Here is the chart you asked for:',
  '',
  `![Q3 revenue](https://${REMOTE_HOST}/charts/q3.png?session=abc123)`,
  '',
  'And the one already on this install: ![logo](/images/u/logo.png)',
].join('\n');

describe('requests a reply with an image makes', () => {
  let recorder: ReturnType<typeof recordRequests>;

  beforeEach(() => {
    recorder = recordRequests();
  });

  afterEach(() => {
    recorder.stop();
  });

  it('records every kind of request it claims to, so an empty log means something', async () => {
    render(<img src={`https://${REMOTE_HOST}/eager.png`} alt="" />);
    const probe = new Image();
    probe.src = `https://${REMOTE_HOST}/constructed.png`;
    await window.fetch(`https://${REMOTE_HOST}/fetched`).catch(() => undefined);
    window.open(`https://${REMOTE_HOST}/opened`);
    render(<a href={`https://${REMOTE_HOST}/clicked`} aria-label="probe link" />);
    await userEvent.setup().click(screen.getByRole('link', { name: 'probe link' }));
    await recorder.flush();

    /* Sorted: the observer delivers element requests after the synchronous ones. */
    expect(
      recorder
        .to(REMOTE_HOST)
        .map((request) => request.kind)
        .sort(),
    ).toEqual(['element', 'fetch', 'image', 'navigation', 'window-open']);
  });

  it('makes no request to the remote host before the click, and one after', async () => {
    const user = userEvent.setup();
    renderReply(REPLY);
    await recorder.flush();

    expect(recorder.to(REMOTE_HOST)).toEqual([]);
    expect(recorder.all()).toEqual([
      { kind: 'element', url: 'http://localhost:3080/images/u/logo.png' },
    ]);
    expect(screen.getByTestId('markdown-image-placeholder')).toBeInTheDocument();

    await user.click(screen.getByRole('link', { name: /Image from images\.example\.net/ }));
    await recorder.flush();

    expect(recorder.to(REMOTE_HOST)).toEqual([
      {
        kind: 'navigation',
        url: `https://${REMOTE_HOST}/charts/q3.png?session=abc123`,
      },
    ]);
  });

  it('shows the placeholder for a data: image, with no img and no frame', async () => {
    const dataUri =
      'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
    const { container } = renderReply(`Here it is: ![x](${dataUri})`);
    await recorder.flush();

    /* The pipeline's default urlTransform blanks the address before the image component sees it. */
    expect(container.querySelector('img')).toBeNull();
    expect(container.querySelector('[src^="data:"]')).toBeNull();
    expect(container.querySelector('iframe')).toBeNull();
    expect(screen.queryByTestId('markdown-image-placeholder')).toBeInTheDocument();
    expect(screen.queryByText("Its address can't be opened")).toBeInTheDocument();
    expect(screen.queryByRole('link')).toBeNull();
    expect(recorder.all()).toEqual([]);
  });

  it('opens that one request in a new tab, with no referrer and no opener', async () => {
    renderReply(REPLY);
    const link = screen.getByRole('link', { name: /Image from images\.example\.net/ });

    expect(link).toHaveAttribute('target', '_blank');
    expect(link).toHaveAttribute('rel', 'noopener noreferrer');
    expect(link).toHaveAttribute('referrerpolicy', 'no-referrer');
  });
});
