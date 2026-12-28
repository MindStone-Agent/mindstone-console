import { useId, useMemo } from 'react';
import { Play } from 'lucide-react';
import { Button } from '@librechat/client';
import type { SandpackProviderProps } from '@codesandbox/sandpack-react/unstyled';
import type { SandpackStartupConfig } from '~/utils/artifacts';
import type { ArtifactFiles } from '~/common';
import { findPreviewHosts, previewBundlerHost, withEditedCode } from '~/utils/bundler';
import { useLocalize } from '~/hooks';

interface ArtifactRunCardProps {
  /** The source shown on the card: the editor's text, or the artifact's own. */
  code: string;
  files: ArtifactFiles;
  fileKey: string;
  template: SandpackProviderProps['template'];
  currentCode?: string;
  /** Undefined until the install's settings have loaded; Run waits for them. */
  startupConfig?: SandpackStartupConfig;
  onRun: () => void;
}

/**
 * Stands in for a preview until the user runs it: says where the preview's code goes to build,
 * the hosts its code names, and shows the code. Nothing is requested from those hosts until Run.
 */
export default function ArtifactRunCard({
  code,
  files,
  fileKey,
  template,
  currentCode,
  startupConfig,
  onRun,
}: ArtifactRunCardProps) {
  const localize = useLocalize();
  const headingId = useId();
  const hasConfig = startupConfig != null;

  const bundlerHost = useMemo(
    () => (hasConfig ? previewBundlerHost(template, startupConfig) : null),
    [hasConfig, startupConfig, template],
  );
  const sourceHosts = useMemo(
    () => findPreviewHosts(withEditedCode(files, fileKey, currentCode), template, startupConfig),
    [currentCode, fileKey, files, startupConfig, template],
  );

  return (
    <section
      aria-labelledby={headingId}
      className="flex h-full w-full flex-col gap-3 overflow-hidden p-4 text-sm text-text-primary"
      data-testid="artifact-run-card"
    >
      <h3 id={headingId} className="text-base font-semibold">
        {localize('com_ui_artifact_run_title')}
      </h3>
      <p data-testid="artifact-run-bundler">
        {bundlerHost != null
          ? localize('com_ui_artifact_run_sent_to', { 0: bundlerHost })
          : localize('com_ui_artifact_run_checking')}
      </p>
      {sourceHosts.length > 0 && (
        <div className="flex flex-col gap-1">
          <p data-testid="artifact-run-hosts">
            {localize('com_ui_artifact_run_may_load', { 0: sourceHosts.join(', ') })}
          </p>
          <p className="text-text-secondary">{localize('com_ui_artifact_run_hosts_note')}</p>
        </div>
      )}
      <div>
        <Button variant="submit" onClick={onRun} disabled={bundlerHost == null}>
          <Play className="size-4" aria-hidden="true" />
          {localize('com_ui_artifact_run')}
        </Button>
      </div>
      <pre
        aria-label={localize('com_ui_code')}
        tabIndex={0}
        className="min-h-0 flex-1 overflow-auto whitespace-pre rounded-lg border border-border-light bg-surface-secondary p-3 font-mono text-xs text-text-primary"
      >
        <code>{code}</code>
      </pre>
    </section>
  );
}
