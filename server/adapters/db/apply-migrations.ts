import { readMigrationFiles } from 'drizzle-orm/migrator';
import pg from 'pg';

import { MIGRATIONS_TABLE } from './migration-status.js';

interface ApplyMigrationsOptions {
  migrationsFolder: string;
  migrationsSchema: string;
}

/**
 * Same ledger and order as drizzle's own migrator, which always sends CREATE SCHEMA:
 * PostgreSQL refuses that to a role without CREATE on the database even when the schema exists.
 */
export const applyMigrations = async (client: pg.Client, { migrationsFolder, migrationsSchema }: ApplyMigrationsOptions): Promise<void> => {
  const schema = pg.escapeIdentifier(migrationsSchema);
  const ledger = `${schema}.${pg.escapeIdentifier(MIGRATIONS_TABLE)}`;
  const { rowCount: schemaCount } = await client.query('SELECT 1 FROM pg_namespace WHERE nspname = $1', [migrationsSchema]);
  if (schemaCount === 0) await client.query(`CREATE SCHEMA ${schema}`);
  await client.query(`CREATE TABLE IF NOT EXISTS ${ledger} (id SERIAL PRIMARY KEY, hash text NOT NULL, created_at bigint)`);
  const { rows } = await client.query<{ created_at: string }>(`SELECT created_at FROM ${ledger} ORDER BY created_at DESC LIMIT 1`);
  const last = rows[0] === undefined ? undefined : Number(rows[0].created_at);

  await client.query('BEGIN');
  try {
    for (const migration of readMigrationFiles({ migrationsFolder })) {
      if (last !== undefined && last >= migration.folderMillis) continue;
      for (const statement of migration.sql) await client.query(statement);
      await client.query(`INSERT INTO ${ledger} (hash, created_at) VALUES ($1, $2)`, [migration.hash, migration.folderMillis]);
    }
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  }
};
