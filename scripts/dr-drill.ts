import { randomBytes } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import pg from 'pg';

import { createCliAgent } from './cli-agent.js';
import { assertDrWorkloadPresent, captureDrState, diffDrStates, diffTableCounts, signIn, writeDrWorkload, type TableCounts } from './dr-workload.js';
import { ensurePgClient, pgClientEnv } from './pg-client.js';
import { bootServer, ephemeralPort, killServer } from './server-harness.js';
import { databaseUrlFor, startSeededServer } from './seeded-stack.js';
import { assert, rootDir, run, SmokeFailure, tsxBin } from './smoke-cli.js';

const SOURCE_DB = 'taskoid_dr_source';
const RESTORE_DB = 'taskoid_dr_restore';
const PROTECTED_DBS = new Set(['taskoid', 'taskoid_smoke', 'taskoid_e2e', 'taskoid_demo', 'postgres', 'template0', 'template1']);
const NFR9_LIMIT_MS = 30 * 60 * 1000;
const DEMO_EMAIL = 'demo@taskoid.test';
const DEMO_PASSWORD = 'demo-taskoid-1234';
const TENANT = 'acme';

for (const name of [SOURCE_DB, RESTORE_DB]) assert(!PROTECTED_DBS.has(name), `the drill must never touch ${name}`);

const tableCountsSql = readFileSync(join(rootDir, 'ops/backup/table-counts.sql'), 'utf8');

const tableCounts = async (databaseUrl: string): Promise<TableCounts> => {
  const client = new pg.Client({ connectionString: databaseUrl });
  await client.connect();
  try {
    const result = await client.query<{ table_name: string; row_count: string }>(tableCountsSql);
    return Object.fromEntries(result.rows.map((row) => [row.table_name, Number(row.row_count)]));
  } finally {
    await client.end();
  }
};

const libpqEnv = (databaseUrl: string): NodeJS.ProcessEnv => {
  const url = new URL(databaseUrl);
  return {
    PGHOST: url.hostname,
    PGPORT: url.port || '5432',
    PGUSER: decodeURIComponent(url.username),
    PGPASSWORD: decodeURIComponent(url.password),
    PGDATABASE: url.pathname.slice(1),
  };
};

const phases: Record<string, number> = {};
const timed = async <T>(phase: string, work: () => Promise<T>): Promise<T> => {
  const started = Date.now();
  try {
    return await work();
  } finally {
    phases[phase] = Date.now() - started;
    console.log(`dr:drill: ${phase} ${(phases[phase] / 1000).toFixed(1)}s`);
  }
};

const scratch: string[] = [];
const scratchDir = (prefix: string): string => {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  scratch.push(dir);
  return dir;
};

