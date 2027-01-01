import { resolveMailpitSmtpPort } from '../server/core/config.js';

import { bootServer, databaseUrlFor, ensurePortFree, runSetup, waitForHealth, WEB_DIST_DIR } from './e2e-stack.js';

const PORT = 29393;
const MAIN_E2E_PORT = 29390;
const START_TIMEOUT_MS = 180_000;

const appBaseUrl = `http://localhost:${PORT}`;

await runSetup(async () => {
  console.log('e2e-oauth: waiting for the main e2e server, its database and its web bundle...');
  await waitForHealth(MAIN_E2E_PORT, START_TIMEOUT_MS);
  await ensurePortFree(PORT);
  console.log(`e2e-oauth: booting server on port ${PORT}...`);
  bootServer({
    PORT: String(PORT),
    DATABASE_URL: databaseUrlFor('taskoid_e2e'),
    APP_BASE_URL: appBaseUrl,
    APP_BASE_DOMAIN: 'localhost',
    WEB_DIST_DIR,
    EMAIL_TRANSPORT: 'smtp',
    SMTP_HOST: 'localhost',
    SMTP_PORT: String(resolveMailpitSmtpPort(process.env)),
    SMTP_SECURE: 'false',
    AUTH_RATE_LIMIT: 'off',
    TOKEN_PEPPERS: '1:e2e-oauth-pepper-at-least-32-characters',
    OAUTH_SERVER: 'on',
  });
  await waitForHealth(PORT, START_TIMEOUT_MS);
  console.log(`e2e-oauth: server ready on ${appBaseUrl}`);
});
