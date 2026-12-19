import { expect, type Page } from '@playwright/test';
import { envelopeSchema, pageSchema, projectListItemWireSchema } from '@taskoid/contract';
import { encodePublicId } from '@taskoid/domain';

import { test } from './demo-session.js';

const switchToPolishAndCompactFromTheMenu = async (page: Page) => {
  await page.goto('/app/tasks');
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
};

const restoreAppearanceAfterReload = async (page: Page) => {
  await page.goto('/app/settings');
  await page.getByRole('button', { name: 'Polski', exact: true }).click();
  await page.getByRole('button', { name: 'Kompaktowy', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Ustawienia', exact: true })).toBeVisible();
  await page.reload();
  await expect(page.locator('html')).toHaveAttribute('lang', 'pl');
  await expect(page.getByRole('button', { name: 'Kompaktowy', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await page.getByRole('button', { name: 'English', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Settings', exact: true })).toBeVisible();
  await expect(page.getByRole('navigation', { name: 'Main', exact: true })).toBeVisible();
};

const appearanceScenarios: readonly { title: string; run: (page: Page) => Promise<void> }[] = [
  { title: 'switches the shell and pages to Polish and compact from the workspace menu', run: switchToPolishAndCompactFromTheMenu },
  { title: 'restores Polish and compact after a reload and switches back to English', run: restoreAppearanceAfterReload },
];

for (const { title, run } of appearanceScenarios) {
  test(title, async ({ page, demoSession }) => {
    await page.context().addCookies(demoSession);
    await run(page);
  });
}

const expectToFitMobileWidth = async (page: Page) => {
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390);
};

const expectPublicPageToFit = (route: string) => async (page: Page) => {
  await page.goto(route);
  await expect(page.getByRole('heading', { name: 'taskoid', exact: true })).toBeVisible();
  await expectToFitMobileWidth(page);
};

const expectAppPageToFit = (route: string, extra?: (page: Page) => Promise<void>) => async (page: Page) => {
  await page.goto(route);
  await expect(page.getByRole('main').getByRole('heading', { level: 1 })).toBeVisible();
  await expectToFitMobileWidth(page);
  await extra?.(page);
};

const expectQuickAddSheetToFit = async (page: Page) => {
  await page.getByRole('button', { name: 'Add task', exact: true }).last().click();
  const sheet = page.getByRole('dialog', { name: 'Quick add' });
  await expect(sheet.getByLabel('New task title')).toBeFocused();
  await expectToFitMobileWidth(page);
  await page.keyboard.press('Escape');
  await expect(sheet).toBeHidden();
};

const expectDrawerToOpenProjectsAndCloseOnNavigation = async (page: Page) => {
  await page.goto('/app');
  await page.getByRole('button', { name: 'Open sidebar', exact: true }).click();
  const nav = page.getByRole('navigation', { name: 'Main', exact: true });
  await expect(nav.getByRole('button', { name: 'Projects', exact: true })).toBeVisible();
  const inbox = nav.getByRole('link', { name: /^Inbox\b/i });
  await expect(inbox).toHaveAttribute('href', '/app/inbox');
  await inbox.click();
  await expect(page.getByRole('heading', { name: 'Inbox', exact: true })).toBeVisible();
  await expect(nav).toBeHidden();
};

const LONG_NAME = 'X'.repeat(120);

const expectLongProjectListToFit = (width: number) => async (page: Page) => {
  await page.route(/\/api\/v1\/projects(?:\?|$)/, async (route) => {
    const response = await route.fetch();
    const result = envelopeSchema(pageSchema(projectListItemWireSchema)).parse(await response.json());
    const inbox = result.ok ? result.data.items.find(({ isInbox }) => isInbox) : undefined;
    if (!inbox) throw new Error('Expected seeded Inbox');
    const projects = Array.from({ length: 40 }, (_, i) => ({
      ...inbox,
      id: encodePublicId('prj', `019b0000-0000-7000-8000-${String(i + 1).padStart(12, '0')}`),
      isInbox: false,
      name: i === 39 ? LONG_NAME : `Test project ${i + 1}`,
      openTaskCount: 0,
    }));
    await route.fulfill({ response, json: { ok: true, data: { items: [inbox, ...projects], nextCursor: null } } });
  });

  await page.setViewportSize({ width, height: 844 });
  await page.goto('/app');
  if (width === 390) await page.getByRole('button', { name: 'Open sidebar' }).click();
  const mainNav = page.getByRole('navigation', { name: 'Main', exact: true });
  const settings = page.getByRole('navigation', { name: 'Workspace', exact: true }).getByRole('link', { name: 'Settings' });
  const project = mainNav.getByRole('link', { name: new RegExp(LONG_NAME) });
  await expect(project).toBeAttached();
  await expect(project).not.toBeInViewport();
  await expect(settings).toBeInViewport({ ratio: 1 });
  await project.scrollIntoViewIfNeeded();
  await expect(project).toBeInViewport({ ratio: 1 });
  await expect(settings).toBeInViewport({ ratio: 1 });
  expect(await mainNav.evaluate((nav) => nav.scrollTop)).toBeGreaterThan(0);

  if (width === 390) {
    await project.click();
    const title = page.getByRole('heading', { name: LONG_NAME, exact: true });
    await expect(title).toBeVisible();
    await expectToFitMobileWidth(page);
    expect(await title.evaluate((node) => node.scrollWidth)).toBeLessThanOrEqual(390);
  }
};

const APP_PAGES: readonly (readonly [string, ((page: Page) => Promise<void>)?])[] = [
  ['/app'],
  ['/app/tasks'],
  ['/app/inbox'],
  ['/app/today', expectQuickAddSheetToFit],
  ['/app/upcoming'],
  ['/app/board'],
  ['/app/team-board'],
  ['/app/members'],
  ['/app/settings', (page) => expect(page.getByRole('button', { name: 'Add task', exact: true })).toHaveCount(0)],
  ['/app/settings/domains'],
  ['/app/settings/staff'],
];

const mobileScenarios: readonly { title: string; signedIn: boolean; run: (page: Page) => Promise<void> }[] = [
  ...['/register', '/forgot-password', '/reset-password', '/login'].map((route) => ({
    title: `${route} fits a 390px viewport`,
    signedIn: false,
    run: expectPublicPageToFit(route),
  })),
  { title: 'the mobile drawer opens the project list and closes on navigation', signedIn: true, run: expectDrawerToOpenProjectsAndCloseOnNavigation },
  ...APP_PAGES.map(([route, extra]) => ({ title: `${route} fits a 390px viewport`, signedIn: true, run: expectAppPageToFit(route, extra) })),
  { title: 'a long project list scrolls inside the 1440px sidebar', signedIn: true, run: expectLongProjectListToFit(1440) },
  { title: 'a long project list scrolls inside the 390px drawer and its page fits', signedIn: true, run: expectLongProjectListToFit(390) },
];

for (const { title, signedIn, run } of mobileScenarios) {
  test(title, async ({ page, demoSession }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    if (signedIn) await page.context().addCookies(demoSession);
    await run(page);
  });
}
