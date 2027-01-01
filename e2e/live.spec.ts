import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { expect, test, type Page } from '@playwright/test';
import pg from 'pg';

import { API_PATHS, API_ROUTES, envelopeSchema, projectWireSchema, taskCreateOutputSchema } from '@taskoid/contract';

import { resolveDatabaseUrl } from '../server/core/config.js';

test.use({ viewport: { width: 1680, height: 900 } });

const e2eDatabaseUrl = () => {
  const url = new URL(resolveDatabaseUrl(process.env));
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

const createProject = async (page: Page, origin: string) => {
  const created = envelopeSchema(projectWireSchema).parse(await (await page.request.post(API_ROUTES.projects.path, { headers: { origin }, data: { key: projectKey(), name: `Live ${Date.now()}` } })).json());
  if (!created.ok) throw new Error('Project fixture failed');
  return created.data;
};

const cliSession = async (origin: string) => {
  const bundle = process.env['TASKOID_E2E_CLI'];
  if (bundle === undefined) throw new Error('e2e/global-setup.ts did not build the CLI bundle');
  const home = await mkdtemp(join(tmpdir(), 'taskoid-e2e-live-'));
  const cli = async (...args: string[]) => {
    const { stdout } = await promisify(execFile)(process.execPath, [bundle, '--json', '--api-url', origin, ...args], { env: { ...process.env, HOME: home } });
    return JSON.parse(stdout);
  };
  await cli('login', '--email', 'demo@taskoid.test', '--password', 'demo-taskoid-1234');
  return {
    addTask: async (projectKey: string, title: string) => {
      const created = envelopeSchema(taskCreateOutputSchema).parse(await cli('--tenant', 'acme', 'task', 'add', title, '--project', projectKey));
      if (!created.ok) throw new Error('The CLI write failed');
      return created.data.task;
    },
    close: () => rm(home, { recursive: true, force: true }),
  };
};

const watchFlashes = (page: Page) => page.evaluate(() => {
  const seen: { card: string; at: number; animations: { name: string; duration: number; state: string }[]; opacity: string; ended: boolean }[] = [];
  Reflect.set(window, '__liveFlashes', seen);
  new MutationObserver((records) => {
    for (const node of records.flatMap((record) => [...record.addedNodes])) {
      if (!(node instanceof Element)) continue;
      for (const flash of [...(node.matches('[data-live-flash]') ? [node] : []), ...node.querySelectorAll('[data-live-flash]')]) {
        const entry = {
          card: flash.closest('[data-task-card]')?.textContent ?? '',
          at: Date.now(),
          animations: flash.getAnimations().flatMap((animation) => (animation instanceof CSSAnimation
            ? [{ name: animation.animationName, duration: Number(animation.effect?.getTiming().duration ?? 0), state: animation.playState }] : [])),
          opacity: getComputedStyle(flash).opacity,
          ended: false,
        };
        flash.addEventListener('animationend', () => { entry.ended = true; });
        seen.push(entry);
      }
    }
  }).observe(document.body, { childList: true, subtree: true });
});

const flashesOn = (page: Page, title: string) => page.evaluate((text) => {
  const seen: unknown = Reflect.get(window, '__liveFlashes');
  return Array.isArray(seen) ? seen.filter((entry) => typeof entry === 'object' && entry !== null && String(Reflect.get(entry, 'card')).includes(text)) : [];
}, title);

const recordAgentEdit = async (taskId: string) => {
  const client = new pg.Client({ connectionString: e2eDatabaseUrl() });
  await client.connect();
  try {
    const owner = await client.query<{ tenant_id: string }>('SELECT tenant_id FROM audit_events WHERE entity_id = $1 LIMIT 1', [taskId]);
    const tenantId = owner.rows[0]?.tenant_id;
    if (tenantId === undefined) throw new Error('The task has no audit trail');
    const agentId = randomUUID();
    await client.query("INSERT INTO actors(id,tenant_id,kind,display_name,agent_kind,host_label) VALUES($1,$2,'agent','Claude Code','claude-code',$3)", [agentId, tenantId, `e2e-${agentId}`]);
    await client.query(`WITH counter AS (UPDATE audit_counters SET seq = seq + 1 WHERE tenant_id = $1 RETURNING seq)
      INSERT INTO audit_events(id,tenant_id,seq,at,actor_user_id,actor_id,source,request_id,entity_type,entity_id,action,changes)
      SELECT $2, $1, counter.seq, now(), 'agent:e2e', $3, 'mcp', $4, 'task', $5, 'task.update', '{}'::jsonb FROM counter`,
    [tenantId, randomUUID(), agentId, randomUUID(), taskId]);
  } finally {
    await client.end();
  }
};

test('live: a CLI write by the same account appears and plays its flash within 2 s without a reload, and an agent edit pulses the card and the sidebar', async ({ page, baseURL }) => {
  const origin = new URL(baseURL ?? '').origin;
  await signIn(page);
  const project = await createProject(page, origin);
  const [stream] = await Promise.all([
    page.waitForResponse((response) => response.url().includes(API_PATHS.eventsStream) && (response.request().headers()['referer'] ?? '').includes(project.id)),
    page.goto(`/app/tasks?project=${project.id}&view=board`),
  ]);
  await expect(page.getByRole('heading', { name: project.name, level: 1 })).toBeVisible();
  await expect(page.getByText('No tasks yet.')).toBeVisible();
  expect(stream.status()).toBe(200);
  await page.evaluate(() => Reflect.set(window, '__liveMarker', 'kept'));
  await watchFlashes(page);

  const cli = await cliSession(origin);
  const title = `From the CLI ${Date.now()}`;
  const task = await cli.addTask(project.key, title).finally(cli.close);
  const written = Date.parse(task.createdAt);
  const card = page.locator('[data-task-card]').filter({ hasText: title });
  await expect(card).toBeVisible();
  await expect.poll(async () => (await flashesOn(page, title)).length).toBeGreaterThan(0);
  const [played] = await flashesOn(page, title);
  expect(Number(Reflect.get(played ?? {}, 'at')) - written).toBeLessThanOrEqual(2000);
  expect(played).toMatchObject({ animations: [{ state: 'running' }] });
  expect(Number(Reflect.get(played ?? {}, 'opacity'))).toBeGreaterThan(0);
  await expect.poll(async () => (await flashesOn(page, title)).map((entry) => Reflect.get(entry, 'ended'))).toContain(true);
  expect(await page.evaluate(() => Reflect.get(window, '__liveMarker'))).toBe('kept');
  await expect(card.locator('[data-agent-pulse]')).toHaveCount(0);

  await recordAgentEdit(task.id);
  await expect(card.locator('[data-agent-pulse]')).toBeVisible({ timeout: 5000 });
  await expect(card.locator('[data-live-flash]')).toHaveCount(1);
  await expect(page.locator(`a[href*="${project.id}"] [data-agent-pulse]`)).toBeVisible();
  await expect(card).toContainText('An agent is working here');
  expect(await page.evaluate(() => Reflect.get(window, '__liveMarker'))).toBe('kept');
});