const stops: (() => Promise<void>)[] = [];
let exitCode = 0;
try {
  const client = await timed('pg client (one-time provisioning, outside the drill time)', ensurePgClient);
  console.log(`dr:drill: PostgreSQL client ${client.version} from ${client.source}`);
  const drillStarted = Date.now();

  const source = await timed('source database (create, migrate, seed, boot)', () => startSeededServer(SOURCE_DB, { AUTH_RATE_LIMIT: 'off' }));
  stops.push(source.stop);
  const sourceAgent = createCliAgent({ baseUrl: source.baseUrl, tenant: TENANT, home: scratchDir('dr-source-cli-') });
  const sourceState = await timed('workload through the CLI', async () => {
    await signIn(sourceAgent, DEMO_EMAIL, DEMO_PASSWORD);
    await writeDrWorkload(sourceAgent);
    return captureDrState(sourceAgent);
  });
  assertDrWorkloadPresent(sourceState);
  await source.stop();
  stops.pop();
  const sourceCounts = await tableCounts(source.databaseUrl);

  const keyDir = scratchDir('dr-key-');
  const passphraseFile = join(keyDir, 'backup-passphrase');
  writeFileSync(passphraseFile, `${randomBytes(48).toString('base64')}\n`, { mode: 0o600 });
  const backupDir = scratchDir('dr-backups-');
  const toolEnv = pgClientEnv(client);
  const artifact = await timed('backup (pg_dump, encrypt, verify, publish)', async () => {
    const backup = await run('sh', ['ops/backup/backup.sh', 'once'], {
      ...toolEnv,
      ...libpqEnv(source.databaseUrl),
      BACKUP_PASSPHRASE_FILE: passphraseFile,
      BACKUP_DIR: backupDir,
      BACKUP_RETENTION_DAYS: '1',
    });
    assert(backup.code === 0, `backup.sh failed (exit ${String(backup.code)}):\n${backup.stderr}`);
    const published = backup.stdout.trim().split('\n').at(-1);
    assert(published !== undefined && published.endsWith('.dump.gpg'), `backup.sh did not name an artifact:\n${backup.stdout}`);
    return published;
  });

  await timed('restore (checksum, decrypt, pg_restore into a fresh database)', async () => {
    const restore = await run('sh', ['ops/backup/restore.sh', artifact], {
      ...toolEnv,
      ...libpqEnv(databaseUrlFor(RESTORE_DB)),
      PGDATABASE: undefined,
      PASSPHRASE_FILE: passphraseFile,
      RESTORE_MODE: 'direct',
      RESTORE_DATABASE: RESTORE_DB,
      RESTORE_CONFIRM: RESTORE_DB,
    });
    assert(restore.code === 0, `restore.sh failed (exit ${String(restore.code)}):\n${restore.stdout}${restore.stderr}`);
  });

  const restoredUrl = databaseUrlFor(RESTORE_DB);
  const countDiff = diffTableCounts(sourceCounts, await tableCounts(restoredUrl));
  assert(countDiff.length === 0, `restored row counts differ:\n${countDiff.join('\n')}`);
  const migrate = await run(tsxBin, ['server/adapters/db/migrate.ts'], { DATABASE_URL: restoredUrl });
  assert(migrate.code === 0, `migrations on the restored database failed:\n${migrate.stdout}${migrate.stderr}`);
  const afterMigrateDiff = diffTableCounts(sourceCounts, await tableCounts(restoredUrl));
  assert(afterMigrateDiff.length === 0, `startup migrations changed the restored database:\n${afterMigrateDiff.join('\n')}`);

  const restoredState = await timed('verify the restored stack through the CLI', async () => {
    const webDistDir = scratchDir('dr-web-');
    writeFileSync(join(webDistDir, 'index.html'), '<!doctype html><title>taskoid</title>\n');
    const port = await ephemeralPort();
    const server = await bootServer({ port, databaseUrl: restoredUrl, webDistDir, env: { AUTH_RATE_LIMIT: 'off' } });
    stops.push(() => killServer(server));
    const agent = createCliAgent({ baseUrl: `http://localhost:${String(port)}`, tenant: TENANT, home: scratchDir('dr-restore-cli-') });
    await signIn(agent, DEMO_EMAIL, DEMO_PASSWORD);
    return captureDrState(agent);
  });
  const stateDiff = diffDrStates(sourceState, restoredState);
  assert(stateDiff.length === 0, `the restored stack answers differently through the CLI:\n${stateDiff.join('\n')}`);

  const drillMs = Date.now() - drillStarted;
  const result = {
    drillSeconds: Math.round(drillMs / 100) / 10,
    limitSeconds: NFR9_LIMIT_MS / 1000,
    withinNfr9: drillMs < NFR9_LIMIT_MS,
    phasesSeconds: Object.fromEntries(Object.entries(phases).map(([phase, ms]) => [phase, Math.round(ms / 100) / 10])),
    pgClient: { version: client.version, source: client.source },
    tables: Object.keys(sourceCounts).length,
    rows: Object.values(sourceCounts).reduce((sum, count) => sum + count, 0),
    auditEvents: sourceState.audit.length,
    recordedAt: new Date().toISOString(),
  };
  mkdirSync(join(rootDir, 'test-results'), { recursive: true });
  writeFileSync(join(rootDir, 'test-results', 'dr-drill.json'), `${JSON.stringify(result, null, 2)}\n`);
  console.log(JSON.stringify(result, null, 2));
  assert(result.withinNfr9, `the drill took ${String(result.drillSeconds)}s, above the NFR-9 limit of ${String(result.limitSeconds)}s`);
  console.log(`\ndr:drill: PASS (${String(result.drillSeconds)}s, ${String(result.tables)} tables and ${String(result.auditEvents)} audit events identical after restore)`);
} catch (error) {
  console.error(`\ndr:drill: FAIL\n${error instanceof SmokeFailure ? error.message : String(error)}`);
  exitCode = 1;
} finally {
  for (const stop of stops.reverse()) await stop();
  for (const dir of scratch) rmSync(dir, { recursive: true, force: true });
}
process.exitCode = exitCode;
