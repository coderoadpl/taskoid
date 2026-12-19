import { neon } from '@neondatabase/serverless';
import { drizzle as drizzleNeonHttp } from 'drizzle-orm/neon-http';
import { migrate as migrateNeonHttp } from 'drizzle-orm/neon-http/migrator';
import { drizzle as drizzleNodePg } from 'drizzle-orm/node-postgres';
import { migrate as migrateNodePg } from 'drizzle-orm/node-postgres/migrator';
import pg from 'pg';

import { databaseEnvSchema } from '#core/config.js';

import { withMigrationLock } from './migration-lock.js';

const { DATABASE_URL: connectionString, DB_DRIVER: driver } = databaseEnvSchema.parse(process.env);

if (driver === 'neon-http') {
  await migrateNeonHttp(drizzleNeonHttp(neon(connectionString)), { migrationsFolder: 'server/drizzle' });
} else {
  const session = new pg.Client({ connectionString });
  await session.connect();
  try {
    await withMigrationLock(session, () => migrateNodePg(drizzleNodePg(session), { migrationsFolder: 'server/drizzle' }));
  } finally {
    await session.end();
  }
}
console.log('Migrations applied');
