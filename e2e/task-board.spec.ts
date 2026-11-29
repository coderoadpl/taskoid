import { expect, test, type Page, type Request } from '@playwright/test';
import { z } from 'zod';

import { API_ROUTES, envelopeSchema, pageSchema, projectWireSchema, statusWireSchema, taskCreateOutputSchema } from '@taskoid/contract';

test.use({ viewport: { width: 1680, height: 900 } });

const signIn = async (page: Page) => {
  await page.goto('/login');
  await page.locator('#login-email').fill('demo@taskoid.test');
  await page.locator('#login-password').fill('demo-taskoid-1234');
  await page.getByRole('button', { name: /sign in/i }).click();
  await expect(page.getByRole('button', { name: 'Switch tenant' })).toContainText('Acme');
};

const projectKey = () => Array.from({ length: 5 }, () => String.fromCharCode(65 + Math.floor(Math.random() * 26))).join('');

const boardApi = async (page: Page, baseURL: string | undefined) => {
  const origin = new URL(baseURL ?? '').origin;
  const created = envelopeSchema(projectWireSchema).parse(await (await page.request.post(API_ROUTES.projects.path, { headers: { origin }, data: { key: projectKey(), name: `Board ${Date.now()}` } })).json());
  if (!created.ok) throw new Error('Project fixture failed');
  const project = created.data;
  const statuses = envelopeSchema(pageSchema(statusWireSchema)).parse(await (await page.request.get(`${API_ROUTES.statuses.path}?projectId=${project.id}`)).json());
  if (!statuses.ok) throw new Error('Statuses fixture failed');
  const status = (name: string) => {
    const found = statuses.data.items.find((candidate) => candidate.name === name);
    if (found === undefined) throw new Error(`Missing status ${name}`);
    return found;
  };
  const addTask = async (title: string, statusName: string) => {
    const response = await page.request.post(API_ROUTES.tasks.path, { headers: { origin }, data: { projectId: project.id, statusId: status(statusName).id, title } });
    const result = envelopeSchema(taskCreateOutputSchema).parse(await response.json());
    if (!result.ok) throw new Error('Task fixture failed');
    return result.data.task;
  };
  const setWipLimit = async (statusName: string, wipLimit: number) => {
    const response = await page.request.patch(API_ROUTES.statusUpdate.path.replace(':id', status(statusName).id), { headers: { origin }, data: { wipLimit } });
    expect(response.status(), await response.text()).toBe(200);
  };
  return { project, status, addTask, setWipLimit };
};

const taskPatches = (page: Page) => {
  const patches: Request[] = [];
  page.on('request', (request) => {
    if (request.method() === 'PATCH' && /\/api\/v1\/tasks\/[^/]+$/.test(new URL(request.url()).pathname)) patches.push(request);
  });
  return patches;
};

const moveBodySchema = z.object({ statusId: z.string(), position: z.object({ after: z.string().optional(), before: z.string().optional() }).strict() }).strict();

const column = (page: Page, name: string) => page.getByRole('region', { name, exact: true });
const card = (page: Page, title: string) => page.locator('[data-task-card]').filter({ hasText: title });

test('board: dragging a card to Review writes status and rank in one request', async ({ page, baseURL }) => {
  await signIn(page);
  const api = await boardApi(page, baseURL);
  const moving = await api.addTask('Drag me to review', 'Todo');
  const anchor = await api.addTask('Already in review', 'Review');
  const patches = taskPatches(page);
  await page.goto(`/app/tasks?project=${api.project.id}&view=board`);

  const source = card(page, moving.title);
  const target = column(page, 'Review');
  await expect(target.getByText(anchor.title)).toBeVisible();
  const from = await source.boundingBox();
  const to = await target.getByText(anchor.title).boundingBox();
  if (from === null || to === null) throw new Error('Board did not lay out');
  const response = page.waitForResponse((candidate) => candidate.request().method() === 'PATCH' && candidate.url().includes('/api/v1/tasks/'));
  await page.mouse.move(from.x + 40, from.y + 12);
  await page.mouse.down();
  await page.mouse.move(from.x + 80, from.y + 40, { steps: 4 });
  await page.mouse.move(to.x + 40, to.y + to.height + 30, { steps: 12 });
  await expect(page.locator('[data-dragging]')).toBeVisible();
  await page.mouse.up();
  expect((await response).status()).toBe(200);

  await expect(target.getByText(moving.title)).toBeVisible();
  expect(patches).toHaveLength(1);
  const [patch] = patches;
  expect(patch?.headers()['if-match']).toBe(`"${moving.version}"`);
  expect(moveBodySchema.parse(patch?.postDataJSON())).toEqual({ statusId: api.status('Review').id, position: { after: anchor.id } });
  await expect(page.getByText(`Moved “${moving.title}” to Review`)).toBeVisible();

  await page.reload();
  await expect(column(page, 'Review').locator('[data-task-card]')).toHaveText([new RegExp(anchor.title), new RegExp(moving.title)]);
  expect(patches).toHaveLength(1);
});

