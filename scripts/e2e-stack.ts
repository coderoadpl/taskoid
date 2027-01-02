import { exec, spawn } from 'node:child_process';
import net from 'node:net';
import { join } from 'node:path';

import pg from 'pg';

import { distFreshnessWarning } from '../server/app/dist-freshness.js';

import { resolveDatabaseUrl } from '../server/core/config.js';

import { assert, delay, fail, rootDir, run, SmokeFailure, tsxBin } from './smoke-cli.js';

export const WEB_DIST_DIR = join(rootDir, 'dist/web');

export const baseDatabaseUrl = resolveDatabaseUrl(process.env);

export const databaseUrlFor = (database: string): string => {
  const url = new URL(baseDatabaseUrl);
  url.pathname = `/${database}`;
  return url.toString();
};

export const setupDatabase = async (database: string): Promise<void> => {
  const client = new pg.Client({ connectionString: baseDatabaseUrl });
  try {
    await client.connect();
    // Fresh, isolated database each run so e2e never touches dev-seeded data.
    await client.query(`DROP DATABASE IF EXISTS ${database} WITH (FORCE)`);
    await client.query(`CREATE DATABASE ${database}`);
  } catch (cause) {
    fail(
      `Could not prepare the e2e database "${database}". Is the dev Postgres up (pnpm run db:up)?\n${String(cause)}`,
    );
  } finally {
    await client.end();
  }
};

export const migrateAndSeed = async (databaseUrl: string): Promise<void> => {
  const migrate = await run(tsxBin, ['server/adapters/db/migrate.ts'], { DATABASE_URL: databaseUrl });
  assert(migrate.code === 0, `Migration failed:\n${migrate.stdout}${migrate.stderr}`);
  const seed = await run(tsxBin, ['server/adapters/db/seed.ts'], { DATABASE_URL: databaseUrl });
  assert(seed.code === 0, `Seed failed:\n${seed.stdout}${seed.stderr}`);
};

export const buildWebIfStale = async (): Promise<void> => {
  if (distFreshnessWarning(WEB_DIST_DIR, rootDir) === null) return;
  console.log('e2e: web bundle missing or stale, building...');
  const build = await run(join(rootDir, 'node_modules/.bin/vite'), [
    'build',
    '--config',
    'web/vite.config.ts',
  ], {});
  assert(build.code === 0, `build:web failed:\n${build.stdout}${build.stderr}`);
};

const isPortFree = (port: number): Promise<boolean> =>
  new Promise((resolve) => {
    const probe = net.createServer();
    probe.once('error', () => resolve(false));
    probe.once('listening', () => probe.close(() => resolve(true)));
    probe.listen(port, '0.0.0.0');
  });

// A hardcoded port keeps the Playwright baseURL static, but on CI a leftover
// listener or a TIME_WAIT socket from an earlier run in the same job makes the
// server's bind fail with EADDRINUSE — killing the whole e2e job before any
// test runs, which `retries` cannot recover. Wait the transient out, and after
// a grace period force-free the port (fuser is Linux-only; the exec no-ops
// elsewhere — dev reuses the existing server anyway).
export const ensurePortFree = async (port: number): Promise<void> => {
  for (let attempt = 0; attempt < 20; attempt += 1) {
    if (await isPortFree(port)) return;
    if (attempt === 4) await new Promise<void>((resolve) => exec(`fuser -k ${port}/tcp`, () => resolve()));
    await delay(500);
  }
  throw new SmokeFailure(`port ${port} is still occupied after 10s; cannot boot the e2e server`);
};

export const bootServer = (env: NodeJS.ProcessEnv): void => {
  const child = spawn(tsxBin, ['server/app/entry.node.ts'], {
    cwd: rootDir,
    stdio: 'inherit',
    env: { ...process.env, ...env },
  });
  child.on('exit', (code) => process.exit(code ?? 0));
  const forward = (signal: NodeJS.Signals): void => {
    child.kill(signal);
  };
  process.on('SIGTERM', () => forward('SIGTERM'));
  process.on('SIGINT', () => forward('SIGINT'));
};

const healthRetry = (ms: number, signal: AbortSignal): Promise<void> => new Promise((resolve) => {
  if (signal.aborted) { resolve(); return; }
  const done = () => {
    clearTimeout(timer);
    signal.removeEventListener('abort', done);
    resolve();
  };
  const timer = setTimeout(done, ms);
  signal.addEventListener('abort', done, { once: true });
});

export const waitForHealth = async (port: number, timeoutMs = 20_000): Promise<void> => {
  const controller = new AbortController();
  const deadline = Date.now() + timeoutMs;
  const timer = setTimeout(() => { controller.abort(); }, timeoutMs);
  try {
    while (!controller.signal.aborted) {
      try {
        const response = await fetch(`http://localhost:${String(port)}/api/health`, { signal: controller.signal });
        if (response.ok && !controller.signal.aborted) return;
      } catch {
        if (controller.signal.aborted) break;
      }
      const remaining = deadline - Date.now();
      if (remaining <= 0) break;
      await healthRetry(Math.min(300, remaining), controller.signal);
    }
    throw new SmokeFailure(`e2e server did not become ready within ${String(timeoutMs / 1000)}s on port ${String(port)}`);
  } finally {
    clearTimeout(timer);
  }
};

export const runSetup = async (steps: () => Promise<void>): Promise<void> => {
  try {
    await steps();
  } catch (error) {
    const message = error instanceof SmokeFailure ? error.message : String(error);
    console.error(`\ne2e setup: FAIL\n${message}`);
    process.exit(1);
  }
};

/**
 * Production serves one tenant per domain; the browser resolves the tenant from
 * the Host header, never a header the CLI injects. Registering `localhost` as a
 * verified custom domain for the seeded `acme` tenant makes http://localhost the
 * single-tenant page it would be in production, so the login flow lands straight
 * on that tenant's ledger.
 */
export const registerLocalhostTenant = async (databaseUrl: string): Promise<void> => {
  const client = new pg.Client({ connectionString: databaseUrl });
  try {
    await client.connect();
    await client.query(
      `INSERT INTO tenant_domains (id, tenant_id, domain, kind, verified)
       VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT (domain) DO NOTHING`,
      ['domain-e2e-localhost', 'tenant-acme', 'localhost', 'custom', true],
    );
  } finally {
    await client.end();
  }
};
