import { expect, test } from '@playwright/test';
import type { Locator, Page } from '@playwright/test';

/**
 * The Theme and Color mode picker on the signed-out pages (console #154) must never cover what the page
 * is for. With its visible labels it wraps to two rows on a small phone, so it sits in the page's flow
 * below the content rather than absolutely over the page. Checked at 320x568 on every page that shows
 * it: sign-in, forgot password (both in AuthLayout) and email verification (its own layout).
 */
test.use({ storageState: { cookies: [], origins: [] }, viewport: { width: 320, height: 568 } });

/** `target`'s center belongs to it (nothing is painted over it), and `content` and the picker never overlap. */
async function expectPickerClear(page: Page, target: Locator, content: Locator, what: string) {
  const picker = page.getByTestId('ms-compact-appearance');
  await expect(picker).toBeVisible();
  await expect(target).toBeVisible();

  await target.scrollIntoViewIfNeeded();
  const onTop = await target.evaluate((el) => {
    const rect = el.getBoundingClientRect();
    const hit = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2);
    return hit !== null && (hit === el || el.contains(hit));
  });
  expect(onTop, `nothing covers ${what}`).toBe(true);

  const contentBox = await content.boundingBox();
  const pickerBox = await picker.boundingBox();
  expect(contentBox && pickerBox, 'both have a box').toBeTruthy();
  if (contentBox && pickerBox) {
    const overlaps =
      contentBox.x < pickerBox.x + pickerBox.width &&
      pickerBox.x < contentBox.x + contentBox.width &&
      contentBox.y < pickerBox.y + pickerBox.height &&
      pickerBox.y < contentBox.y + contentBox.height;
    expect(overlaps, `the picker does not overlap ${what}`).toBe(false);
  }
}

test('sign-in page at 320x568: the appearance picker leaves the form usable', async ({ page }) => {
  await page.goto('/login');
  await expectPickerClear(
    page,
    page.getByTestId('login-button'),
    page.locator('form').first(),
    'the sign-in form and its Continue button',
  );
});

test('forgot-password page at 320x568: the appearance picker leaves the form usable', async ({
  page,
}) => {
  // The form shows only where e-mail is configured; the mock server has none, so say it has.
  await page.route('**/api/config', async (route) => {
    const response = await route.fetch();
    await route.fulfill({ json: { ...(await response.json()), emailEnabled: true } });
  });
  await page.goto('/forgot-password');
  await expectPickerClear(
    page,
    page.getByRole('button', { name: 'Continue with password reset' }),
    page.getByRole('form', { name: 'Password reset form' }),
    'the password reset form and its Continue button',
  );
});

test('forgot-password page with no e-mail at 320x568: the appearance picker leaves the message readable', async ({
  page,
}) => {
  await page.goto('/forgot-password');
  const message = page.getByRole('main').getByRole('alert');
  await expect(message).toContainText('Password reset needs e-mail; ask an Admin.');
  await expect(page.getByRole('form', { name: 'Password reset form' })).toHaveCount(0);
  await expectPickerClear(page, message, message, 'the reset message');
});

test('email verification page at 320x568: the appearance picker leaves the message readable', async ({
  page,
}) => {
  // With no token in the link, the page says so and offers nothing else to click.
  await page.goto('/verify');
  const heading = page.getByRole('heading', { level: 1 });
  await expect(heading).not.toHaveText(/in progress/i, { timeout: 15_000 });
  await expectPickerClear(page, heading, heading, 'the verification message');
});
