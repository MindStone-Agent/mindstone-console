import React from 'react';
import { Avatar } from '@librechat/client';
import { render } from '@testing-library/react';
import type { TUser } from 'librechat-data-provider';
import { FaviconImage } from '~/components/Web/SourceHovercard';
import { URLIcon } from '../URLIcon';

/**
 * Images the Console loads from another host without a click: the hosts a deployment chose
 * (sign-in avatars, configured icons). Model-reply images are the only ones held back for a
 * click; these keep rendering an img with their own URL, and the default CSP lists each host
 * (`packages/api/src/security/csp.spec.ts`, describe `img-src`).
 */
describe('remote images the deployment chose', () => {
  it.each([
    ['Google', 'https://lh3.googleusercontent.com/a/ACg8ocK=s96-c'],
    ['GitHub', 'https://avatars.githubusercontent.com/u/1?v=4'],
    ['Discord', 'https://cdn.discordapp.com/avatars/80351110224678912/1269e74af4df.png'],
  ])('renders a %s sign-in avatar from its own URL', (_provider, avatar) => {
    const user = { id: 'u1', username: 'ada', avatar } as unknown as TUser;
    const { container } = render(<Avatar user={user} />);

    expect(container.querySelector('img')).toHaveAttribute('src', avatar);
  });

  it("renders a web search result's favicon from Google's favicon service", () => {
    const { container } = render(<FaviconImage domain="news.example" />);

    expect(container.querySelector('img')).toHaveAttribute(
      'src',
      'https://www.google.com/s2/favicons?domain=news.example&sz=32',
    );
  });

  it('renders a configured endpoint or model spec icon from its own URL', () => {
    const iconURL = 'https://endpoint-icons.example.com/e.png';
    const { container } = render(<URLIcon iconURL={iconURL} altName="Endpoint" />);

    expect(container.querySelector('img')).toHaveAttribute('src', iconURL);
  });
});
