import { expect, test, type Page } from '@playwright/test';
import { API_ROUTES, envelopeSchema, pageSchema, projectListItemWireSchema } from '@taskoid/contract';

import { pressPaletteShortcut } from './palette-shortcut.js';

const signIn = async (page: Page) => {
  await page.goto('/login');
  await page.locator('#login-email').fill('demo@taskoid.test');
  await page.locator('#login-password').fill('demo-taskoid-1234');
  await page.getByRole('button', { name: /sign in/i }).click();
  await expect(page.getByRole('button', { name: 'Switch tenant' })).toContainText('Acme');
};

const LETTERS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';
const stampKey = (stamp: number, suffix: string) =>
  Array.from({ length: 6 - suffix.length }, (_, place) => LETTERS[Math.floor(stamp / LETTERS.length ** place) % LETTERS.length]).join('') + suffix;

const startsWith = (name: string) => new RegExp(`^${name}`, 'u');

const fillProject = async (page: Page, title: string, name: string, key: string) => {
  const dialog = page.getByRole('dialog', { name: title });
  await dialog.getByRole('textbox', { name: 'Name' }).fill(name);
  await dialog.getByRole('textbox', { name: 'Key' }).fill(key);
  return dialog;
};

const listProjects = async (page: Page) => {
  const response = await page.request.get(API_ROUTES.projects.path);
  const body = envelopeSchema(pageSchema(projectListItemWireSchema)).parse(await response.json());
  if (!body.ok) throw new Error('Project list failed');
  return body.data.items;
};

test('projects: create a top-level project and a nested subproject, then rename, recolor and reparent it across a reload', async ({ page }) => {
  await signIn(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  const stamp = Date.now();
  const pillars = `Pillars ${stamp}`;
  const health = `Health ${stamp}`;
  const fitness = `Fitness ${stamp}`;
  const other = `Other ${stamp}`;
  const nav = page.getByRole('navigation', { name: 'Main', exact: true });

  await page.goto('/app/tasks');
  await nav.getByRole('button', { name: 'Add project' }).click();
  const created = page.waitForResponse((response) => response.request().method() === 'POST' && response.url().endsWith(API_ROUTES.projectCreate.path));
  await (await fillProject(page, 'New project', pillars, stampKey(stamp, 'P'))).getByRole('button', { name: 'Create project' }).click();
  expect((await created).status()).toBe(200);
  await expect(page).toHaveURL(/\/app\/tasks\?project=prj_/u);
  await expect(page.getByRole('heading', { name: pillars })).toBeVisible();
  const pillarsId = new URL(page.url()).searchParams.get('project');

  await page.getByRole('button', { name: 'Subproject' }).click();
  const subproject = page.getByRole('dialog', { name: 'New project' });
  await expect(subproject.getByRole('combobox', { name: 'Parent project' })).toHaveText(pillars);
  await fillProject(page, 'New project', health, stampKey(stamp, 'H'));
  await subproject.getByRole('button', { name: 'Create project' }).click();
  await expect(page.getByRole('heading', { name: health })).toBeVisible();
  await expect(nav.getByRole('link', { name: startsWith(health) })).toBeVisible();
  await nav.getByRole('button', { name: `Collapse ${pillars}` }).click();
  await expect(nav.getByRole('link', { name: startsWith(health) })).toBeHidden();
  await nav.getByRole('button', { name: `Expand ${pillars}` }).click();

  await pressPaletteShortcut(page);
  const palette = page.getByRole('dialog', { name: 'Command palette' });
  await palette.getByRole('combobox').fill('New project');
  await palette.getByRole('option', { name: 'New project', exact: true }).click();
  await (await fillProject(page, 'New project', other, stampKey(stamp, 'O'))).getByRole('button', { name: 'Create project' }).click();
  await expect(page.getByRole('heading', { name: other })).toBeVisible();

  await nav.getByRole('link', { name: startsWith(health) }).hover();
  await nav.getByRole('button', { name: `Edit ${health}` }).click();
  const edit = page.getByRole('dialog', { name: 'Edit project' });
  await edit.getByRole('textbox', { name: 'Name' }).fill(fitness);
  await edit.getByRole('radio', { name: 'Violet' }).click();
  await edit.getByRole('combobox', { name: 'Parent project' }).click();
  await page.getByRole('option', { name: other, exact: true }).click();
  const saved = page.waitForResponse((response) => response.request().method() === 'PATCH' && response.url().includes('/api/v1/projects/'));
  await edit.getByRole('button', { name: 'Save' }).click();
  expect((await saved).status()).toBe(200);
  await expect(edit).toBeHidden();

  await page.reload();
  await expect(nav.getByRole('button', { name: `Collapse ${other}` })).toBeVisible();
  await expect(nav.getByRole('link', { name: startsWith(fitness) })).toBeVisible();
  await expect(nav.getByRole('button', { name: `Collapse ${pillars}` })).toHaveCount(0);
  const projects = await listProjects(page);
  const otherId = projects.find((project) => project.name === other)?.id;
  expect(projects.find((project) => project.name === fitness)).toMatchObject({ color: 'violet', parentId: otherId });
  expect(projects.find((project) => project.name === pillars)).toMatchObject({ id: pillarsId, parentId: null });
});

test('projects: the edit dialog fits a 390px phone and renames the open project', async ({ page }) => {
  await signIn(page);
  const stamp = Date.now();
  const name = `Phone ${stamp}`;
  const response = await page.request.post(API_ROUTES.projectCreate.path, {
    headers: { origin: new URL(page.url()).origin },
    data: { key: stampKey(stamp, 'M'), name },
  });
  expect(response.status(), await response.text()).toBe(200);
  const id = (await listProjects(page)).find((project) => project.name === name)?.id;

  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`/app/tasks?project=${id}`);
  await page.getByRole('button', { name: 'Edit project' }).click();
  const dialog = page.getByRole('dialog', { name: 'Edit project' });
  const box = await dialog.boundingBox();
  expect(box === null ? null : { left: box.x >= 0, right: box.x + box.width <= 390 }).toEqual({ left: true, right: true });
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390);
  await dialog.getByRole('textbox', { name: 'Name' }).fill(`${name} renamed`);
  await dialog.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByRole('heading', { name: `${name} renamed` })).toBeVisible();
});
