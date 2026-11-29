import { expect, test, type Page, type Response } from '@playwright/test';
import { z } from 'zod';

import { API_ROUTES } from '@taskoid/contract';

// US-025 reads "tomorrow 10:00 Europe/Warsaw": the browser zone and clock are pinned so
// "jutro" is always 30 November and the preview is the same on every run.
test.use({ timezoneId: 'Europe/Warsaw' });

const NOW = new Date('2026-11-29T18:30:00+01:00');

const signIn = async (page: Page): Promise<void> => {
  await page.goto('/login');
  await page.locator('#login-email').fill('demo@taskoid.test');
  await page.locator('#login-password').fill('demo-taskoid-1234');
  await page.getByRole('button', { name: /sign in/i }).click();
  await expect(page.getByRole('button', { name: 'Switch tenant' })).toContainText('Acme');
};

const projectsPage = z.object({ ok: z.literal(true), data: z.object({ items: z.array(z.object({ id: z.string(), name: z.string() })) }) });

const kamperProject = async (page: Page): Promise<string> => {
  const origin = new URL(page.url()).origin;
  const listed = projectsPage.parse(await (await page.request.get(`${API_ROUTES.projects.path}?limit=200`)).json());
  const existing = listed.data.items.find((project) => project.name === 'Kamper');
  if (existing) return existing.id;
  const response = await page.request.post(API_ROUTES.projectCreate.path, { headers: { origin }, data: { key: 'KAMP', name: 'Kamper' } });
  expect(response.status(), await response.text()).toBe(200);
  return z.object({ data: z.object({ id: z.string() }) }).parse(await response.json()).data.id;
};

const quickAnswer = (mode: 'preview' | 'create', text: string) => (response: Response) =>
  response.url().endsWith(API_ROUTES.tasksQuick.path)
  && z.object({ mode: z.literal(mode), text: z.literal(text) }).loose().safeParse(response.request().postDataJSON()).success;

const US_025 = 'Kupić uszczelkę jutro o 10 #Kamper p2';

const openQuickAdd = async (page: Page) => {
  await page.goto('/app/inbox');
  await expect(page.getByRole('heading', { name: 'Inbox', level: 1 })).toBeVisible();
  await page.getByRole('main').getByRole('button', { name: 'Add task', exact: true }).click();
  return page.getByLabel('New task title');
};

test('US-025: "Kupić uszczelkę jutro o 10 #Kamper p2" previews due tomorrow 10:00 Europe/Warsaw, project Kamper and p2', async ({ page }) => {
  await page.clock.setFixedTime(NOW);
  await signIn(page);
  const kamperId = await kamperProject(page);
  const field = await openQuickAdd(page);

  const previewed = page.waitForResponse(quickAnswer('preview', US_025));
  await field.pressSequentially(US_025);
  const mirror = page.getByTestId('quick-add-mirror');
  await expect(mirror.locator('mark[data-tone="time"]')).toHaveText('jutro o 10');
  await expect(mirror.locator('mark[data-tone="name"]')).toHaveText('#Kamper');
  await expect(mirror.locator('mark[data-tone="priority"]')).toHaveText('p2');

  const chips = page.getByRole('group', { name: 'Recognized details' });
  await expect(chips.getByText('Tomorrow 10:00', { exact: true })).toBeVisible();
  await expect(chips.getByText('Kamper', { exact: true })).toBeVisible();
  await expect(chips.getByText('P2', { exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Choose project and section' })).toContainText('Kamper');

  const preview = z.object({ data: z.object({ preview: z.object({ task: z.unknown(), blockers: z.array(z.unknown()) }) }) })
    .parse(await (await previewed).json()).data.preview;
  expect(preview.task).toMatchObject({
    title: 'Kupić uszczelkę', projectId: kamperId, priority: 2,
    due: { kind: 'instant', at: '2026-11-30T09:00:00.000Z', tz: 'Europe/Warsaw' },
  });
  expect(preview.blockers).toEqual([]);

  const created = page.waitForResponse(quickAnswer('create', US_025));
  await field.press('Enter');
  const body = z.object({ data: z.object({ task: z.unknown() }) }).parse(await (await created).json());
  expect(body.data.task).toMatchObject({ title: 'Kupić uszczelkę', projectId: kamperId, priority: 2, due: { at: '2026-11-30T09:00:00.000Z' } });
  await expect(field).toHaveValue('');
});

test('US-025: an unrecognized recurrence stays in the title with a "not recognized" chip and is added only as a confirmed one-off', async ({ page }) => {
  await page.clock.setFixedTime(NOW);
  await signIn(page);
  const field = await openQuickAdd(page);
  const title = `Spotkanie ${Date.now().toString(36)} co drugi czwartek miesiąca`;

  await field.pressSequentially(title);
  await expect(page.getByRole('group', { name: 'Recognized details' }).getByText('Repeat not recognized', { exact: true })).toBeVisible();
  await expect(page.getByTestId('quick-add-mirror').locator('mark[data-tone="warn"]')).toHaveText('co drugi czwartek miesiąca');

  await field.press('Enter');
  const notice = page.getByRole('alert').filter({ hasText: 'Add this as a one-off task?' });
  await expect(notice).toBeVisible();
  await notice.getByRole('button', { name: 'Add once' }).click();
  await expect(field).toHaveValue('');
  await expect(page.getByRole('main').getByText(title, { exact: true })).toBeVisible();
});
