import { expect, test, type Page } from '@playwright/test';

const DEMO_EMAIL = 'demo@taskoid.test';
const DEMO_PASSWORD = 'demo-taskoid-1234';
// Seeded for the acme tenant (adapters/db/seed.ts); localhost resolves to acme.
const SEEDED_TODO = 'Wdrożyć walking skeleton na produkcję';

const signIn = async (page: Page, password: string): Promise<void> => {
  await page.goto('/login');
  await page.locator('#login-email').fill(DEMO_EMAIL);
  await page.locator('#login-password').fill(password);
  await page.getByRole('button', { name: /sign in/i }).click();
};

test('login lands on the tenant ledger with seeded todos', async ({ page }) => {
  await page.goto('/login');
  await expect(page.getByRole('heading', { name: 'taskoid' })).toBeVisible();
  await expect(page.getByTestId('build-stamp')).toBeVisible();
  await expect(page.getByTestId('build-stamp')).toHaveText(/^v\d+\.\d+\.\d+/);

  await page.locator('#login-email').fill(DEMO_EMAIL);
  await page.locator('#login-password').fill(DEMO_PASSWORD);
  await page.getByRole('button', { name: /sign in/i }).click();

  // The authenticated shell resolves the tenant from the host (localhost = acme)
  // and shows it in the header switcher; the seeded ledger renders below.
  await expect(page.getByRole('button', { name: 'Switch tenant' })).toContainText('Acme');
  await expect(page.getByText(SEEDED_TODO)).toBeVisible();
  await expect(page.getByTestId('build-stamp')).toBeVisible();
  await expect(page.getByTestId('build-stamp')).toHaveText(/^v\d+\.\d+\.\d+/);
});

test('adding a todo and a public-id task persists both in the UI', async ({ page }) => {
  await signIn(page, DEMO_PASSWORD);
  await expect(page.getByText(SEEDED_TODO)).toBeVisible();

  const title = `e2e entry ${Date.now()}`;
  await page.getByRole('button', { name: 'Add entry' }).click();
  await page.getByLabel('New todo title').fill(title);
  await page.getByRole('main').getByRole('button', { name: /add/i }).click();

  await expect(page.getByText(title)).toBeVisible();

  await page.goto('/app/tasks');
  await expect(page.getByRole('heading', { name: 'Tasks', exact: true })).toBeVisible();
  const taskTitle = `public-id task ${Date.now()}`;
  await page.getByRole('main').getByRole('button', { name: 'Add task', exact: true }).click();
  await page.getByLabel('New task title').fill(taskTitle);
  const created = page.waitForResponse((response) => response.url().endsWith('/api/v1/tasks/quick')
    && JSON.stringify(response.request().postDataJSON()).includes('"mode":"create"'));
  await page.getByRole('main').getByRole('button', { name: 'Add task', exact: true }).click();
  const response = await created;
  expect(response.status()).toBe(200);
  const body: unknown = await response.json();
  expect(body).toMatchObject({
    ok: true,
    data: { mode: 'create', task: { id: expect.stringMatching(/^tsk_[0-7][0-9abcdefghjkmnpqrstvwxyz]{25}$/), title: taskTitle } },
  });
  await expect(page.getByText(taskTitle, { exact: true })).toBeVisible();
  await page.reload();
  await expect(page.getByText(taskTitle, { exact: true })).toBeVisible();
});

test('a wrong password surfaces an error', async ({ page }) => {
  await signIn(page, 'wrong-password');

  await expect(page.getByRole('alert')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Switch tenant' })).toHaveCount(0);
});

test('tenant-scoped API responses are never cached', async ({ page }) => {
  const response = await page.request.get('/api/health');
  expect(response.headers()['cache-control']).toBe('no-store');
});

test('liveness is 200 with attestation and never gates on the database', async ({ page }) => {
  const response = await page.request.get('/api/health/live');
  expect(response.status()).toBe(200);
  const body = await response.json();
  expect(body.ok).toBe(true);
  expect(body.data.status).toBe('ok');
  expect(typeof body.data.sha).toBe('string');
  expect(typeof body.data.version).toBe('string');
  expect(body.data.version).toMatch(/^\d+\.\d+\.\d+$/);
});

test('readiness is 200 with database up when the stack is healthy', async ({ page }) => {
  const response = await page.request.get('/api/health/ready');
  expect(response.status()).toBe(200);
  const body = await response.json();
  expect(body.ok).toBe(true);
  expect(body.data.database).toBe('up');
});

test('anonymous visitors are redirected off the boards to login', async ({ page }) => {
  for (const path of ['/app/board', '/app/team-board']) {
    await page.goto(path);
    // The redirect must land on the login form, and no operable board shell
    // (add-card form) may ever be shown to an anonymous visitor.
    await expect(page.getByLabel('email')).toBeVisible();
    await expect(page.getByRole('button', { name: 'add' })).toHaveCount(0);
  }
});
