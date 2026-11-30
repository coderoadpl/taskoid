import { randomUUID } from 'node:crypto';
import { expect, test, type Page } from '@playwright/test';
import pg from 'pg';

import { API_PATHS, API_ROUTES, envelopeSchema, pageSchema, projectWireSchema, statusWireSchema, taskCreateOutputSchema } from '@taskoid/contract';

test.use({ viewport: { width: 1680, height: 900 } });

const e2eDatabaseUrl = () => {
  const url = new URL(process.env['DATABASE_URL'] ?? 'postgresql://taskoid:taskoid@localhost:46354/taskoid');
  url.pathname = '/taskoid_e2e';
  return url.toString();
};

const signIn = async (page: Page) => {
  await page.goto('/login');
  await page.locator('#login-email').fill('demo@taskoid.test');
  await page.locator('#login-password').fill('demo-taskoid-1234');
  await page.getByRole('button', { name: /sign in/i }).click();
  await expect(page.getByRole('button', { name: 'Switch tenant' })).toContainText('Acme');
};

const projectKey = () => Array.from({ length: 5 }, () => String.fromCharCode(65 + Math.floor(Math.random() * 26))).join('');

const writer = (page: Page, origin: string) => ({
  project: async () => {
    const created = envelopeSchema(projectWireSchema).parse(await (await page.request.post(API_ROUTES.projects.path, { headers: { origin }, data: { key: projectKey(), name: `Live ${Date.now()}` } })).json());
    if (!created.ok) throw new Error('Project fixture failed');
    return created.data;
  },
  task: async (projectId: string, title: string) => {
    const statuses = envelopeSchema(pageSchema(statusWireSchema)).parse(await (await page.request.get(`${API_ROUTES.statuses.path}?projectId=${projectId}`)).json());
    const todo = statuses.ok ? statuses.data.items.find((status) => status.name === 'Todo') : undefined;
    if (todo === undefined) throw new Error('Statuses fixture failed');
    const created = envelopeSchema(taskCreateOutputSchema).parse(await (await page.request.post(API_ROUTES.tasks.path, { headers: { origin }, data: { projectId, statusId: todo.id, title } })).json());
    if (!created.ok) throw new Error('Task fixture failed');
    return created.data.task;
  },
});

const recordAgentEdit = async (taskId: string) => {
  const client = new pg.Client({ connectionString: e2eDatabaseUrl() });
  await client.connect();
  try {
    const owner = await client.query<{ tenant_id: string }>('SELECT tenant_id FROM audit_events WHERE entity_id = $1 LIMIT 1', [taskId]);
    const tenantId = owner.rows[0]?.tenant_id;
    if (tenantId === undefined) throw new Error('The task has no audit trail');
    const agentId = randomUUID();
    await client.query("INSERT INTO actors(id,tenant_id,kind,display_name,agent_kind,host_label) VALUES($1,$2,'agent','Claude Code','claude-code','e2e')", [agentId, tenantId]);
    await client.query(`WITH counter AS (UPDATE audit_counters SET seq = seq + 1 WHERE tenant_id = $1 RETURNING seq)
      INSERT INTO audit_events(id,tenant_id,seq,at,actor_user_id,actor_id,source,request_id,entity_type,entity_id,action,changes)
      SELECT $2, $1, counter.seq, now(), 'agent:e2e', $3, 'mcp', $4, 'task', $5, 'task.update', '{}'::jsonb FROM counter`,
    [tenantId, randomUUID(), agentId, randomUUID(), taskId]);
  } finally {
    await client.end();
  }
};

test('live: another tab\'s card appears and flashes within 2 s without a reload, and an agent edit pulses the card and the sidebar', async ({ page, browser, baseURL }) => {
  const origin = new URL(baseURL ?? '').origin;
  await signIn(page);
  const project = await writer(page, origin).project();
  const stream = page.waitForResponse((response) => response.url().includes(API_PATHS.eventsStream));
  await page.goto(`/app/tasks?project=${project.id}&view=board`);
  await expect(page.getByRole('heading', { name: project.name, level: 1 })).toBeVisible();
  await expect(page.getByText('No tasks yet.')).toBeVisible();
  expect((await stream).status()).toBe(200);
  await page.evaluate(() => Reflect.set(window, '__liveMarker', 'kept'));

  const other = await browser.newPage({ baseURL: baseURL ?? '' });
  await signIn(other);
  const title = `From the other tab ${Date.now()}`;
  const task = await writer(other, origin).task(project.id, title);
  const written = Date.now();
  const left = () => Math.max(1, 2000 - (Date.now() - written));
  const card = page.locator('[data-task-card]').filter({ hasText: title });
  await expect(card).toBeVisible({ timeout: left() });
  await expect(card.locator('[data-live-flash]')).toHaveCount(1, { timeout: left() });
  expect(Date.now() - written).toBeLessThanOrEqual(2000);
  expect(await page.evaluate(() => Reflect.get(window, '__liveMarker'))).toBe('kept');
  await other.close();
  await expect(card.locator('[data-agent-pulse]')).toHaveCount(0);

  await recordAgentEdit(task.id);
  await expect(card.locator('[data-agent-pulse]')).toBeVisible({ timeout: 5000 });
  await expect(card.locator('[data-live-flash]')).toHaveCount(1);
  await expect(page.locator(`a[href*="${project.id}"] [data-agent-pulse]`)).toBeVisible();
  await expect(card).toContainText('An agent is working here');
  expect(await page.evaluate(() => Reflect.get(window, '__liveMarker'))).toBe('kept');
});
