import { expect } from '@playwright/test';
import type { Page } from '@playwright/test';
import {
  MOCK_ENDPOINTS,
  NEW_CHAT_PATH,
  messagesView,
  selectMockEndpoint,
  sendMessageAndWaitForCompletion,
} from './helpers';

/**
 * Sends a reply with an artifact, waits for it to be saved, opens it, and switches the panel to the
 * Code view. The panel opens each artifact on its preview, and the saved reply can still replace
 * the artifact once more as it settles, so the Code view is chosen until it stays chosen.
 */
export async function openCodeView(page: Page, marker: string, title: string) {
  await page.goto(NEW_CHAT_PATH, { timeout: 10000 });
  await selectMockEndpoint(page, MOCK_ENDPOINTS[0]);
  const response = await sendMessageAndWaitForCompletion(page, marker);
  expect(response.ok()).toBeTruthy();

  await messagesView(page)
    .getByRole('button', { name: new RegExp(`^${title}\\b`) })
    .click();
  const panel = page.getByRole('region', { name: title });
  await expect(panel).toBeVisible();
  const code = panel.getByRole('radio', { name: 'Code' });
  const editor = panel.locator('.monaco-editor');
  await expect(async () => {
    if (!(await code.isChecked())) {
      await code.click();
    }
    await expect(editor).toBeVisible({ timeout: 10000 });
    await page.waitForTimeout(1000);
    await expect(code).toBeChecked({ timeout: 100 });
    await expect(editor).toBeVisible({ timeout: 100 });
  }).toPass({ timeout: 60000 });
  return { panel, editor };
}
