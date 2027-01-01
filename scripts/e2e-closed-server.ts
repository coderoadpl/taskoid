import { assert, run, tsxBin } from './smoke-cli.js';
import { bootServer, databaseUrlFor, ensurePortFree, runSetup, setupDatabase, waitForHealth, WEB_DIST_DIR } from './e2e-stack.js';

const PORT = 29394;
const MAIN_E2E_PORT = 29390;
const START_TIMEOUT_MS = 180_000;
const E2E_DB = 'taskoid_e2e_closed';

const appBaseUrl = `http://localhost:${PORT}`;
const closedEnv = {
  PORT: String(PORT),
  DATABASE_URL: databaseUrlFor(E2E_DB),
  APP_BASE_URL: appBaseUrl,
  APP_BASE_DOMAIN: 'localhost',
  WEB_DIST_DIR,
  AUTH_RATE_LIMIT: 'off',
  SIGN_IN_POLICY: 'closed-registration',
  TENANT_CREATION: 'closed',
  EMAIL_TRANSPORT: 'none',
  OAUTH_SERVER: 'on',
  TOKEN_PEPPERS: '1:e2e-closed-pepper-at-least-32-characters',
};

const ownerCommand = async (name: string, env: Record<string, string> = {}): Promise<void> => {
  const result = await run(tsxBin, [`server/adapters/db/${name}.ts`], { ...closedEnv, ...env });
  assert(result.code === 0, `${name} failed:\n${result.stdout}${result.stderr}`);
};

await runSetup(async () => {
  console.log('e2e-closed: waiting for the main e2e server and its web bundle...');
  await waitForHealth(MAIN_E2E_PORT, START_TIMEOUT_MS);
  await setupDatabase(E2E_DB);
  await ownerCommand('migrate');
  await ownerCommand('first-account', {
    FIRST_ACCOUNT_EMAIL: 'owner@taskoid.example',
    FIRST_ACCOUNT_NAME: 'Closed Owner',
    FIRST_ACCOUNT_HOST: 'localhost',
  });
  await ensurePortFree(PORT);
  console.log(`e2e-closed: booting server on port ${PORT}...`);
  bootServer(closedEnv);
  await waitForHealth(PORT, START_TIMEOUT_MS);
  console.log(`e2e-closed: server ready on ${appBaseUrl}`);
});
