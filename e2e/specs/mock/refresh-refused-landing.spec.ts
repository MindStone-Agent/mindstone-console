import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';
import { withMongo } from './db';
import { NEW_CHAT_PATH } from './helpers';

/**
 * A session the server refuses to refresh lands on sign-in (console #316): once, with no loop of
 * refresh requests and no error toast. The local refresh answers an account that no longer exists
 * with the unknown-session answer (401, where it used to redirect to /login), and a banned account
 * with exactly the same bytes, so one landing covers both. The second row has the server's answer
 * for an unknown session, byte for byte, at the refresh route.
 */

const PASSWORD = 'refused-landing-password-1';

async function signInFreshUser(page: Page, label: string) {
  const email = `refused-${label}-${Date.now()}@example.com`;
  const register = await page.request.post('/api/auth/register', {
    data: { email, name: label, password: PASSWORD, confirm_password: PASSWORD },
  });
  expect(register.ok(), 'the e2e server registers the row user').toBeTruthy();
  const login = await page.request.post('/api/auth/login', { data: { email, password: PASSWORD } });
  expect(login.ok(), 'the row user signs in').toBeTruthy();
  await page.goto(NEW_CHAT_PATH, { timeout: 15000 });
  await expect(page).not.toHaveURL(/\/login/);
  return email;
}

/** Counts refresh requests from now on. */
function countRefreshes(page: Page) {
  const seen: string[] = [];
  page.on('request', (request) => {
    if (request.method() === 'POST' && request.url().includes('/api/auth/refresh')) {
      seen.push(request.url());
    }
  });
  return seen;
}

/**
 * Each page load may ask once and retry once: the page that was refused, then the sign-in page's
 * own load. A loop would keep asking, or bounce away from sign-in.
 */
const MAX_REFRESHES = 4;

async function expectSignInWithoutLoop(page: Page, refreshes: string[]) {
  await page.waitForURL(/\/login/, { timeout: 15000 });
  // Settled: no refresh for 1.5 s (the sign-in page's own load may ask once and retry once).
  for (let last = -1; last !== refreshes.length; ) {
    last = refreshes.length;
    await page.waitForTimeout(1500);
  }
  const settledAt = refreshes.length;
  // Stay a while: a loop would keep refreshing or bounce away from sign-in.
  await page.waitForTimeout(3000);
  await expect(page).toHaveURL(/\/login/);
  expect(refreshes.length, 'no refresh once sign-in has settled').toBe(settledAt);
  expect(refreshes.length, 'at most a refresh and its retry per page load').toBeLessThanOrEqual(
    MAX_REFRESHES,
  );
  await expect(page.locator('.toast-root'), 'no error toast').toHaveCount(0);
  await expect(page.getByTestId('login-button')).toBeVisible();
}

test.describe('a refused session refresh lands on sign-in (console #316)', () => {
  test.use({ storageState: { cookies: [], origins: [] } });

  test('the account no longer exists: a full page load lands on sign-in once, with no toast', async ({
    page,
  }) => {
    const email = await signInFreshUser(page, 'gone');
    await withMongo(async (db) => {
      await db.collection('users').deleteOne({ email });
    });
    const refreshes = countRefreshes(page);
    const answers: number[] = [];
    page.on('response', (response) => {
      if (response.url().includes('/api/auth/refresh')) {
        answers.push(response.status());
      }
    });
    await page.reload({ timeout: 15000 });
    await expectSignInWithoutLoop(page, refreshes);
    expect(answers[0], 'the refresh answers 401, not a redirect').toBe(401);
  });

  test("the unknown-session answer (a banned account's too): 401, then 403 on the retry, lands on sign-in", async ({
    page,
  }) => {
    await signInFreshUser(page, 'unknown');
    await page.route('**/api/auth/refresh*', (route) =>
      route.request().url().includes('retry=true')
        ? route.fulfill({ status: 403, contentType: 'text/html', body: 'No session found' })
        : route.fulfill({
            status: 401,
            contentType: 'text/html',
            body: 'Refresh token expired or not found for this user',
          }),
    );
    const refreshes = countRefreshes(page);
    await page.reload({ timeout: 15000 });
    await expectSignInWithoutLoop(page, refreshes);
  });
});
