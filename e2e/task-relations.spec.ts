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

test('task relations: edit from a row, show the open blocker on list and board, and keep the manual lock after unlinking', async ({ page, baseURL }) => {
  const origin = new URL(baseURL ?? '').origin;
  await page.goto('/login');
  await page.locator('#login-email').fill('demo@taskoid.test');
  await page.locator('#login-password').fill('demo-taskoid-1234');
  await page.getByRole('button', { name: /sign in/i }).click();
  await expect(page.getByRole('button', { name: 'Switch tenant' })).toContainText('Acme');

  const response = await page.request.post(API_ROUTES.projects.path, { headers: { origin }, data: { key: 'REL', name: 'Relation test project' } });
  const project = envelopeSchema(projectWireSchema).parse(await response.json());
  if (!project.ok) throw new Error('Project fixture failed');
  const blocker = await createTask(page, origin, project.data.id, 'Review the release notes');
  const target = await createTask(page, origin, project.data.id, 'Ship the release', 'Waiting for the release window');

  await page.goto(`/app/tasks?project=${project.data.id}`);
  const listRow = page.getByRole('listitem').filter({ hasText: target.title });
  await listRow.hover();
  await listRow.getByRole('button', { name: `Relations for ${target.title}` }).click();
  const dialog = page.getByRole('dialog', { name: 'Task relations' });
  await expect(dialog.getByText('No relations yet')).toBeVisible();
  await dialog.getByRole('combobox', { name: 'Relation type' }).click();
  await page.getByRole('option', { name: 'Blocked by' }).click();
  await dialog.getByRole('textbox', { name: 'Task reference' }).fill(blocker.ref);
  await dialog.getByRole('button', { name: 'Add relation' }).click();
  await expect(dialog.getByText(`${blocker.ref} · ${blocker.title}`)).toBeVisible();
  await expect(dialog.getByText('Blocked by · To do')).toBeVisible();
  await dialog.getByRole('button', { name: 'Close', exact: true }).click();
  await expect(listRow.getByText(`Blocked by ${blocker.ref}`)).toBeVisible();
  await expect(listRow.getByText(/Waiting for the release window/)).toBeVisible();

  await page.getByRole('button', { name: 'Board', exact: true }).click();
  const card = page.getByRole('listitem').filter({ hasText: target.title });
  await expect(card.getByText(`Blocked by ${blocker.ref}`)).toBeVisible();
  await expect(card).toHaveAttribute('data-blocked');
  await expect(card.getByText(/Waiting for the release window/)).toBeVisible();
  await card.hover();
  await card.getByRole('button', { name: `Relations for ${target.title}` }).click();
  await dialog.getByRole('button', { name: `Remove relation to ${blocker.ref}: Blocked by` }).click();
  await expect(dialog.getByText('No relations yet')).toBeVisible();
  await dialog.getByRole('button', { name: 'Close', exact: true }).click();
  await expect(card.getByText(`Blocked by ${blocker.ref}`)).toHaveCount(0);
  await expect(card.getByText(/Waiting for the release window/)).toBeVisible();
  await expect(card).toHaveAttribute('data-blocked');
});
