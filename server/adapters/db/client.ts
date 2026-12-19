import { neon } from '@neondatabase/serverless';
import { drizzle as drizzleNeonHttp } from 'drizzle-orm/neon-http';
import { drizzle as drizzleNodePg } from 'drizzle-orm/node-postgres';
import type { PgDatabase, PgQueryResultHKT } from 'drizzle-orm/pg-core';
import pg from 'pg';

import * as schema from './schema.js';

export type DbDriver = 'node-postgres' | 'neon-http';

export type Db = PgDatabase<PgQueryResultHKT, typeof schema>;

export interface DbHandle {
  db: Db;
  close: () => Promise<void>;
}

export type PoolErrorReporter = (error: Error) => void;

const CREDENTIALS_IN_URL = /(postgres(?:ql)?:\/\/)[^@\s/]*@/gi;

const passwordOf = (connectionString: string): string => {
  try {
    return decodeURIComponent(new URL(connectionString).password);
  } catch {
    return '';
  }
};

export const redactConnectionSecrets = (text: string, connectionString: string): string => {
  const password = passwordOf(connectionString);
  const withoutUrls = text.replaceAll(connectionString, '[redacted]').replace(CREDENTIALS_IN_URL, '$1[redacted]@');
  return password === '' ? withoutUrls : withoutUrls.replaceAll(password, '[redacted]');
};

export const stderrPoolErrorReporter = (connectionString: string): PoolErrorReporter => (error) => {
  const code = 'code' in error && typeof error.code === 'string' ? error.code : null;
  process.stderr.write(`${JSON.stringify({
    level: 'error',
    event: 'db.pool.idle_client_error',
    code,
    message: redactConnectionSecrets(error.message, connectionString),
  })}\n`);
};

export const createPgPool = (connectionString: string, report: PoolErrorReporter): pg.Pool => {
  const pool = new pg.Pool({ connectionString });
  pool.on('error', (error) => {
    try {
      report(error);
    } catch {
      return;
    }
  });
  return pool;
};

/**
 * The only place the concrete Postgres driver is chosen.
 * `node-postgres` — long-lived processes (Docker, local dev).
 * `neon-http`     — serverless (Vercel Functions), no connection pool to exhaust.
 */
export const createDbHandle = (
  driver: DbDriver,
  connectionString: string,
  report: PoolErrorReporter = stderrPoolErrorReporter(connectionString),
): DbHandle => {
  switch (driver) {
    case 'neon-http':
      return { db: drizzleNeonHttp(neon(connectionString), { schema }), close: async () => {} };
    case 'node-postgres': {
      const pool = createPgPool(connectionString, report);
      let closing: Promise<void> | null = null;
      return {
        db: drizzleNodePg(pool, { schema }),
        close: () => {
          closing ??= pool.end();
          return closing;
        },
      };
    }
  }
};

export const createDb = (driver: DbDriver, connectionString: string): Db => createDbHandle(driver, connectionString).db;
