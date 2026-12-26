import { spawn } from 'node:child_process';
import { join } from 'node:path';

import { drizzle } from 'drizzle-orm/node-postgres';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { createMigrationStatusReader } from './migration-status.js';
import * as schema from './schema.js';

import { testDatabase } from '../../../scripts/test-database.js';

const database = testDatabase('taskoid_managed_itest');
const suffix = `${String(process.pid)}_${Date.now().toString(36)}`;
const roles = { owner: `managed_owner_${suffix}`, app: `managed_app_${suffix}`, backup: `managed-backup-${suffix}` };
const tsxBin = join(process.cwd(), 'node_modules/.bin/tsx');

const urlFor = (role: string): string => {
  const url = new URL(database.url);
  url.username = role;
  url.password = 'throwaway';
  return url.toString();
};

const migrate = (): Promise<{ code: number | null; output: string }> =>
  new Promise((resolve) => {
    const child = spawn(tsxBin, ['server/adapters/db/migrate.ts'], {
      env: {
        ...process.env, DB_DRIVER: 'node-postgres', DATABASE_URL: urlFor(roles.owner), DATABASE_MIGRATIONS_SCHEMA: 'public',
        DATABASE_APP_ROLE: roles.app, DATABASE_BACKUP_ROLE: roles.backup,
      },
    });
    let output = '';
    child.stdout.on('data', (chunk: Buffer) => { output += chunk.toString(); });
    child.stderr.on('data', (chunk: Buffer) => { output += chunk.toString(); });
    child.on('close', (code) => resolve({ code, output }));
  });

const withClient = async <T>(url: string, use: (client: pg.Client) => Promise<T>): Promise<T> => {
  const client = new pg.Client({ connectionString: url });
  await client.connect();
  try {
    return await use(client);
  } finally {
    await client.end();
  }
};

describe('a managed database without superuser or schema creation', () => {
  beforeAll(async () => {
    await database.create();
    await withClient(database.url, async (admin) => {
      for (const role of Object.values(roles)) await admin.query(`CREATE ROLE ${pg.escapeIdentifier(role)} LOGIN PASSWORD 'throwaway'`);
      await admin.query(`REVOKE CREATE ON DATABASE ${pg.escapeIdentifier(database.name)} FROM PUBLIC`);
      await admin.query('REVOKE CREATE ON SCHEMA public FROM PUBLIC');
      await admin.query(`GRANT USAGE, CREATE ON SCHEMA public TO ${pg.escapeIdentifier(roles.owner)}`);
    });
  });

  afterAll(async () => {
    await database.drop();
    const maintenance = new URL(database.url);
    maintenance.pathname = '/postgres';
    await withClient(maintenance.toString(), async (admin) => {
      for (const role of Object.values(roles)) await admin.query(`DROP ROLE IF EXISTS ${pg.escapeIdentifier(role)}`);
    });
  });

  it('migrates into public twice and leaves the app and backup roles with exactly the rights they need', async () => {
    for (const run of [await migrate(), await migrate()]) expect(run.code, run.output).toBe(0);

    await withClient(urlFor(roles.owner), async (owner) => {
      await expect(owner.query('CREATE SCHEMA refused')).rejects.toThrow('permission denied');
    });
    await withClient(urlFor(roles.app), async (app) => {
      const status = await createMigrationStatusReader(drizzle(app, { schema }), 'public')();
      expect(status.state).toBe('current');
      expect(status.expected).toBeGreaterThan(30);
      await expect(app.query('DELETE FROM __drizzle_migrations')).rejects.toThrow('permission denied');
      await expect(app.query('CREATE TABLE refused (id int)')).rejects.toThrow('permission denied');
      await app.query('DELETE FROM tasks WHERE false');
    });
    await withClient(urlFor(roles.backup), async (backup) => {
      const { rows } = await backup.query<{ hidden: string }>(`SELECT count(*) AS hidden FROM pg_class
        WHERE relnamespace = 'public'::regnamespace AND relkind IN ('r', 'p', 'm', 'S')
          AND NOT CASE relkind WHEN 'S' THEN has_sequence_privilege(oid, 'SELECT') ELSE has_table_privilege(oid, 'SELECT') END`);
      expect(rows[0]?.hidden).toBe('0');
      await expect(backup.query('DELETE FROM tasks WHERE false')).rejects.toThrow('permission denied');
    });
  }, 120_000);
});
