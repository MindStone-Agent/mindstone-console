import React from 'react';
import * as Tabs from '@radix-ui/react-tabs';
import { render, screen } from '@testing-library/react';
import type { Artifact } from '~/common/artifacts';
import { MERMAID_ARTIFACT_TYPE } from '~/common/artifacts';
import ArtifactTabs from '../ArtifactTabs';

jest.mock('~/hooks', () => ({
  useLocalize: () => (key: string) => key,
}));

jest.mock('~/Providers/EditorContext', () => ({
  useCodeState: () => ({ currentCode: undefined, setCurrentCode: jest.fn() }),
}));

jest.mock('../ArtifactCodeEditor', () => ({
  ArtifactCodeEditor: () => null,
}));

/** A diagram renderer that fails while rendering, as any unexpected error would. */
jest.mock('~/components/Messages/Content/Mermaid/Mermaid', () => ({
  MermaidRenderer: () => {
    throw new Error('renderer failed');
  },
}));

const PANEL_FAILED = 'panel failed';

/** Stands for whatever boundary sits above the panel: it means the whole panel failed. */
class PanelBoundary extends React.Component<{ children: React.ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }

  render() {
    return this.state.failed ? <p>{PANEL_FAILED}</p> : this.props.children;
  }
}

const artifact = {
  id: 'diagram-1',
  type: MERMAID_ARTIFACT_TYPE,
  title: 'Flow',
  content: 'flowchart TD\n  A --> B',
  index: 0,
} as unknown as Artifact;

describe('ArtifactTabs with a diagram', () => {
  it('shows the diagram source instead of failing the whole panel when the renderer throws', () => {
    const error = jest.spyOn(console, 'error').mockImplementation(() => undefined);

    render(
      <PanelBoundary>
        <Tabs.Root value="preview">
          <ArtifactTabs
            artifact={artifact}
            previewRef={{ current: null as never }}
            isPreviewRun={false}
            onRunPreview={() => undefined}
          />
        </Tabs.Root>
      </PanelBoundary>,
    );

    expect(screen.queryByText(PANEL_FAILED)).not.toBeInTheDocument();
    expect(screen.queryByText(/flowchart TD/)).toBeInTheDocument();
    error.mockRestore();
  });
});
