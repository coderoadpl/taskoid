import { expect, test, type Page } from '@playwright/test';

import { API_ROUTES } from '@taskoid/contract';

test.use({ timezoneId: 'Europe/Warsaw' });

const NOW = new Date('2026-11-29T12:00:00+01:00');

const signIn = async (page: Page): Promise<void> => {
  await page.goto('/login');
  await page.locator('#login-email').fill('demo@taskoid.test');
  await page.locator('#login-password').fill('demo-taskoid-1234');
  await page.getByRole('button', { name: /sign in/i }).click();
  await expect(page.getByRole('button', { name: 'Switch tenant' })).toContainText('Acme');
};

const quickCreate = async (page: Page, text: string): Promise<void> => {
  const response = await page.request.post(API_ROUTES.tasksQuick.path, {
    headers: { origin: new URL(page.url()).origin },
    data: { text, mode: 'create', referenceInstant: NOW.toISOString(), timezone: 'Europe/Warsaw', locale: 'pl' },
  });
  expect(response.status(), await response.text()).toBe(200);
};

test('Today splits overdue from today and Upcoming groups the next seven days, from the sidebar', async ({ page }) => {
  await page.clock.setFixedTime(NOW);
  await signIn(page);
  const run = Date.now().toString(36);
  const title = (name: string) => `${name} ${run}`;
  for (const text of [
    `${title('Zaległe')} 2026-11-26`, `${title('Bieżące')} dziś`, `${title('Termin')} {dziś}`, `${title('Jutrzejsze')} jutro o 9`, `${title('Środowe')} 2026-12-02`,
    `${title('Później')} 2026-12-07`,
  ]) await quickCreate(page, text);
  // The pinned clock never lets cached lists go stale, so the shell starts over to read the new tasks.
  await page.reload();

  const nav = page.getByRole('navigation', { name: 'Main', exact: true });
  await expect(nav.getByRole('link', { name: /^Inbox/ })).toBeVisible();
  await nav.getByRole('link', { name: /^Today/ }).click();
  await expect(page.getByRole('heading', { name: 'Today', level: 1 })).toBeVisible();
  const overdue = page.getByRole('region', { name: 'Overdue' });
  const today = page.getByRole('region', { name: 'Today · Sun 29 Nov' });
  await expect(overdue.getByText(title('Zaległe'), { exact: true })).toBeVisible();
  await expect(overdue.getByRole('listitem').filter({ hasText: title('Zaległe') })).toContainText('26 Nov');
  await expect(today.getByText(title('Bieżące'), { exact: true })).toBeVisible();
  await expect(today.getByText(title('Termin'), { exact: true })).toBeVisible();
  await expect(page.getByText(title('Jutrzejsze'), { exact: true })).toHaveCount(0);

  await nav.getByRole('link', { name: 'Upcoming', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Upcoming', level: 1 })).toBeVisible();
  await expect(page.getByRole('heading', { level: 2 })).toHaveText([
    'Today · Sun 29 Nov', 'Tomorrow · Mon 30 Nov', 'Tue 1 Dec', 'Wed 2 Dec', 'Thu 3 Dec', 'Fri 4 Dec', 'Sat 5 Dec',
  ]);
  await expect(page.getByRole('region', { name: 'Tomorrow · Mon 30 Nov' }).getByText(title('Jutrzejsze'), { exact: true })).toBeVisible();
  await expect(page.getByRole('region', { name: 'Wed 2 Dec' }).getByText(title('Środowe'), { exact: true })).toBeVisible();
  await expect(page.getByText(title('Zaległe'), { exact: true })).toHaveCount(0);
  await expect(page.getByText(title('Później'), { exact: true })).toHaveCount(0);
});
