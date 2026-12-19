/**
 * The stored secrets page: a refused delete shows the gateway's own sentence, not a generic one.
 */
import { MemoryRouter } from 'react-router-dom';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import MindStoneSecretsView from '../SecretsView';

const mockGet = jest.fn();
const mockDelete = jest.fn();
jest.mock('librechat-data-provider', () => ({
  ...jest.requireActual('librechat-data-provider'),
  request: {
    get: (...args: unknown[]) => mockGet(...args),
    delete: (...args: unknown[]) => mockDelete(...args),
  },
}));
jest.mock('~/hooks', () => {
  // One function, as the real hook keeps it.
  const localize = (key: string, values?: Record<string, string>) =>
    values ? `${key} ${Object.values(values).join(' ')}` : key;
  return { useLocalize: () => localize };
});
jest.mock('../UnlockBanner', () => ({
  __esModule: true,
  default: () => <div data-testid="ms-unlock-banner" />,
}));

const BASE = '/api/mindstone/admin';
/** The gateway's 409 (name_folded) when deleting a name no stored secret has exactly, but another one's folds onto. */
const nameFoldedDelete = (name: string) =>
  `no stored secret is named exactly ${name}; another one's name differs from it only in case or in letters the gateway host's filesystem treats as the same, and it is left as it is`;

beforeEach(() => {
  mockGet.mockReset();
  mockDelete.mockReset();
  mockGet.mockImplementation(async (url: string) => {
    if (url === `${BASE}/secrets`) {
      return { secrets: [{ name: 'mcp-docs.token', kind: 'file', usedBy: [] }] };
    }
    if (url === `${BASE}/permissions`) return { permissions: { advancedSettings: true } };
    throw new Error(`unexpected GET ${url}`);
  });
});

async function deleteDocsToken() {
  render(
    <MemoryRouter>
      <MindStoneSecretsView />
    </MemoryRouter>,
  );
  const row = await screen.findByTestId('ms-secret-mcp-docs.token');
  await waitFor(() =>
    expect(within(row).getByRole('button', { name: 'com_mindstone_sec_delete' })).toBeEnabled(),
  );
  fireEvent.click(within(row).getByRole('button', { name: 'com_mindstone_sec_delete' }));
  fireEvent.click(within(row).getByRole('button', { name: 'com_mindstone_sec_confirm_delete' }));
  await waitFor(() => expect(mockDelete).toHaveBeenCalledTimes(1));
  expect(mockDelete).toHaveBeenCalledWith(`${BASE}/secrets/mcp-docs.token`);
}

describe('the stored secrets page', () => {
  it("shows the gateway's sentence when it refuses to delete a secret (409)", async () => {
    mockDelete.mockRejectedValue({
      response: { status: 409, data: { ok: false, error: nameFoldedDelete('mcp-docs.token') } },
    });
    await deleteDocsToken();
    const message = await screen.findByRole('status');
    expect(message).toHaveTextContent(nameFoldedDelete('mcp-docs.token'));
    expect(message).not.toHaveTextContent('com_mindstone_not_changed');
  });
});
