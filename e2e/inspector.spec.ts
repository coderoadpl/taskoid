import { expect, test, type Locator, type Page, type PlaywrightTestArgs, type TestInfo } from '@playwright/test';
import { API_ROUTES, envelopeSchema, epicWriteResultSchema, projectWireSchema, taskCreateOutputSchema, workLogWriteResultSchema } from '@taskoid/contract';

import { pressPaletteShortcut } from './palette-shortcut.js';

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
  await inspector.evaluate(async (panel) => {
    await Promise.all(panel.getAnimations().map((animation) => animation.finished));
  });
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

const seedWorkLog = async (page: Page, origin: string, sessionId: string, taskId: string) => {
  const title = `Agent session ${sessionId}`;
  const threadUrl = `https://agents.example.test/threads/${sessionId}`;
  const upsert = await page.request.put(API_ROUTES.workLogUpsert.path.replace(':agentKind', 'claude-code').replace(':id', sessionId), {
    headers: { origin },
    data: { host: 'e2e-host', title, summary: 'Drafted the release notes', threadUrl, state: 'ended', startedAt: new Date(Date.now() - 60 * 60 * 1000).toISOString() },
  });
  expect(upsert.status(), await upsert.text()).toBe(200);
  const workLog = envelopeSchema(workLogWriteResultSchema).parse(await upsert.json());
  if (!workLog.ok) throw new Error('Work log fixture failed');
  const link = await page.request.put(API_ROUTES.workLogLinkTask.path.replace(':id', workLog.data.workLog.id).replace(':taskId', taskId), { headers: { origin }, data: {} });
  expect(link.status(), await link.text()).toBe(200);
  return { title, threadUrl };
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
  const key = testInfo.retry === 0 ? viewport.key : `${viewport.key}R`;
  const { projectId, task } = await seedTask(page, origin, key, title);
  const workLog = await seedWorkLog(page, origin, `inspector-${key.toLowerCase()}`, task.id);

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

  const card = timeline.locator('li[data-kind="worklog"]').filter({ hasText: workLog.title });
  await expect(card).toBeVisible();
  await expect(timeline.locator('li[data-sample]')).toHaveCount(0);
  await expect(card.getByText('Drafted the release notes')).toBeVisible();
  const open = card.getByRole('link', { name: 'Open thread' });
  await expect(open).toHaveAttribute('href', workLog.threadUrl);
  await expect(open).toHaveAttribute('target', '_blank');
  await expect(open).toHaveAttribute('rel', 'noopener noreferrer');
  const order = [
    await kindIndex(timeline, 'worklog', workLog.title),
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
  await expect(reopened.getByRole('tabpanel', { name: 'All' }).locator('li[data-kind="worklog"]').filter({ hasText: workLog.title })).toBeVisible();
  await expect(reopened.getByRole('button', { name: 'Priority', exact: true })).toHaveText('P2');
};

test('inspector docked at 1440px: comment, field change and work log share one timeline that survives reload',
  openCommentAndEdit({ width: 1440, key: 'INSD', role: 'complementary', mode: 'docked' }));
test('inspector overlay at 1000px: comment, field change and work log share one timeline that survives reload',
  openCommentAndEdit({ width: 1000, key: 'INSO', role: 'dialog', mode: 'overlay' }));
test('inspector full screen at 600px: comment, field change and work log share one timeline that survives reload',
  openCommentAndEdit({ width: 600, key: 'INSF', role: 'dialog', mode: 'fullscreen' }));

type Box = { x: number; y: number; width: number; height: number };

const contains = (outer: Box | null, inner: Box | null) => outer !== null && inner !== null
  && inner.x >= outer.x - 0.5 && inner.y >= outer.y - 0.5
  && inner.x + inner.width <= outer.x + outer.width + 0.5 && inner.y + inner.height <= outer.y + outer.height + 0.5;

const centerY = async (locator: Locator) => {
  const box = await locator.boundingBox();
  return box === null ? Number.NaN : box.y + box.height / 2;
};

const epicRowAndLocaleDates = (viewport: Viewport) => async ({ page, baseURL }: PlaywrightTestArgs & { baseURL: string | undefined }, testInfo: TestInfo) => {
  const origin = new URL(baseURL ?? '').origin;
  await signIn(page);
  await page.setViewportSize({ width: viewport.width, height: 900 });
  const key = testInfo.retry === 0 ? viewport.key : `${viewport.key}R`;
  const project = envelopeSchema(projectWireSchema).parse(await (await page.request.post(API_ROUTES.projects.path, { headers: { origin }, data: { key, name: `Epic row ${key}` } })).json());
  if (!project.ok) throw new Error('Project fixture failed');
  const epicResponse = await page.request.post(API_ROUTES.epicCreate.path, { headers: { origin }, data: { name: `Release train ${key} with a long name`, color: 'violet', targetOn: '2026-12-24' } });
  expect(epicResponse.status(), await epicResponse.text()).toBe(200);
  const epic = envelopeSchema(epicWriteResultSchema).parse(await epicResponse.json());
  if (!epic.ok) throw new Error('Epic fixture failed');
  const title = `Ship the epic row ${viewport.width}`;
  const response = await page.request.post(API_ROUTES.tasks.path, {
    headers: { origin },
    data: { projectId: project.data.id, title, epicId: epic.data.epic.id, due: { kind: 'date', date: '2026-12-24' } },
  });
  expect(response.status(), await response.text()).toBe(200);
  const task = envelopeSchema(taskCreateOutputSchema).parse(await response.json());
  if (!task.ok) throw new Error('Task fixture failed');

  await page.goto(`/app/tasks?project=${project.data.id}&task=${task.data.task.ref}`);
  const inspector = page.getByRole(viewport.role, { name: `Task ${task.data.task.ref}` });
  const properties = inspector.getByLabel('Properties');
  const term = properties.locator('dt', { hasText: /^Epic$/u });
  const row = term.locator('+ dd');
  const chip = row.getByText(epic.data.epic.name);
  await expect(chip).toBeVisible();
  await expect(row.getByRole('progressbar')).toBeVisible();
  await expect(row.getByRole('button', { name: 'Epic', exact: true })).toBeVisible();
  await expectGeometry(page, inspector, viewport);
  const line = await centerY(term);
  for (const part of [chip, row.getByRole('progressbar'), row.getByRole('button', { name: 'Epic', exact: true })]) {
    expect(Math.abs((await centerY(part)) - line)).toBeLessThanOrEqual(3);
  }
  const bar = row.getByRole('progressbar');
  const meta = bar.locator('xpath=following-sibling::span[1]');
  await expect(meta).toHaveText(/^0 \/ 1/u);
  const rowBox = await row.boundingBox();
  for (const part of [chip, bar, meta]) expect(contains(rowBox, await part.boundingBox())).toBe(true);

  const due = properties.getByRole('textbox', { name: 'Due', exact: true });
  await expect(due).toHaveValue('24/12/2026');
  await expect(due).toHaveAttribute('placeholder', 'dd/mm/yyyy');

  await pressPaletteShortcut(page);
  const palette = page.getByRole('dialog', { name: 'Command palette' });
  await palette.getByRole('combobox').fill('Language: Polski');
  await palette.getByRole('option', { name: 'Language: Polski', exact: true }).click();
  await expect(palette).toBeHidden();
  const termin = page.getByRole(viewport.role, { name: `Zadanie ${task.data.task.ref}` }).getByRole('textbox', { name: 'Termin', exact: true });
  await expect(termin).toHaveValue('24.12.2026');
  await expect(termin).toHaveAttribute('placeholder', 'dd.mm.rrrr');
  const saved = page.waitForResponse((answer) => answer.request().method() === 'PATCH' && answer.url().includes('/api/v1/tasks/'));
  await termin.fill('5.1.2027');
  await termin.press('Enter');
  expect((await saved).status()).toBe(200);
  await page.reload();
  await expect(page.getByRole(viewport.role).getByRole('textbox', { name: 'Termin', exact: true })).toHaveValue('05.01.2027');
};

test('inspector docked at 1440px keeps the epic chip and progress in the Epic row and shows dates in the PL/EN order (#37)',
  epicRowAndLocaleDates({ width: 1440, key: 'EPRD', role: 'complementary', mode: 'docked' }));
test('inspector overlay at 1000px keeps the epic chip and progress in the Epic row and shows dates in the PL/EN order (#37)',
  epicRowAndLocaleDates({ width: 1000, key: 'EPRO', role: 'dialog', mode: 'overlay' }));
