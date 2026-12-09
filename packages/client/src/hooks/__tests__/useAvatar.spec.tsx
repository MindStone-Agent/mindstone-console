import { renderHook } from '@testing-library/react';
import type { TUser } from 'librechat-data-provider';
import useAvatar from '../useAvatar';

const mockCreateAvatar = jest.fn((...args: unknown[]) => ({
  calledWith: args,
  toDataUri: () => 'data:image/svg+xml;utf8,avatar',
}));
jest.mock('@dicebear/core', () => ({
  createAvatar: (style: unknown, options: Record<string, unknown>) =>
    mockCreateAvatar(style, options),
}));

describe('useAvatar initials (console #169)', () => {
  it('names a generic sans-serif family last, so a missing Verdana never falls back to serif', () => {
    renderHook(() => useAvatar({ name: 'Avatar Font Check', username: 'afc' } as TUser));
    expect(mockCreateAvatar).toHaveBeenCalledTimes(1);
    const options = mockCreateAvatar.mock.calls[0][1] as Record<string, unknown>;
    // The SVG is shown as an <img>, so it can't use the page's fonts: the list must end with a
    // generic family the browser always has.
    expect(options.fontFamily).toEqual(['Verdana', 'Arial', 'Helvetica', 'sans-serif']);
  });
});
