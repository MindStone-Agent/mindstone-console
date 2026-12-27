#!/usr/bin/env node
/**
 * Renders a few diagrams with the repository's own mermaid build in headless
 * Chromium and writes the raw SVG that mermaid returns, before any sanitizing,
 * to client/src/utils/__tests__/__roundtrip__/. The mermaid round-trip rows
 * (client/src/utils/__tests__/roundtrip.dompurify.test.ts) sanitize these files.
 *
 * The page is about:blank with the diagram frame's own script inlined (the one the
 * Console builds from mermaid, `client/scripts/mermaid-frame-source.mjs`), so nothing
 * is fetched. The flowchart settings mirror the Console's
 * (`artifactFlowchartConfig` and `inlineFlowchartConfig` in client/src/utils/mermaid.ts).
 * Mermaid ids are fixed per diagram, so a rerun with the same mermaid version
 * writes the same files. Run it from the repository root:
 *
 *   node scripts/roundtrip/capture-mermaid-svg.mjs
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildMermaidFrameSource } from '../../client/scripts/mermaid-frame-source.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const OUT = join(ROOT, 'client/src/utils/__tests__/__roundtrip__');
const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const { code: MERMAID } = await buildMermaidFrameSource();

const base = {
  curve: 'basis',
  nodeSpacing: 50,
  rankSpacing: 50,
  diagramPadding: 8,
  useMaxWidth: true,
  padding: 15,
  wrappingWidth: 200,
};

const DIAGRAMS = [
  {
    file: 'mermaid-flowchart-html-labels.svg',
    flowchart: { ...base, htmlLabels: true },
    source: [
      'flowchart LR',
      '  A["Upload &amp; parse"] --> B{"Is it <b>safe</b>?"}',
      '  B -->|yes| C[Render preview]',
      '  B -->|no| D[Reject]',
      '  subgraph S[Pipeline]',
      '    C --> E((Done))',
      '  end',
      '  click C href "https://example.com/docs" "Docs"',
    ].join('\n'),
  },
  {
    file: 'mermaid-flowchart-svg-labels.svg',
    flowchart: { ...base, htmlLabels: false },
    source: [
      'flowchart TD',
      '  A[Start] --> B[Read the file]',
      '  B --> C{Valid?}',
      '  C -->|yes| D[Show it]',
      '  C -->|no| E[Explain why]',
    ].join('\n'),
  },
  {
    file: 'mermaid-sequence.svg',
    flowchart: { ...base, htmlLabels: true },
    source: [
      'sequenceDiagram',
      '  participant U as User',
      '  participant C as Console',
      '  U->>C: upload report.docx',
      '  C-->>U: preview with <b>bold</b> and a<br/>break',
      '  Note over U,C: sanitized before render',
    ].join('\n'),
  },
];

mkdirSync(OUT, { recursive: true });
const browser = await chromium.launch({ headless: true });
try {
  const page = await browser.newPage({ viewport: { width: 1200, height: 900 } });
  await page.goto('about:blank');
  await page.addScriptTag({ content: MERMAID });
  for (const [index, diagram] of DIAGRAMS.entries()) {
    const svg = await page.evaluate(
      async ({ source, flowchart, id }) => {
        const mermaid = window.mermaid;
        mermaid.initialize({
          startOnLoad: false,
          theme: 'default',
          securityLevel: 'strict',
          flowchart,
        });
        const { svg } = await mermaid.render(id, source);
        return svg;
      },
      { source: diagram.source, flowchart: diagram.flowchart, id: `roundtrip-${index}` },
    );
    writeFileSync(join(OUT, diagram.file), `${svg}\n`);
    console.log(`wrote ${diagram.file} (${svg.length} chars)`);
  }
} finally {
  await browser.close();
}
