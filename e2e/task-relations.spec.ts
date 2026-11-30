import { expect, test, type Page } from '@playwright/test';
import { API_ROUTES, envelopeSchema, projectWireSchema, taskCreateOutputSchema } from '@taskoid/contract';

const createTask = async (page: Page, origin: string, projectId: string, title: string, blockedReason?: string) => {
  const response = await page.request.post(API_ROUTES.tasks.path, { headers: { origin }, data: {
    projectId, title, ...(blockedReason === undefined ? {} : { blocked: true, blockedReason }),
  } });
  expect(response.status(), await response.text()).toBe(200);
  const result = envelopeSchema(taskCreateOutputSchema).parse(await response.json());
  if (!result.ok) throw new Error('Task fixture failed');
  return result.data.task;
};

test('task relations: an edge alone blocks the list and board, and unlinking keeps an independent manual lock', async ({ page, baseURL }, testInfo) => {
  const origin = new URL(baseURL ?? '').origin;
  await page.goto('/login');
  await page.locator('#login-email').fill('demo@taskoid.test');
  await page.locator('#login-password').fill('demo-taskoid-1234');
  await page.getByRole('button', { name: /sign in/i }).click();
  await expect(page.getByRole('button', { name: 'Switch tenant' })).toContainText('Acme');

  const response = await page.request.post(API_ROUTES.projects.path, { headers: { origin }, data: { key: testInfo.retry === 0 ? 'REL' : 'RELR', name: 'Relation test project' } });
  const project = envelopeSchema(projectWireSchema).parse(await response.json());
  if (!project.ok) throw new Error('Project fixture failed');
  const blocker = await createTask(page, origin, project.data.id, 'Review the release notes');
  const relationOnly = await createTask(page, origin, project.data.id, 'Publish the changelog');
  const manual = await createTask(page, origin, project.data.id, 'Ship the release', 'Waiting for the release window');

  await page.goto(`/app/tasks?project=${project.data.id}`);
  const item = (title: string) => page.getByRole('listitem').filter({ hasText: title });
  const dialog = page.getByRole('dialog', { name: 'Task relations' });
  const openRelations = async (title: string) => {
    await item(title).hover();
    await item(title).getByRole('button', { name: `Relations for ${title}` }).click();
  };
  const closeRelations = () => dialog.getByRole('button', { name: 'Close', exact: true }).click();
  const blockerLabel = `Blocked by ${blocker.ref}`;
  const manualLabel = 'Blocked: Waiting for the release window';
  const lock = item(manual.title).locator('svg.lucide-lock-keyhole');
  for (const task of [relationOnly, manual]) {
    await openRelations(task.title);
    await expect(dialog.getByText('No relations yet')).toBeVisible();
    await dialog.getByRole('combobox', { name: 'Relation type' }).click();
    await page.getByRole('option', { name: 'Blocked by' }).click();
    await dialog.getByRole('textbox', { name: 'Task reference' }).fill(blocker.ref);
    await dialog.getByRole('button', { name: 'Add relation' }).click();
    await expect(dialog.getByText(`${blocker.ref} · ${blocker.title}`)).toBeVisible();
    await expect(dialog.getByText('Blocked by · To do')).toBeVisible();
    await closeRelations();
    await expect(item(task.title).getByText(blockerLabel)).toBeVisible();
  }
  await expect(lock).toBeVisible();
  await expect(item(manual.title).getByText(manualLabel)).toBeVisible();

  await page.getByRole('button', { name: 'Board', exact: true }).click();
  for (const task of [relationOnly, manual]) {
    const card = item(task.title);
    await expect(card.getByText(blockerLabel)).toBeVisible();
    await expect(card).toHaveAttribute('data-blocked');
    await openRelations(task.title);
    await dialog.getByRole('button', { name: `Remove relation to ${blocker.ref}: Blocked by` }).click();
    await expect(dialog.getByText('No relations yet')).toBeVisible();
    await closeRelations();
    await expect(card.getByText(blockerLabel)).toHaveCount(0);
  }
  await expect(item(relationOnly.title)).not.toHaveAttribute('data-blocked');
  await expect(item(manual.title)).toHaveAttribute('data-blocked');
  await expect(lock).toBeVisible();
  await expect(item(manual.title).getByText(manualLabel)).toBeVisible();

  await page.getByRole('button', { name: 'List', exact: true }).click();
  await expect(item(relationOnly.title)).toBeVisible();
  await expect(item(relationOnly.title).getByText(blockerLabel)).toHaveCount(0);
  await expect(item(manual.title).getByText(manualLabel)).toBeVisible();
});
