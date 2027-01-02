import { createServer } from 'node:http';

import pg from 'pg';
import { z } from 'zod';

import { encodePublicId } from '@taskoid/domain';

import { togetherRedirectUri } from '../server/adapters/auth/together-plugin.js';

import { assert, run, tsxBin } from './smoke-cli.js';
import {
  bootServer,
  databaseUrlFor,
  ensurePortFree,
  migrateAndSeed,
  registerLocalhostTenant,
  runSetup,
  setupDatabase,
  waitForHealth,
  WEB_DIST_DIR,
} from './e2e-stack.js';
import { createMockOidcIssuer, readBody, serveFromIssuer, type MockOidcIssuer } from './mock-oidc-issuer.js';

const START_TIMEOUT_MS = 60_000;
const PORT = 29391;
const ISSUER_PORT = 29392;
const MAIN_E2E_PORT = 29390;
const E2E_DB = 'taskoid_e2e_together';
const OWNER_SUBJECT = 'e2e-owner-subject';
const CLIENT_ID = 'taskoid-e2e';
const CLIENT_SECRET = 'e2e-client-secret-value';
const SUBJECT_CONTROL_PATH = '/__e2e/subject';

const appBaseUrl = `http://localhost:${PORT}`;
const issuerUrl = `http://127.0.0.1:${ISSUER_PORT}`;
const databaseUrl = databaseUrlFor(E2E_DB);

const ownerRowSchema = z.object({ user_id: z.string(), public_id: z.string() });

const readSeededOwner = async (): Promise<{ userId: string; workspaceId: string }> => {
  const client = new pg.Client({ connectionString: databaseUrl });
  try {
    await client.connect();
    const result = await client.query(
      `SELECT a.user_id, t.public_id FROM tenant_admins a JOIN tenants t ON t.id = a.tenant_id
       WHERE t.id = 'tenant-acme' AND a.role = 'owner'`,
    );
    const owner = ownerRowSchema.parse(result.rows[0]);
    const workspaceId = encodePublicId('wsp', owner.public_id);
    assert(workspaceId !== null, 'The seeded acme workspace has no public id');
    return { userId: owner.user_id, workspaceId };
  } finally {
    await client.end();
  }
};

const setSubject = async (issuer: MockOidcIssuer, body: Promise<Buffer>): Promise<void> => {
  const subject = (await body).toString('utf8');
  issuer.identity.sub = subject === '' ? OWNER_SUBJECT : subject;
};

const startIssuer = async (): Promise<void> => {
  const issuer = createMockOidcIssuer({
    issuer: issuerUrl,
    clientId: CLIENT_ID,
    clientSecret: CLIENT_SECRET,
    redirectUri: togetherRedirectUri(appBaseUrl),
  });
  issuer.identity.sub = OWNER_SUBJECT;
  const server = createServer((incoming, outgoing) => {
    const handled =
      incoming.url === SUBJECT_CONTROL_PATH && incoming.method === 'PUT'
        ? setSubject(issuer, readBody(incoming)).then(() => outgoing.writeHead(204).end())
        : serveFromIssuer(issuer, incoming, outgoing);
    handled.catch(() => {
      outgoing.destroy();
    });
  });
  await new Promise<void>((resolve) => server.listen(ISSUER_PORT, '127.0.0.1', resolve));
};

await runSetup(async () => {
  console.log('e2e-together: waiting for the main e2e server and its web bundle...');
  await waitForHealth(MAIN_E2E_PORT, 120_000);
  await setupDatabase(E2E_DB);
  await migrateAndSeed(databaseUrl);
  await registerLocalhostTenant(databaseUrl);
  const owner = await readSeededOwner();
  const block = {
    TOGETHER_OIDC_ISSUER: issuerUrl,
    TOGETHER_OIDC_CLIENT_ID: CLIENT_ID,
    TOGETHER_OIDC_CLIENT_SECRET: CLIENT_SECRET,
    TOGETHER_OIDC_OWNER_SUBJECT: OWNER_SUBJECT,
    TOGETHER_OIDC_OWNER_USER_ID: owner.userId,
    TOGETHER_OIDC_OWNER_WORKSPACE_ID: owner.workspaceId,
  };
  const linked = await run(tsxBin, ['server/adapters/db/link-owner.ts'], {
    DATABASE_URL: databaseUrl,
    APP_BASE_URL: appBaseUrl,
    ...block,
  });
  assert(linked.code === 0, `link-owner failed:\n${linked.stdout}${linked.stderr}`);
  await ensurePortFree(ISSUER_PORT);
  await startIssuer();
  await ensurePortFree(PORT);
  console.log(`e2e-together: booting server on port ${PORT}...`);
  bootServer({
    PORT: String(PORT),
    DATABASE_URL: databaseUrl,
    APP_BASE_URL: appBaseUrl,
    APP_BASE_DOMAIN: 'localhost',
    WEB_DIST_DIR,
    AUTH_RATE_LIMIT: 'off',
    SIGN_IN_POLICY: 'open',
    ...block,
  });
  await waitForHealth(PORT, START_TIMEOUT_MS);
  console.log(`e2e-together: server ready on ${appBaseUrl}`);
});
