import { type ChildProcess, spawn, spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { expect, test } from '@playwright/test';
import { z } from 'zod';

import { testDatabase } from '../scripts/test-database.js';

const rootDir = join(import.meta.dirname, '..');
const tsx = join(rootDir, 'node_modules/.bin/tsx');
const PORT = 29394;
const BASE = `http://localhost:${PORT}`;
const PASSWORD = 'closed-registration-e2e';
const EMAIL = 'owner@taskoid.example';
const database = testDatabase('taskoid_e2e_closed');

const closedEnv = {
  ...process.env,
  PORT: String(PORT),
  DATABASE_URL: database.url,
  APP_BASE_URL: BASE,
  APP_BASE_DOMAIN: 'localhost',
  WEB_DIST_DIR: join(rootDir, 'dist/web'),
  AUTH_RATE_LIMIT: 'off',
  SIGN_IN_POLICY: 'closed-registration',
  TENANT_CREATION: 'closed',
  EMAIL_TRANSPORT: 'none',
  OAUTH_SERVER: 'on',
  TOKEN_PEPPERS: '1:e2e-closed-pepper-at-least-32-characters',
};

let server: ChildProcess | undefined;

const waitForHealth = async (): Promise<void> => {
  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline) {
    if (await fetch(`${BASE}/api/health`).then((response) => response.ok, () => false)) return;
    await delay(300);
  }
  throw new Error(`the closed-registration e2e server did not become ready on port ${PORT}`);
};

const ownerCommand = (name: string, args: readonly string[], env: Record<string, string> = {}): string => {
  const result = spawnSync(tsx, [`server/adapters/db/${name}.ts`, ...args], { cwd: rootDir, env: { ...closedEnv, ...env }, encoding: 'utf8' });
  if (result.status !== 0) throw new Error(`${name}: ${result.stderr}`);
  return result.stdout.trim();
};

test.describe.configure({ timeout: 90_000 });

test.beforeAll(async () => {
  test.setTimeout(90_000);
  await database.create();
  ownerCommand('migrate', []);
  ownerCommand('first-account', [], { FIRST_ACCOUNT_EMAIL: EMAIL, FIRST_ACCOUNT_NAME: 'Closed Owner', FIRST_ACCOUNT_HOST: 'localhost' });
  server = spawn(tsx, ['server/app/entry.node.ts'], { cwd: rootDir, stdio: 'inherit', env: closedEnv });
  await waitForHealth();
});

test.afterAll(async () => {
  const child = server;
  if (child !== undefined && child.exitCode === null) {
    const exited = new Promise((resolve) => child.once('exit', resolve));
    child.kill('SIGTERM');
    await exited;
  }
  await database.drop();
});

test('the first account sets its password from the owner-run link, signs in and gives an agent a token', async ({ page, request }) => {
  await page.goto(`${BASE}/register`);
  await expect(page).toHaveURL(`${BASE}/login`);
  await page.goto(`${BASE}/forgot-password`);
  await expect(page).toHaveURL(`${BASE}/login`);
  await expect(page.locator('#login-password')).toBeVisible();
  await expect(page.getByRole('button', { name: 'email me a sign-in link' })).toBeHidden();
  await expect(page.locator('a[href="/register"], a[href="/forgot-password"]')).toHaveCount(0);

  const link = ownerCommand('password-link', [EMAIL]);
  const setPassword = async (): Promise<void> => {
    await page.goto('about:blank');
    await page.goto(link);
    await page.getByLabel('new password').fill(PASSWORD);
    await page.getByLabel('repeat password').fill(PASSWORD);
    await page.getByRole('button', { name: 'set new password' }).click();
  };
  await setPassword();
  await expect(page).toHaveURL(`${BASE}/login`);

  await setPassword();
  await expect(page.getByRole('alert')).toBeVisible();
  await expect(page).toHaveURL(/\/reset-password/);

  await page.goto(`${BASE}/login`);
  await page.locator('#login-email').fill(EMAIL);
  await page.locator('#login-password').fill(PASSWORD);
  await page.getByRole('button', { name: 'sign in', exact: true }).click();
  await expect(page).toHaveURL(/\/app/);

  await page.goto(`${BASE}/app/settings`);
  await page.getByLabel('token name').fill('Codex');
  await page.getByLabel('used by').click();
  await page.getByRole('option', { name: 'codex' }).click();
  await page.getByLabel('agent machine').fill('laptop');
  await page.getByRole('button', { name: 'create token' }).click();
  const secret = await page.getByLabel('new API token').inputValue();
  const me = await request.get(`${BASE}/api/v1/me`, { headers: { authorization: `Bearer ${secret}` } });
  expect(z.object({ data: z.object({ actor: z.object({ kind: z.string() }) }) }).parse(await me.json()).data.actor.kind).toBe('agent');
});
