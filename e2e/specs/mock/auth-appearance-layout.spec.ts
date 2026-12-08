import { expect, test } from '@playwright/test';

/**
 * The Theme and Color mode picker on the sign-in page (console #154) must never cover the form. With
 * its visible labels it wraps to two rows on a small phone, so it sits in the page's flow below the
 * form rather than absolutely over the page.
 */
test.use({ storageState: { cookies: [], origins: [] }, viewport: { width: 320, height: 568 } });

test('sign-in page at 320x568: the appearance picker leaves the form usable', async ({ page }) => {
  await page.goto('/login');
  const picker = page.getByTestId('ms-compact-appearance');
  await expect(picker).toBeVisible();
  const form = page.locator('form').first();
  const button = page.getByTestId('login-button');
  await expect(button).toBeVisible();

  // The point at the center of Continue belongs to the button, not to the picker.
  await button.scrollIntoViewIfNeeded();
  const onTop = await button.evaluate((el) => {
    const rect = el.getBoundingClientRect();
    const hit = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2);
    return hit !== null && (hit === el || el.contains(hit));
  });
  expect(onTop, 'nothing covers the Continue button').toBe(true);

  // The picker and the form don't overlap anywhere.
  const formBox = await form.boundingBox();
  const pickerBox = await picker.boundingBox();
  expect(formBox && pickerBox, 'both have a box').toBeTruthy();
  if (formBox && pickerBox) {
    const overlaps =
      formBox.x < pickerBox.x + pickerBox.width &&
      pickerBox.x < formBox.x + formBox.width &&
      formBox.y < pickerBox.y + pickerBox.height &&
      pickerBox.y < formBox.y + formBox.height;
    expect(overlaps, 'the picker does not overlap the sign-in form').toBe(false);
  }
});
