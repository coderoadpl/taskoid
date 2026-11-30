import { expect, test, type Locator, type Page, type PlaywrightTestArgs, type TestInfo } from '@playwright/test';
import { API_ROUTES, envelopeSchema, projectWireSchema, taskCreateOutputSchema } from '@taskoid/contract';

interface Viewport {
  readonly width: number;
  readonly key: string;
  readonly role: 'complementary' | 'dialog';
  readonly mode: 'docked' | 'overlay' | 'fullscreen';
}

const PANEL_WIDTH = 560;

const edges = async (locator: Locator) => {
  const box = await locator.boundingBox();
  return box === null ? null : { left: Math.round(box.x), right: Math.round(box.x + box.width) };
};

const expectGeometry = async (page: Page, inspector: Locator, viewport: Viewport) => {
  const width = await page.evaluate(() => document.documentElement.clientWidth);
  const left = viewport.mode === 'fullscreen' ? 0 : width - PANEL_WIDTH;
  await expect.poll(() => edges(inspector)).toEqual({ left, right: width });
  if (viewport.mode !== 'docked') return;
  await expect.poll(async () => (await edges(page.getByRole('main')))?.right).toBeLessThanOrEqual(left);
};

const signIn = async (page: Page) => {
  await page.goto('/login');
  await page.locator('#login-email').fill('demo@taskoid.test');
  await page.locator('#login-password').fill('demo-taskoid-1234');
  await page.getByRole('button', { name: /sign in/i }).click();
  await expect(page.getByRole('button', { name: 'Switch tenant' })).toContainText('Acme');
};

const seedTask = async (page: Page, origin: string, key: string, title: string) => {
  const created = await page.request.post(API_ROUTES.projects.path, { headers: { origin }, data: { key, name: `Inspector ${key}` } });
  const project = envelopeSchema(projectWireSchema).parse(await created.json());
  if (!project.ok) throw new Error('Project fixture failed');
  const response = await page.request.post(API_ROUTES.tasks.path, { headers: { origin }, data: { projectId: project.data.id, title } });
  expect(response.status(), await response.text()).toBe(200);
  const result = envelopeSchema(taskCreateOutputSchema).parse(await response.json());
  if (!result.ok) throw new Error('Task fixture failed');
  return { projectId: project.data.id, task: result.data.task };
};

const kindIndex = async (timeline: Locator, kind: string, text?: string) => {
  const items = timeline.locator('li[data-kind]:not([data-pending])');
  const count = await items.count();
  for (let index = 0; index < count; index += 1) {
    const item = items.nth(index);
    if ((await item.getAttribute('data-kind')) !== kind) continue;
    if (text === undefined || (await item.textContent())?.includes(text)) return index;
  }
  return -1;
};

const openCommentAndEdit = (viewport: Viewport) => async ({ page, baseURL }: PlaywrightTestArgs & { baseURL: string | undefined }, testInfo: TestInfo) => {
  const origin = new URL(baseURL ?? '').origin;
  await signIn(page);
  await page.setViewportSize({ width: viewport.width, height: 900 });
  const title = `Inspect the release ${viewport.width}`;
  const { projectId, task } = await seedTask(page, origin, testInfo.retry === 0 ? viewport.key : `${viewport.key}R`, title);

  await page.goto(`/app/tasks?project=${projectId}`);
  const row = page.getByRole('button', { name: title, exact: true });
  await row.click();
  const inspector = page.getByRole(viewport.role, { name: `Task ${task.ref}` });
  await expect(inspector.getByRole('textbox', { name: 'Task title' })).toHaveValue(title);
  await expect(page).toHaveURL(new RegExp(`[?&]task=${task.ref}`, 'u'));
  if (viewport.role === 'complementary') await expect(page.getByRole('dialog')).toHaveCount(0);
  await expectGeometry(page, inspector, viewport);

  const note = `Checked the notes at ${viewport.width}`;
  await inspector.getByRole('textbox', { name: 'New comment' }).fill(note);
  await inspector.getByRole('textbox', { name: 'New comment' }).press('Enter');
  const timeline = inspector.getByRole('tabpanel', { name: 'All' });
  await expect(timeline.locator('li[data-kind="comment"]:not([data-pending])').filter({ hasText: note })).toBeVisible();

  await inspector.getByRole('button', { name: 'Priority', exact: true }).click();
  await page.getByRole('menuitem', { name: 'P2' }).click();
  await expect(inspector.getByRole('button', { name: 'Priority', exact: true })).toHaveText('P2');
  await expect(timeline.locator('li[data-kind="audit"]').filter({ hasText: 'Changed priority' })).toBeVisible();

  const sample = timeline.locator('li[data-kind="worklog"][data-sample]');
  await expect(sample).toBeVisible();
  await expect(sample.getByText('Sample')).toBeVisible();
  const order = [
    await kindIndex(timeline, 'worklog'),
    await kindIndex(timeline, 'comment', note),
    await kindIndex(timeline, 'audit', 'Changed priority'),
  ];
  expect(order.every((index) => index >= 0), JSON.stringify(order)).toBe(true);
  expect([...order].sort((left, right) => left - right)).toEqual(order);

  await page.goBack();
  await expect(inspector).toHaveCount(0);
  await expect(page).not.toHaveURL(/[?&]task=/u);
  await expect(row).toBeFocused();
  await page.goForward();
  await expect(inspector.getByRole('textbox', { name: 'Task title' })).toHaveValue(title);

  await page.reload();
  const reopened = page.getByRole(viewport.role, { name: `Task ${task.ref}` });
  await expect(reopened.getByRole('textbox', { name: 'Task title' })).toHaveValue(title);
  await expect(reopened.getByRole('tabpanel', { name: 'All' }).getByText(note)).toBeVisible();
  await expect(reopened.getByRole('button', { name: 'Priority', exact: true })).toHaveText('P2');
};

test('inspector docked at 1440px: comment, field change and work log share one timeline that survives reload',
  openCommentAndEdit({ width: 1440, key: 'INSD', role: 'complementary', mode: 'docked' }));
test('inspector overlay at 1000px: comment, field change and work log share one timeline that survives reload',
  openCommentAndEdit({ width: 1000, key: 'INSO', role: 'dialog', mode: 'overlay' }));
test('inspector full screen at 600px: comment, field change and work log share one timeline that survives reload',
  openCommentAndEdit({ width: 600, key: 'INSF', role: 'dialog', mode: 'fullscreen' }));
