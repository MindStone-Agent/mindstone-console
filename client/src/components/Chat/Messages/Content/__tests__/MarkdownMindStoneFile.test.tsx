import React from 'react';
import { RecoilRoot } from 'recoil';
import { fireEvent, render, waitFor } from '@testing-library/react';
import { a as MarkdownAnchor } from '../MarkdownComponents';

const mockGetResponse = jest.fn();
const mockTriggerDownload = jest.fn();
const mockShowToast = jest.fn();

jest.mock('librechat-data-provider', () => ({
  ...jest.requireActual('librechat-data-provider'),
  request: {
    ...jest.requireActual('librechat-data-provider').request,
    getResponse: (...args: unknown[]) => mockGetResponse(...args),
  },
}));
jest.mock('~/utils', () => ({
  ...jest.requireActual('~/utils'),
  triggerDownload: (...args: unknown[]) => mockTriggerDownload(...args),
}));
jest.mock('@librechat/client', () => ({
  ...jest.requireActual('@librechat/client'),
  useToastContext: () => ({ showToast: mockShowToast }),
}));
jest.mock('~/data-provider', () => ({
  useFileDownload: () => ({ refetch: jest.fn() }),
}));
jest.mock('~/hooks', () => ({
  useLocalize: () => (key: string) => key,
}));

const ID = 'ab'.repeat(16);

const renderLink = (href: string) =>
  render(
    <RecoilRoot>
      <MarkdownAnchor href={href}>the file</MarkdownAnchor>
    </RecoilRoot>,
  );

describe('a MindStone file link in a reply (MindStone-Agent #219)', () => {
  beforeEach(() => {
    mockGetResponse.mockReset();
    mockTriggerDownload.mockReset();
    mockShowToast.mockReset();
    (window.URL as unknown as { createObjectURL: (b: Blob) => string }).createObjectURL = () =>
      'blob:mindstone-file';
  });

  it('downloads with the signed-in session, not as a plain link, and saves it under its name', async () => {
    mockGetResponse.mockResolvedValue({ data: new Blob(['deck']) });
    const { getByTestId } = renderLink(`/api/mindstone/files/${ID}/Q4%20deck.pptx`);
    const link = getByTestId('mindstone-file-link');
    expect(link).not.toHaveAttribute('target');
    fireEvent.click(link);
    await waitFor(() =>
      expect(mockTriggerDownload).toHaveBeenCalledWith('blob:mindstone-file', 'Q4 deck.pptx'),
    );
    expect(mockGetResponse).toHaveBeenCalledWith(`/api/mindstone/files/${ID}`, {
      responseType: 'blob',
      headers: { Accept: 'application/octet-stream' },
    });
  });

  it('never saves under a name with a path in it', async () => {
    mockGetResponse.mockResolvedValue({ data: new Blob(['x']) });
    const { getByTestId } = renderLink(`/api/mindstone/files/${ID}/..%2F..%2Fevil.sh`);
    fireEvent.click(getByTestId('mindstone-file-link'));
    await waitFor(() =>
      expect(mockTriggerDownload).toHaveBeenCalledWith('blob:mindstone-file', '.._.._evil.sh'),
    );
  });

  it('says so when the download fails', async () => {
    mockGetResponse.mockRejectedValue(new Error('404'));
    const { getByTestId } = renderLink(`/api/mindstone/files/${ID}/a.pdf`);
    fireEvent.click(getByTestId('mindstone-file-link'));
    await waitFor(() =>
      expect(mockShowToast).toHaveBeenCalledWith({
        status: 'error',
        message: 'com_ui_download_error',
      }),
    );
    expect(mockTriggerDownload).not.toHaveBeenCalled();
  });

  it('leaves other links alone: another host, another path, a malformed id', () => {
    for (const href of [
      `https://evil.example.test/api/mindstone/files/${ID}/a.pdf`,
      `/api/mindstone/admin/files/${ID}`,
      `/api/mindstone/files/${'z'.repeat(32)}/a.pdf`,
    ]) {
      const { queryByTestId, unmount } = renderLink(href);
      expect(queryByTestId('mindstone-file-link')).toBeNull();
      unmount();
    }
  });
});
