import React from 'react';
import { render, screen } from '@testing-library/react';
import { PrincipalType } from 'librechat-data-provider';
import type { TPrincipal } from 'librechat-data-provider';
import PeoplePickerSearchItem from '../PeoplePicker/PeoplePickerSearchItem';

jest.mock('~/hooks', () => ({
  useLocalize: () => (key: string) => key,
}));

jest.mock('../PrincipalAvatar', () => ({
  __esModule: true,
  default: () => <div />,
}));

describe('PeoplePickerSearchItem', () => {
  /** themeContrast.spec checks these badges on the popover surface only; this backing is why. */
  it.each([
    [PrincipalType.USER, 'com_ui_user', 'text-series-1'],
    [PrincipalType.GROUP, 'com_ui_group', 'text-series-7'],
    [PrincipalType.ROLE, 'com_ui_role', 'text-series-6'],
  ])(
    'keeps the popover surface under the %s badge, so a hovered row does not show through',
    (type, label, text) => {
      const principal = { type, id: 'p1', name: 'Pat' } as TPrincipal;
      render(<PeoplePickerSearchItem principal={principal} />);
      const badge = screen.getByText(label);
      expect(badge).toHaveClass(text);
      expect(badge.parentElement).toHaveAttribute('data-testid', 'principal-badge-backing');
      expect(badge.parentElement).toHaveClass('bg-surface-secondary', 'rounded-full');
    },
  );
});
