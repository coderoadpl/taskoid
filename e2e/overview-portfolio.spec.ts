import { expect, test, type Page } from '@playwright/test';
import { z } from 'zod';

import { API_ROUTES } from '@taskoid/contract';

const LETTERS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';
const projectKey = (stamp: number, suffix: 'P' | 'C') =>
  Array.from({ length: 5 }, (_, place) => LETTERS[Math.floor(stamp / LETTERS.length ** place) % LETTERS.length]).join('') + suffix;

const isoDay = (offsetDays: number) => new Date(Date.now() + offsetDays * 86_400_000).toISOString().slice(0, 10);

const createdProject = z.object({ ok: z.literal(true), data: z.object({ id: z.string() }) });
const createdTask = z.object({ ok: z.literal(true), data: z.object({ task: z.object({ id: z.string(), ref: z.string() }) }) });
const createdEpic = z.object({ ok: z.literal(true), data: z.object({ epic: z.object({ id: z.string(), ref: z.string() }) }) });
const createdWorkLog = z.object({ ok: z.literal(true), data: z.object({ workLog: z.object({ id: z.string() }) }) });

const signIn = async (page: Page) => {
  await page.goto('/login');
  await page.locator('#login-email').fill('demo@taskoid.test');
  await page.locator('#login-password').fill('demo-taskoid-1234');
  await page.getByRole('button', { name: /sign in/i }).click();
  await expect(page.getByRole('button', { name: 'Switch tenant' })).toContainText('Acme');
};

const expectOk = async (response: { status(): number; text(): Promise<string> }) => expect(response.status(), await response.text()).toBe(200);

const seed = async (page: Page, origin: string) => {
  const stamp = Date.now();
  const names = { pillar: `Pillar ${stamp}`, child: `Garden ${stamp}`, epic: `Harvest ${stamp}`, blocked: `Fence ${stamp}` };
  const post = async (path: string, data: object) => {
    const response = await page.request.post(path, { headers: { origin }, data });
    await expectOk(response);
    return response.json();
  };
  const pillar = createdProject.parse(await post(API_ROUTES.projectCreate.path, { key: projectKey(stamp, 'P'), name: names.pillar })).data.id;
  const child = createdProject.parse(await post(API_ROUTES.projectCreate.path, { key: projectKey(stamp, 'C'), name: names.child, parentId: pillar })).data.id;
  const epic = createdEpic.parse(await post(API_ROUTES.epicCreate.path, { name: names.epic, startOn: isoDay(-10), targetOn: isoDay(60), color: 'teal' })).data.epic;
  const task = async (title: string) => createdTask.parse(await post(API_ROUTES.tasksCreate.path, { title, projectId: child, epicId: epic.id })).data.task;
  const done = await task(`Plant ${stamp}`);
  const blocker = await task(`Buy posts ${stamp}`);
  const blocked = await task(names.blocked);
  await post(API_ROUTES.taskComplete.path.replace(':id', done.id), {});
  await post(API_ROUTES.taskRelationCreate.path.replace(':id', blocker.id), { kind: 'blocks', taskId: blocked.id });

  const sessionId = `overview-${String(stamp)}`;
  const threadUrl = `https://agents.example.test/threads/${sessionId}`;
  const upsert = await page.request.put(API_ROUTES.workLogUpsert.path.replace(':agentKind', 'claude-code').replace(':id', sessionId), {
    headers: { origin },
    data: { host: 'e2e-host', title: `Tend ${stamp}`, summary: 'Mending the fence', threadUrl, state: 'active', startedAt: new Date(Date.now() - 10 * 60 * 1000).toISOString() },
  });
  await expectOk(upsert);
  const workLog = createdWorkLog.parse(await upsert.json()).data.workLog;
  await expectOk(await page.request.put(API_ROUTES.workLogLinkTask.path.replace(':id', workLog.id).replace(':taskId', blocked.id), { headers: { origin }, data: {} }));
  return { names, epicRef: epic.ref, blockedRef: blocked.ref, threadUrl };
};

const expectNoHorizontalOverflow = async (page: Page) => {
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
};

test('overview and portfolio: hierarchy, rollups, epic progress, attention and agent links at desktop and phone widths', async ({ page, baseURL }) => {
  const origin = new URL(baseURL ?? '').origin;
  await signIn(page);
  const { names, epicRef, blockedRef, threadUrl } = await seed(page, origin);

  await page.setViewportSize({ width: 1440, height: 900 });
  await page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'Overview' }).click();
  await expect(page).toHaveURL(/\/app\/overview$/u);
  const pillar = page.getByRole('region', { name: names.pillar });
  await expect(pillar.getByRole('link', { name: names.child })).toBeVisible();
  await expect(pillar.getByText('2 open').first()).toBeVisible();
  await expect(pillar.getByRole('link', { name: names.epic })).toHaveAttribute('href', `/app/epics/${epicRef}`);
  await expect(pillar.getByRole('progressbar')).toHaveAttribute('aria-valuenow', '33');
  await expect(pillar.getByText('Blocked')).toBeVisible();

  const attention = page.getByRole('region', { name: 'Needs attention' });
  await attention.getByRole('button', { name: new RegExp(`^${blockedRef} ${names.blocked}`, 'u') }).click();
  await expect(page.getByRole('complementary', { name: `Task ${blockedRef}` })).toBeVisible();
  await page.keyboard.press('Escape');

  const thread = page.getByRole('region', { name: 'Agent sessions' }).locator(`a[href="${threadUrl}"]`);
  await expect(thread).toHaveText('Open thread');
  await expect(thread).toHaveAttribute('target', '_blank');

  await page.setViewportSize({ width: 390, height: 844 });
  await expect(pillar.getByRole('link', { name: names.child })).toBeVisible();
  await expect(page.getByRole('region', { name: 'Agent sessions' }).locator(`a[href="${threadUrl}"]`)).toBeVisible();
  await expectNoHorizontalOverflow(page);

  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/app/portfolio');
  const bar = page.getByRole('link', { name: new RegExp(`^${epicRef} ${names.epic}, 33% done, ends .*, Blocked$`, 'u') });
  await expect(bar).toBeVisible();
  await expect(page.getByRole('link', { name: names.pillar, exact: true })).toBeVisible();
  await expect(page.getByRole('link', { name: names.child, exact: true })).toBeVisible();

  await page.setViewportSize({ width: 390, height: 844 });
  const card = page.getByRole('article', { name: `${epicRef} ${names.epic}` });
  await expect(card).toBeVisible();
  await expect(card).toContainText('→');
  await expect(card).toContainText('1 agent session');
  await expect(card.locator(`a[href="${threadUrl}"]`)).toBeVisible();
  await expectNoHorizontalOverflow(page);

  await page.setViewportSize({ width: 1440, height: 900 });
  await bar.click();
  await expect(page).toHaveURL(new RegExp(`/app/epics/${epicRef}$`, 'u'));
});
