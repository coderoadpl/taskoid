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
  await migrateNeonHttp(drizzleNeonHttp(neon(connectionString)), { migrationsFolder: 'server/drizzle', migrationsSchema });
} else {
  const session = new pg.Client({ connectionString });
  await session.connect();
  try {
    await withMigrationLock(session, async () => {
      await applyMigrations(session, { migrationsFolder: 'server/drizzle', migrationsSchema });
      for (const statement of grantStatements({ migrationsSchema, appRole, backupRole })) await session.query(statement);
    });
  } finally {
    await session.end();
  }
}
console.log('Migrations applied');
