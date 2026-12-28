import { expect, test } from '@playwright/test';
import { NEW_CHAT_PATH } from '../specs/mock/helpers';
import { openCodeView } from '../specs/mock/code-view.helpers';

/**
 * The Console server's default Content Security Policy, enforced (`e2e/playwright.config.code-view.ts`
 * sets `CSP_ENABLED=true` and `CSP_REPORT_ONLY=false` and nothing else): the Code view's editor
 * and its workers load under it, and it allows workers from the install and `blob:` only.
 */

/* The editor's first load, its workers and a diagram take longer than the suite's default. */
test.describe.configure({ timeout: 120_000 });

const directive = (policy: string, name: string) =>
  policy
    .split(';')
    .map((part) => part.trim())
    .find((part) => part === name || part.startsWith(`${name} `));

test('the enforced default policy allows no data: workers, and the Code view opens under it', async ({
  page,
  baseURL,
}) => {
  const violations: string[] = [];
  await page.exposeFunction('reportViolation', (text: string) => violations.push(text));
  await page.addInitScript(() => {
    document.addEventListener('securitypolicyviolation', (event) => {
      (window as unknown as { reportViolation: (text: string) => void }).reportViolation(
        `${event.violatedDirective} ${event.blockedURI}`,
      );
    });
  });
  const workers: string[] = [];
  page.on('worker', (worker) => workers.push(worker.url()));

  const shell = await page.goto(NEW_CHAT_PATH, { timeout: 10000 });
  const headers = shell?.headers() ?? {};
  expect(headers['content-security-policy-report-only']).toBeUndefined();
  const policy = headers['content-security-policy'] ?? '';
  expect(directive(policy, 'worker-src')).toBe("worker-src 'self' blob:");

  const { editor } = await openCodeView(page, 'E2E_REACT_ARTIFACT_REPLY', 'E2E React Artifact');
  await expect(editor.locator('.view-lines')).toContainText('totals.length');

  const origin = new URL(baseURL ?? 'http://localhost').origin;
  await expect
    .poll(() => workers.filter((url) => /\/ts\.worker\.[\w-]+\.js$/.test(url)).length, {
      timeout: 30000,
    })
    .toBe(1);
  expect(workers.every((url) => url.startsWith(`${origin}/assets/code-editor/`))).toBe(true);
  expect(violations.filter((text) => /worker|script/.test(text))).toEqual([]);
});
