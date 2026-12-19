import { spawn, type ChildProcess } from 'node:child_process';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { expect, test } from '@playwright/test';
import { z } from 'zod';

import { resolveDatabaseUrl, resolveMailpitSmtpPort } from '../server/core/config.js';

const rootDir = join(import.meta.dirname, '..');
const PORT = 29393;
const BASE = `http://localhost:${PORT}`;
const CALLBACK = 'http://127.0.0.1:53682/callback';
const VERIFIER = `e2e-verifier-${'v'.repeat(40)}`;
const CHALLENGE = createHash('sha256').update(VERIFIER).digest('base64url');

const e2eDatabaseUrl = (): string => {
  const url = new URL(resolveDatabaseUrl(process.env));
  url.pathname = '/taskoid_e2e';
  return url.toString();
};

const tokenSchema = z.object({ access_token: z.string(), refresh_token: z.string() });

let server: ChildProcess | undefined;

const waitForHealth = async (): Promise<void> => {
  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline) {
    const healthy = await fetch(`${BASE}/api/health`).then((response) => response.ok, () => false);
    if (healthy) return;
    await delay(300);
  }
  throw new Error(`the OAuth e2e server did not become ready on port ${PORT}`);
};

test.beforeAll(async () => {
  server = spawn(join(rootDir, 'node_modules/.bin/tsx'), ['server/app/entry.node.ts'], {
    cwd: rootDir,
    stdio: 'inherit',
    env: {
      ...process.env,
      PORT: String(PORT),
      DATABASE_URL: e2eDatabaseUrl(),
      APP_BASE_URL: BASE,
      APP_BASE_DOMAIN: 'localhost',
      WEB_DIST_DIR: join(rootDir, 'dist/web'),
      EMAIL_TRANSPORT: 'smtp',
      SMTP_HOST: 'localhost',
      SMTP_PORT: String(resolveMailpitSmtpPort(process.env)),
      SMTP_SECURE: 'false',
      AUTH_RATE_LIMIT: 'off',
      TOKEN_PEPPERS: '1:e2e-oauth-pepper-at-least-32-characters',
      OAUTH_SERVER: 'on',
    },
  });
  await waitForHealth();
});

test.afterAll(async () => {
  const child = server;
  if (child === undefined || child.exitCode !== null) return;
  const exited = new Promise((resolve) => child.once('exit', resolve));
  child.kill('SIGTERM');
  await exited;
});

test('an app authorized through login and consent shows in Settings until revoked', async ({ page, request }) => {
  const authorize = new URLSearchParams({
    client_id: 'taskoid-cli', redirect_uri: CALLBACK, response_type: 'code', state: 'e2e-state', code_challenge: CHALLENGE,
    code_challenge_method: 'S256', scope: 'projects:read tasks:read', resource: BASE,
  });

  await page.goto(`${BASE}/oauth/authorize?${authorize.toString()}`);
  await expect(page).toHaveURL(/\/login\?returnTo=%2Foauth%2Fauthorize/);

  await page.locator('#login-email').fill('demo@taskoid.test');
  await page.locator('#login-password').fill('demo-taskoid-1234');
  await page.getByRole('button', { name: /sign in/i }).click();
  await expect(page.getByRole('heading', { name: 'Authorize Taskoid CLI' })).toBeVisible();

  await page.route(`${CALLBACK}**`, (route) => route.fulfill({ status: 200, contentType: 'text/plain', body: 'authorized' }));
  const callback = page.waitForRequest((candidate) => candidate.url().startsWith(CALLBACK));
  await page.getByRole('button', { name: 'Allow' }).click();
  const redirected = new URL((await callback).url());
  expect(redirected.searchParams.get('state')).toBe('e2e-state');

  const exchanged = await request.post(`${BASE}/oauth/token`, {
    form: {
      grant_type: 'authorization_code', client_id: 'taskoid-cli', code: redirected.searchParams.get('code') ?? '',
      code_verifier: VERIFIER, redirect_uri: CALLBACK,
    },
  });
  expect(exchanged.status()).toBe(200);
  const { access_token: accessToken } = tokenSchema.parse(await exchanged.json());
  const projects = () => request.get(`${BASE}/api/v1/projects`, { headers: { authorization: `Bearer ${accessToken}` } });
  expect((await projects()).status()).toBe(200);

  await page.goto(`${BASE}/app/settings`);
  const grant = page.getByRole('listitem').filter({ hasText: 'Taskoid CLI' }).first();
  await expect(grant).toContainText('projects:read tasks:read');
  await expect(grant).toContainText('active');

  await grant.getByRole('button', { name: 'revoke access' }).click();
  await grant.getByRole('button', { name: 'confirm revoke' }).click();
  await expect(grant).toContainText('revoked');
  await expect(grant.getByRole('button', { name: 'revoke access' })).toBeHidden();

  expect((await projects()).status()).toBe(401);
});
