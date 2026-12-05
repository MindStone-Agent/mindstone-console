import { MemoryRouter } from 'react-router-dom';
import { render, screen } from '@testing-library/react';
import DiagnosticsView from '../DiagnosticsView';

const mockLocalize = (key: string) => key;
jest.mock('~/hooks', () => ({
  useLocalize: () => mockLocalize,
}));

const mockGet = jest.fn();
jest.mock('librechat-data-provider', () => ({
  ...jest.requireActual('librechat-data-provider'),
  request: { get: (...args: unknown[]) => mockGet(...args) },
}));

function serve({ available, supervisor }: { available: boolean; supervisor?: string | null }) {
  mockGet.mockImplementation((url: string) => {
    if (url.includes('/logs')) {
      return Promise.resolve(
        available
          ? { available: true, path: '/data/gateway/gateway.log', lines: ['started'] }
          : {
              available: false,
              path: '/data/gateway/gateway.log',
              lines: [],
              note: 'there is no managed gateway log; it is kept when the gateway runs under `mindstone gateway start` or the launchd service',
            },
      );
    }
    if (url.endsWith('/status')) {
      return Promise.resolve({ supervisor });
    }
    return Promise.reject(new Error(`unexpected ${url}`));
  });
}

function renderView() {
  return render(
    <MemoryRouter>
      <DiagnosticsView />
    </MemoryRouter>,
  );
}

describe('MindStone diagnostics: the gateway log card (punch list #16)', () => {
  afterEach(() => jest.clearAllMocks());

  it('says where a Docker install keeps the log, in plain words', async () => {
    serve({ available: false, supervisor: 'docker' });
    renderView();
    expect(await screen.findByText('com_mindstone_diag_logs_docker')).toBeInTheDocument();
    expect(screen.getByText('docker compose logs gateway')).toBeInTheDocument();
    expect(screen.getByTestId('ms-diag-no-log').textContent).not.toContain('managed gateway log');
  });

  it('says plainly that no log is kept when the gateway is not a service', async () => {
    serve({ available: false, supervisor: null });
    renderView();
    expect(await screen.findByText('com_mindstone_diag_logs_none')).toBeInTheDocument();
  });

  it('shows the log and does not read the status when there is one', async () => {
    serve({ available: true });
    renderView();
    expect(await screen.findByText('started')).toBeInTheDocument();
    expect(mockGet).not.toHaveBeenCalledWith(expect.stringMatching(/\/status$/));
  });
});
