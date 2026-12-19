import { spawnSync, type ChildProcess } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { resolveDatabaseUrl, resolveMailpitApiUrl } from '../server/core/config.js';

import { assert, driveCli, fail, rootDir, run, SmokeFailure, tsxBin } from './smoke-cli.js';
import { bootServer, ephemeralPort, killServer } from './server-harness.js';
import { waitForMailpit } from './mailpit.js';
import { assertCliBinary } from './smoke-binary.js';
import { defaultSmokeDatabaseDeps, smokeDatabaseName, withSmokeDatabase, type SmokeDatabaseLease } from './smoke-database.js';

const mailpitApiUrl = resolveMailpitApiUrl(process.env);
const baseDatabaseUrl = resolveDatabaseUrl(process.env);

const dropOptionalDependencyEdges = (entry: readonly string[]): string[] => {
  const kept: string[] = [];
  let inOptionalEdges = false;
  for (const line of entry) {
    if (/^ {4}optionalDependencies:$/.test(line)) {
      inOptionalEdges = true;
      continue;
    }
    if (inOptionalEdges && /^ {6}\S/.test(line)) continue;
    inOptionalEdges = false;
    kept.push(line);
  }
  return kept;
};

// Platform-conditional optional entries (os/cpu/libc-gated packages such as
// esbuild binaries or fsevents) legitimately differ between the committed
// lockfile and what a non-linux host installed, so they are excluded from the
// comparison on BOTH sides; everything else — importers, settings, every
// unconditional package — must still match exactly.
const normalizeLockfile = (raw: string): string => {
  const out: string[] = [];
  let section = '';
  let entry: string[] = [];

  const flushEntry = (): void => {
    if (entry.length === 0) return;
    const platformConditional =
      section === 'packages:' && entry.some((line) => /^ {4}(?:os|cpu|libc): /.test(line));
    const optionalSnapshot =
      section === 'snapshots:' && entry.some((line) => /^ {4}optional: true$/.test(line));
    if (!platformConditional && !optionalSnapshot) {
      out.push(...(section === 'snapshots:' ? dropOptionalDependencyEdges(entry) : entry));
    }
    entry = [];
  };

  for (const line of raw.split('\n')) {
    if (/^\S/.test(line)) {
      flushEntry();
      section = line;
      out.push(line);
      continue;
    }
    if (section === 'packages:' || section === 'snapshots:') {
      if (/^ {2}\S/.test(line)) flushEntry();
      if (entry.length > 0 || /^ {2}\S/.test(line)) {
        entry.push(line);
        continue;
      }
    }
    out.push(line);
  }
  flushEntry();
  return out.join('\n');
};

const checkLockfileDrift = (): void => {
  const verification = spawnSync(
    'pnpm',
    ['install', '--frozen-lockfile', '--lockfile-only'],
    { cwd: rootDir, encoding: 'utf8' },
  );
  if (verification.status !== 0) {
    fail(
      `pnpm-lock.yaml does not match package.json:\n${verification.stdout}${verification.stderr}`,
    );
  }
  const source = readFileSync(join(rootDir, 'pnpm-lock.yaml'), 'utf8');
  let installed: string;
  try {
    installed = readFileSync(join(rootDir, 'node_modules/.pnpm/lock.yaml'), 'utf8');
  } catch {
    throw new SmokeFailure(
      'Dependencies are not installed (node_modules/.pnpm/lock.yaml missing). Run: pnpm install --frozen-lockfile',
    );
  }
  if (normalizeLockfile(installed) !== normalizeLockfile(source)) {
    fail(
      'Installed dependency tree does not match pnpm-lock.yaml. Run: pnpm install --frozen-lockfile',
    );
  }
};

const migrateAndSeed = async (databaseUrl: string): Promise<void> => {
  const migrate = await run(tsxBin, ['server/adapters/db/migrate.ts'], { DATABASE_URL: databaseUrl });
  assert(migrate.code === 0, `Migration failed:\n${migrate.stdout}${migrate.stderr}`);
  const seed = await run(tsxBin, ['server/adapters/db/seed.ts'], { DATABASE_URL: databaseUrl });
  assert(seed.code === 0, `Seed failed:\n${seed.stdout}${seed.stderr}`);
};

const startedAt = Date.now();
const homes: string[] = [];
let server: ChildProcess | null = null;
let lease: SmokeDatabaseLease | null = null;

const stopServer = async (): Promise<void> => {
  const running = server;
  server = null;
  if (running) await killServer(running);
};

const removeHomes = (): void => {
  for (const dir of homes.splice(0)) rmSync(dir, { recursive: true, force: true });
};

let tearingDown = false;
const interrupted = (signal: NodeJS.Signals, code: number): void => {
  // tsx relays the terminal's signal to this process, so one Ctrl-C arrives twice.
  process.on(signal, () => {
    if (tearingDown) return;
    tearingDown = true;
    console.error(`\nsmoke: ${signal}, tearing down...`);
    void stopServer()
      .then(() => lease?.release())
      .catch((cause: unknown) => console.error(`smoke: teardown failed: ${String(cause)}`))
      .finally(() => {
        removeHomes();
        process.exit(code);
      });
  });
};
interrupted('SIGINT', 130);
interrupted('SIGTERM', 143);

try {
  console.log('smoke: checking lockfile drift...');
  checkLockfileDrift();
  const smokeDb = smokeDatabaseName(process.env);
  console.log(`smoke: preparing isolated database ${smokeDb}...`);
  await withSmokeDatabase(baseDatabaseUrl, smokeDb, defaultSmokeDatabaseDeps(), async (acquired) => {
    lease = acquired;
    try {
      await migrateAndSeed(acquired.url);
      console.log('smoke: waiting for Mailpit...');
      await waitForMailpit(mailpitApiUrl).catch((cause: unknown) => {
        fail(`Mailpit is not reachable at ${mailpitApiUrl}. Is it up (pnpm run db:up)?\n${String(cause)}`);
      });
      const port = await ephemeralPort();
      console.log(`smoke: booting server on port ${port}...`);
      const webDistDir = mkdtempSync(join(tmpdir(), 'smoke-web-'));
      homes.push(webDistDir);
      // Minimal SPA shell so the server serves index.html — smoke asserts its
      // revalidate-always cache header (Vercel parity) without a full web build.
      writeFileSync(join(webDistDir, 'index.html'), '<!doctype html><title>taskoid smoke</title>\n');
      server = await bootServer({ port, databaseUrl: acquired.url, webDistDir });
      console.log('smoke: driving the CLI...');
      await driveCli(
        {
          baseUrl: `http://localhost:${port}`,
          email: 'demo@taskoid.test',
          password: 'demo-taskoid-1234',
          tenant: 'acme',
          mailpitApiUrl,
        },
        homes,
      );
      console.log('smoke: building and driving the single-file CLI binary...');
      await assertCliBinary({ baseUrl: `http://localhost:${port}`, email: 'demo@taskoid.test', password: 'demo-taskoid-1234', tenant: 'acme' }, homes);
    } finally {
      await stopServer();
    }
  });
  console.log(`smoke: dropped ${smokeDb}`);
  console.log(`\nsmoke: PASS (${((Date.now() - startedAt) / 1000).toFixed(1)}s)`);
} catch (error) {
  const message = error instanceof SmokeFailure ? error.message : String(error);
  console.error(`\nsmoke: FAIL\n${message}`);
  process.exitCode = 1;
} finally {
  removeHomes();
}