test('board: the WIP header shows visible / full · limit and turns amber past the limit without blocking a move', async ({ page, baseURL }) => {
  await signIn(page);
  const api = await boardApi(page, baseURL);
  await api.setWipLimit('In progress', 2);
  await api.addTask('Wip one', 'In progress');
  await api.addTask('Wip two', 'In progress');
  const third = await api.addTask('Wip three', 'Todo');
  await page.goto(`/app/tasks?project=${api.project.id}&view=board`);

  const progress = column(page, 'In progress');
  const count = progress.getByTestId('wip-count');
  await expect(count).toHaveText('2 / 2 · 2');
  await expect(count.locator('..')).not.toHaveAttribute('data-over');

  const moved = page.waitForResponse((candidate) => candidate.request().method() === 'PATCH' && candidate.url().includes('/api/v1/tasks/'));
  await card(page, third.title).focus();
  await page.keyboard.press('Space');
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('Space');
  const body = z.object({ data: z.object({ warnings: z.array(z.object({ code: z.string() })) }) }).parse(await (await moved).json());
  expect(body.data.warnings.map((warning) => warning.code)).toEqual(['wip_exceeded']);

  await expect(count).toHaveText('3 / 3 · 2');
  await expect(count.locator('..')).toHaveAttribute('data-over');
  await expect(count.locator('..')).toHaveCSS('background-color', 'rgb(253, 241, 220)');
  await expect(progress.getByText('Over the WIP limit by 1')).toBeVisible();
  await expect(progress.getByText(third.title)).toBeVisible();
  await expect(page.getByText(`Moved “${third.title}” to In progress — over the WIP limit`)).toBeVisible();

  await page.getByRole('textbox', { name: 'Filter cards' }).fill('Wip one');
  await expect(count).toHaveText('1 / 3 · 2');
  await expect(count.locator('..')).toHaveAttribute('data-over');
});

test('board: a keyboard drag lifts with Space, moves with the arrows, drops with Space and undoes from the toast', async ({ page, baseURL }) => {
  await signIn(page);
  const api = await boardApi(page, baseURL);
  const task = await api.addTask('Keyboard card', 'Todo');
  await api.addTask('Todo neighbour', 'Todo');
  const patches = taskPatches(page);
  await page.goto(`/app/tasks?project=${api.project.id}&view=board`);

  await card(page, task.title).focus();
  await page.keyboard.press('Space');
  await expect(page.getByRole('status').filter({ hasText: 'Picked up Keyboard card' })).toHaveCount(1);
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('ArrowRight');
  await expect(column(page, 'Review').getByText(task.title)).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(column(page, 'Todo').getByText(task.title)).toBeVisible();
  expect(patches).toHaveLength(0);

  await expect(card(page, task.title)).toBeFocused();
  await page.keyboard.press('Space');
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('Space');
  await expect(column(page, 'In progress').getByText(task.title)).toBeVisible();
  await expect(card(page, task.title)).toBeFocused();
  await expect.poll(() => patches.length).toBe(1);
  expect(moveBodySchema.parse(patches[0]?.postDataJSON()).statusId).toBe(api.status('In progress').id);

  await page.getByRole('button', { name: 'Undo' }).click();
  await expect.poll(() => patches.length).toBe(2);
  expect(moveBodySchema.parse(patches[1]?.postDataJSON())).toEqual({ statusId: api.status('Todo').id, position: { before: expect.any(String) } });
  await expect(column(page, 'Todo').locator('[data-task-card]')).toHaveText([/Keyboard card/, /Todo neighbour/]);
});
