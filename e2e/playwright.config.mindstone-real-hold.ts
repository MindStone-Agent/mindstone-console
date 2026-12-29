import { defineConfig } from '@playwright/test';
import realGateway from './playwright.config.mindstone-real';

/**
 * The real-gateway rows that hold a turn (console #268): e2e/specs/mindstone-real/harness.spec.ts, whose rows use the
 * harness's hold-turns and turn-held controls. The same run as e2e/playwright.config.mindstone-real.ts, with the
 * harness started with E2E_REAL_HOLD_TURNS=1, so the gateway gets its turn pause. That config leaves this spec out,
 * and the rows that turn Users' agents on from the Console run there, without the pause, since the gateway refuses
 * to turn them on while it is set.
 *
 *   E2E_MSA_DIR=/path/to/MindStone-Agent npm run e2e:mindstone-real-hold
 */
const [gateway, ...servers] = [realGateway.webServer ?? []].flat();

export default defineConfig({
  ...realGateway,
  testMatch: 'harness.spec.ts',
  testIgnore: undefined,
  outputDir: 'specs/.test-results/mindstone-real-hold',
  webServer: [{ ...gateway, env: { ...gateway.env, E2E_REAL_HOLD_TURNS: '1' } }, ...servers],
});
