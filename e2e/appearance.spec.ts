import { expect, test, type Page } from '@playwright/test';
import { envelopeSchema, pageSchema, projectListItemWireSchema } from '@taskoid/contract';
import { encodePublicId } from '@taskoid/domain';

test('localizes the shell, restores appearance after reload and keeps a long sidebar usable', async ({ page }) => {
  await page.goto('/login');
  await page.getByLabel('email').fill('demo@taskoid.test');
  await page.getByLabel('password').fill('demo-taskoid-1234');
  await page.getByRole('button', { name: 'sign in', exact: true }).click();
  await page.getByRole('link', { name: 'Tasks', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Tasks', exact: true })).toBeVisible();

  await page.getByRole('button', { name: 'Switch tenant' }).click();
  await page.getByRole('menuitemradio', { name: 'Polski', exact: true }).check();
  await page.getByRole('menuitemradio', { name: 'Kompaktowy', exact: true }).check();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('heading', { name: 'Zadania', exact: true })).toBeVisible();
  await expect(page.getByRole('main').getByRole('button', { name: 'Dodaj zadanie', exact: true })).toBeVisible();
  await page.getByRole('link', { name: 'Ustawienia', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Ustawienia', exact: true })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Wygląd', exact: true })).toBeVisible();
  await page.goto('/app/nie-ma-takiej-strony');
  await expect(page.getByRole('heading', { name: 'Nie znaleziono strony', exact: true })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Wróć do obszaru roboczego' })).toHaveAttribute('href', '/app');
  await page.goto('/app/settings');
  await page.reload();
  await expect(page.locator('html')).toHaveAttribute('lang', 'pl');
  await expect(page.getByRole('button', { name: 'Kompaktowy', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await page.getByRole('button', { name: 'English', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Settings', exact: true })).toBeVisible();
  await expect(page.getByRole('navigation', { name: 'Main', exact: true })).toBeVisible();
  await expectLongProjectListToFit(page);
});

test('the mobile drawer opens the project list and every authenticated page fits a 390px viewport', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  for (const route of ['/register', '/forgot-password', '/reset-password', '/login']) {
    await page.goto(route, { waitUntil: 'domcontentloaded' });
    await expect(page.getByRole('heading', { name: 'taskoid', exact: true })).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390);
  }
  await page.getByLabel('email').fill('demo@taskoid.test');
  await page.getByLabel('password').fill('demo-taskoid-1234');
  await page.getByRole('button', { name: 'sign in', exact: true }).click();
  await page.getByRole('button', { name: 'Open sidebar', exact: true }).click();
  const nav = page.getByRole('navigation', { name: 'Main', exact: true });
  await expect(nav.getByRole('button', { name: 'Projects', exact: true })).toBeVisible();
  const inbox = nav.getByRole('link', { name: /^Inbox\b/i });
  await expect(inbox).toHaveAttribute('href', '/app/inbox');
  await inbox.click();
  await expect(page.getByRole('heading', { name: 'Inbox', exact: true })).toBeVisible();
  await expect(nav).toBeHidden();
  for (const route of ['/app', '/app/tasks', '/app/inbox', '/app/today', '/app/upcoming', '/app/board', '/app/team-board', '/app/members', '/app/settings', '/app/settings/domains', '/app/settings/staff']) {
    await page.goto(route, { waitUntil: 'domcontentloaded' });
    await expect(page.getByRole('main').getByRole('heading', { level: 1 })).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390);
    if (route === '/app/settings') await expect(page.getByRole('button', { name: 'Add task', exact: true })).toHaveCount(0);
    if (route === '/app/today') {
      await page.getByRole('button', { name: 'Add task', exact: true }).last().click();
      const sheet = page.getByRole('dialog', { name: 'Quick add' });
      await expect(sheet.getByLabel('New task title')).toBeFocused();
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390);
      await page.keyboard.press('Escape');
      await expect(sheet).toBeHidden();
    }
  }
});

const expectLongProjectListToFit = async (page: Page) => {
  const longName = 'X'.repeat(120);
  await page.route(/\/api\/v1\/projects(?:\?|$)/, async (route) => {
    const response = await route.fetch();
    const result = envelopeSchema(pageSchema(projectListItemWireSchema)).parse(await response.json());
    const inbox = result.ok ? result.data.items.find(({ isInbox }) => isInbox) : undefined;
    if (!inbox) throw new Error('Expected seeded Inbox');
    const projects = Array.from({ length: 40 }, (_, i) => ({
      ...inbox,
      id: encodePublicId('prj', `019b0000-0000-7000-8000-${String(i + 1).padStart(12, '0')}`),
      isInbox: false,
      name: i === 39 ? longName : `Test project ${i + 1}`,
      openTaskCount: 0,
    }));
    await route.fulfill({ response, json: { ok: true, data: { items: [inbox, ...projects], nextCursor: null } } });
  });

  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: 844 });
    await page.goto('/app');
    if (width === 390) await page.getByRole('button', { name: 'Open sidebar' }).click();
    const mainNav = page.getByRole('navigation', { name: 'Main', exact: true });
    const settings = page.getByRole('navigation', { name: 'Workspace', exact: true }).getByRole('link', { name: 'Settings' });
    const project = mainNav.getByRole('link', { name: new RegExp(longName) });
    await expect(project).toBeAttached();
    await expect(project).not.toBeInViewport();
    await expect(settings).toBeInViewport({ ratio: 1 });
    await project.scrollIntoViewIfNeeded();
    await expect(project).toBeInViewport({ ratio: 1 });
    await expect(settings).toBeInViewport({ ratio: 1 });
    expect(await mainNav.evaluate((nav) => nav.scrollTop)).toBeGreaterThan(0);

    if (width === 390) {
      await project.click();
      const title = page.getByRole('heading', { name: longName, exact: true });
      await expect(title).toBeVisible();
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390);
      expect(await title.evaluate((node) => node.scrollWidth)).toBeLessThanOrEqual(390);
    }
  }
};
