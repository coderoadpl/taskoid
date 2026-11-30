import { expect, test, type Page } from '@playwright/test';
import { z } from 'zod';

import { API_ROUTES } from '@taskoid/contract';

const signIn = async (page: Page): Promise<void> => {
  await page.goto('/login');
  await page.locator('#login-email').fill('demo@taskoid.test');
  await page.locator('#login-password').fill('demo-taskoid-1234');
  await page.getByRole('button', { name: /sign in/i }).click();
  await expect(page.getByRole('button', { name: 'Switch tenant' })).toContainText('Acme');
};

const LETTERS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';
const projectKey = (stamp: number, suffix: 'W' | 'S') =>
  Array.from({ length: 5 }, (_, place) => LETTERS[Math.floor(stamp / LETTERS.length ** place) % LETTERS.length]).join('') + suffix;

const created = z.object({ ok: z.literal(true), data: z.object({ id: z.string() }) });
const createdTask = z.object({ ok: z.literal(true), data: z.object({ task: z.object({ id: z.string() }) }) });

const createProject = async (page: Page, origin: string, key: string, name: string): Promise<string> => {
  const response = await page.request.post(API_ROUTES.projectCreate.path, { headers: { origin }, data: { key, name } });
  expect(response.status(), await response.text()).toBe(200);
  return created.parse(await response.json()).data.id;
};

const createTask = async (page: Page, origin: string, projectId: string, title: string): Promise<void> => {
  const response = await page.request.post(API_ROUTES.tasksCreate.path, { headers: { origin }, data: { title, projectId } });
  expect(response.status(), await response.text()).toBe(200);
  createdTask.parse(await response.json());
};

const linkTo = async (page: Page, projectId: string, title: string, epic: string): Promise<void> => {
  await page.goto(`/app/tasks?project=${projectId}`);
  await page.getByRole('button', { name: `Set epic for ${title}` }).click();
  const linked = page.waitForResponse((response) => response.request().method() === 'PATCH' && response.url().includes('/api/v1/tasks/'));
  await page.getByRole('menuitem', { name: new RegExp(epic) }).click();
  expect((await linked).status()).toBe(200);
  await expect(page.getByRole('link', { name: epic })).toBeVisible();
};

test('epics: create on the Epics page, link tasks from two projects, complete one and watch progress and the board chip', async ({ page, baseURL }) => {
  const origin = new URL(baseURL ?? '').origin;
  const stamp = Date.now();
  const epic = `Launch ${stamp}`;
  const first = `Pricing page ${stamp}`;
  const second = `Billing API ${stamp}`;

  await signIn(page);
  const web = await createProject(page, origin, projectKey(stamp, 'W'), `Web ${stamp}`);
  const server = await createProject(page, origin, projectKey(stamp, 'S'), `Server ${stamp}`);
  await createTask(page, origin, web, first);
  await createTask(page, origin, server, second);

  await page.goto('/app/epics');
  await expect(page.getByRole('heading', { name: 'Epics', level: 1 })).toBeVisible();
  await page.getByRole('button', { name: 'New epic' }).click();
  await page.getByLabel('Epic name').fill(epic);
  await page.getByRole('button', { name: 'New epic' }).click();
  await expect(page.getByRole('link', { name: epic })).toBeVisible();

  await linkTo(page, web, first, epic);
  await linkTo(page, server, second, epic);

  await page.goto('/app/epics');
  await page.getByRole('link', { name: epic }).click();
  const progress = page.getByRole('progressbar');
  await expect(progress).toHaveAttribute('aria-valuenow', '0');
  await expect(progress).toHaveAttribute('aria-valuetext', '0% — 0 of 2 tasks done');
  await expect(page.getByText(first)).toBeVisible();
  await expect(page.getByText(second)).toBeVisible();

  await page.goto(`/app/tasks?project=${web}`);
  const completed = page.waitForResponse((response) => response.request().method() === 'POST' && response.url().endsWith('/complete'));
  await page.getByRole('checkbox', { name: `Complete ${first}` }).click();
  expect((await completed).status()).toBe(200);

  await page.goto('/app/epics');
  const row = page.getByRole('listitem').filter({ has: page.getByRole('link', { name: epic }) });
  await expect(row.getByRole('progressbar')).toHaveAttribute('aria-valuenow', '50');
  await expect(row).toContainText('1 / 2 · 50%');

  await page.goto(`/app/tasks?project=${web}&view=board`);
  await page.getByRole('button', { name: /^Expand Done/ }).click();
  const done = page.getByRole('region', { name: 'Done' });
  const card = done.getByRole('listitem').filter({ hasText: first });
  await expect(card.getByRole('link', { name: epic })).toBeVisible();
  await card.getByRole('link', { name: epic }).click();
  await expect(page).toHaveURL(/\/app\/epics\/E-\d+$/);
  await expect(page.getByRole('progressbar')).toHaveAttribute('aria-valuenow', '50');
});
