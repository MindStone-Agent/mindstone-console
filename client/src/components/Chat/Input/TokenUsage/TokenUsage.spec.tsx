import '@testing-library/jest-dom/extend-expect';
import { render, screen } from '@testing-library/react';
import TokenUsage from './index';

jest.mock('~/hooks', () => ({
  useLocalize: () => (key: string) => key,
}));

let mockView: { usedTokens: number; maxTokens?: number; percent: number };
jest.mock('~/hooks/Chat/useTokenUsage', () => ({
  __esModule: true,
  default: () => mockView,
}));

let mockCompacting = false;
jest.mock('~/hooks/Chat/useCompactConversation', () => ({
  __esModule: true,
  default: () => ({ isCompacting: mockCompacting, compact: jest.fn(), canCompact: false }),
  supportsCompaction: () => false,
}));

jest.mock('~/data-provider', () => ({
  useGetStartupConfig: () => ({ data: { interface: {} } }),
  useGetLangfuseSessionLinkQuery: () => ({ data: undefined }),
}));

const renderGauge = () => render(<TokenUsage index={0} conversation={null} isSubmitting={false} />);

describe('TokenUsage: no empty ring (MindStone punch list #22)', () => {
  beforeEach(() => {
    mockCompacting = false;
  });

  it('shows nothing before the chat has any usage', () => {
    mockView = { usedTokens: 0, maxTokens: 128000, percent: 0 };
    renderGauge();
    expect(screen.queryByTestId('token-usage')).toBeNull();
  });

  it('shows nothing while the ring would be empty', () => {
    mockView = { usedTokens: 300, maxTokens: 128000, percent: 0.2 };
    renderGauge();
    expect(screen.queryByTestId('token-usage')).toBeNull();
  });

  it('shows nothing when the context size is unknown', () => {
    mockView = { usedTokens: 3000, percent: 0 };
    renderGauge();
    expect(screen.queryByTestId('token-usage')).toBeNull();
  });

  it('shows the ring once it has something to draw', () => {
    mockView = { usedTokens: 6400, maxTokens: 128000, percent: 5 };
    renderGauge();
    expect(screen.getByTestId('token-usage')).toBeInTheDocument();
  });

  it('shows the compaction spinner even when the ring is empty', () => {
    mockCompacting = true;
    mockView = { usedTokens: 300, maxTokens: 128000, percent: 0.2 };
    renderGauge();
    expect(screen.getByTestId('token-usage')).toBeInTheDocument();
  });
});
