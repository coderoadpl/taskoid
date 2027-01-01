import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';
import pg from 'pg';
import { z } from 'zod';

import { databaseUrlFor } from '../scripts/test-database.js';
import { resolveDatabaseUrl } from '../server/core/config.js';

const rootDir = join(import.meta.dirname, '..');
const BASE = 'http://localhost:29394';
const PASSWORD = 'closed-registration-e2e';
const EMAIL = 'owner@taskoid.example';
const DATABASE_URL = databaseUrlFor(resolveDatabaseUrl(process.env), 'taskoid_e2e_closed');

const passwordLink = (): string => {
  const result = spawnSync(join(rootDir, 'node_modules/.bin/tsx'), ['server/adapters/db/password-link.ts', EMAIL], {
    cwd: rootDir,
    env: { ...process.env, DATABASE_URL, APP_BASE_URL: BASE, SIGN_IN_POLICY: 'closed-registration' },
    encoding: 'utf8',
  });
  if (result.status !== 0) throw new Error(`password-link: ${result.stderr}`);
  return result.stdout.trim();
};

test.describe.configure({ timeout: 90_000 });

// The server outlives a retry, so the account has to lose the password an earlier attempt set.
test.beforeEach(async () => {
  const client = new pg.Client({ connectionString: DATABASE_URL });
  await client.connect();
  try {
    await client.query('DELETE FROM account WHERE user_id = (SELECT id FROM "user" WHERE email = $1)', [EMAIL]);
  } finally {
    await client.end();
  }
});

test('the first account sets its password from the owner-run link, signs in and gives an agent a token', async ({ page, request }) => {
  await page.goto(`${BASE}/register`);
  await expect(page).toHaveURL(`${BASE}/login`);
  await page.goto(`${BASE}/forgot-password`);
  await expect(page).toHaveURL(`${BASE}/login`);
  await expect(page.locator('#login-password')).toBeVisible();
  await expect(page.getByRole('button', { name: 'email me a sign-in link' })).toBeHidden();
  await expect(page.locator('a[href="/register"], a[href="/forgot-password"]')).toHaveCount(0);

  const link = passwordLink();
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
