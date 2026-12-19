import { expect, test as base, type Cookie } from '@playwright/test';

export const test = base.extend<object, { demoSession: Cookie[] }>({
  demoSession: [
    async ({ browser }, use, workerInfo) => {
      const { baseURL } = workerInfo.project.use;
      const page = await browser.newPage(baseURL === undefined ? {} : { baseURL });
      await page.goto('/login');
      await page.getByLabel('email').fill('demo@taskoid.test');
      await page.getByLabel('password').fill('demo-taskoid-1234');
      await page.getByRole('button', { name: 'sign in', exact: true }).click();
      await expect(page.getByRole('navigation', { name: 'Main', exact: true })).toBeVisible();
      const cookies = await page.context().cookies();
      await page.close();
      await use(cookies);
    },
    { scope: 'worker' },
  ],
});
