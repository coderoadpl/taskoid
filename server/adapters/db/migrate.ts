import { neon } from '@neondatabase/serverless';
import { drizzle as drizzleNeonHttp } from 'drizzle-orm/neon-http';
import { migrate as migrateNeonHttp } from 'drizzle-orm/neon-http/migrator';
import pg from 'pg';

import { databaseEnvSchema } from '#core/config.js';

import { applyMigrations } from './apply-migrations.js';
import { withMigrationLock } from './migration-lock.js';
import { grantStatements } from './role-grants.js';

const {
  DATABASE_URL: connectionString,
  DB_DRIVER: driver,
  DATABASE_MIGRATIONS_SCHEMA: migrationsSchema,
  DATABASE_APP_ROLE: appRole,
  DATABASE_BACKUP_ROLE: backupRole,
} = databaseEnvSchema.parse(process.env);

if (driver === 'neon-http') {
  if (appRole !== undefined || backupRole !== undefined) throw new Error('DATABASE_APP_ROLE and DATABASE_BACKUP_ROLE need DB_DRIVER=node-postgres');
  await migrateNeonHttp(drizzleNeonHttp(neon(connectionString)), { migrationsFolder: 'server/drizzle', migrationsSchema });
} else {
  const session = new pg.Client({ connectionString });
  await session.connect();
  try {
    await withMigrationLock(session, async () => {
      await applyMigrations(session, { migrationsFolder: 'server/drizzle', migrationsSchema });
      const grants = grantStatements({ migrationsSchema, appRole, backupRole });
      await session.query('BEGIN');
      try {
        for (const statement of grants) await session.query(statement);
        await session.query('COMMIT');
      } catch (error) {
        await session.query('ROLLBACK').catch(() => undefined);
        throw error;
      }
    });
  } finally {
    await session.end();
  }
}
console.log('Migrations applied');
