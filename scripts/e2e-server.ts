import { resolveMailpitApiUrl, resolveMailpitSmtpPort } from '../server/core/config.js';

import { fail } from './smoke-cli.js';
import { clearMailpit, waitForMailpit } from './mailpit.js';
import {
  bootServer,
  buildWebIfStale,
  databaseUrlFor,
  ensurePortFree,
  migrateAndSeed,
  registerLocalhostTenant,
  runSetup,
  setupDatabase,
  waitForHealth,
  WEB_DIST_DIR,
} from './e2e-stack.js';

// A fixed high port keeps the Playwright baseURL static (single-tenant page,
// like production). The e2e stack is torn down and rebuilt every run. It stays
// below the ephemeral ranges (Linux 32768+, macOS 49152+): an outbound socket
// that drew it as a source port sits in TIME_WAIT for 60s and fails the bind (#68).
const PORT = 29390;
const START_TIMEOUT_MS = 60_000;
const E2E_DB = 'taskoid_e2e';
const mailpitApiUrl = resolveMailpitApiUrl(process.env);
const e2eDatabaseUrl = databaseUrlFor(E2E_DB);

await runSetup(async () => {
  console.log('e2e: preparing isolated database...');
  await setupDatabase(E2E_DB);
  await migrateAndSeed(e2eDatabaseUrl);
  await registerLocalhostTenant(e2eDatabaseUrl);
  console.log('e2e: waiting for Mailpit...');
  await waitForMailpit(mailpitApiUrl).catch((cause: unknown) => {
    fail(`Mailpit is not reachable at ${mailpitApiUrl}. Is it up (pnpm run db:up)?\n${String(cause)}`);
  });
  await clearMailpit(mailpitApiUrl);
  await buildWebIfStale();
  await ensurePortFree(PORT);
  console.log(`e2e: booting server on port ${PORT}...`);
  bootServer({
    PORT: String(PORT),
    DATABASE_URL: e2eDatabaseUrl,
    APP_BASE_URL: `http://localhost:${PORT}`,
    APP_BASE_DOMAIN: 'localhost',
    WEB_DIST_DIR,
    // Real smtp transport → the dev/CI Mailpit captures the magic-link send.
    EMAIL_TRANSPORT: 'smtp',
    SMTP_HOST: 'localhost',
    SMTP_PORT: String(resolveMailpitSmtpPort(process.env)),
    SMTP_SECURE: 'false',
    // Surfaced by the domains settings page (US-019) as the DNS record tenants
    // create; the noop provisioner still verifies every domain regardless.
    SELF_HOST_TARGET_CNAME: 'apps.taskoid.test',
    // The suite fires many sign-ins from one shared bucket (no client IP
    // behind the harness) — production keeps the limiter on.
    AUTH_RATE_LIMIT: 'off',
  });
  await waitForHealth(PORT, START_TIMEOUT_MS);
  console.log(`e2e: server ready on http://localhost:${PORT}`);
});
