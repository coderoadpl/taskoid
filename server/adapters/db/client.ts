import { neon } from '@neondatabase/serverless';
import { drizzle as drizzleNeonHttp } from 'drizzle-orm/neon-http';
import { drizzle as drizzleNodePg } from 'drizzle-orm/node-postgres';
import type { Db } from './db-type.js';
export type { Db } from './db-type.js';
import pg from 'pg';

import * as schema from './schema.js';
import type { HealthPort } from '#core/index.js';
import { createNodeHealthProbe } from './health-probe.js';

export type DbDriver = 'node-postgres' | 'neon-http';

export interface DbHandle {
  db: Db;
  health?: (migrationsSchema: string) => HealthPort;
  close: () => Promise<void>;
}

export type PoolErrorReporter = (error: Error) => void;

const CREDENTIALS_IN_URL = /(postgres(?:ql)?:\/\/)[^\s/]*@/gi;
const PASSWORD_ASSIGNMENT = /(password\s*=\s*)(?:'(?:\\.|[^'])*'|"(?:\\.|[^"])*"|[^\s;,'"]+)/gi;
const LIBPQ_PASSWORD = /(?:^|\s)password\s*=\s*(?:'((?:\\.|[^'])*)'|([^\s']+))/i;

const decodeOrNull = (value: string): string | null => {
  try {
    return decodeURIComponent(value);
  } catch {
    return null;
  }
};

const urlPasswordsOf = (connectionString: string): string[] => {
  if (!URL.canParse(connectionString)) return [];
  const raw = new URL(connectionString).password;
  return [raw, decodeOrNull(raw) ?? ''];
};

const libpqPasswordsOf = (connectionString: string): string[] => {
  const match = LIBPQ_PASSWORD.exec(connectionString);
  if (match === null) return [];
  const quoted = match[1];
  if (quoted === undefined) return [match[2] ?? ''];
  return [quoted, quoted.replace(/\\(.)/g, '$1')];
};

const secretsOf = (connectionString: string): string[] =>
  [...new Set([connectionString, ...urlPasswordsOf(connectionString), ...libpqPasswordsOf(connectionString)])]
    .filter((secret) => secret !== '')
    .sort((a, b) => b.length - a.length);

export const redactConnectionSecrets = (text: string, connectionString: string): string =>
  secretsOf(connectionString)
    .reduce((redacted, secret) => redacted.replaceAll(secret, '[redacted]'), text)
    .replace(CREDENTIALS_IN_URL, '$1[redacted]@')
    .replace(PASSWORD_ASSIGNMENT, '$1[redacted]');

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
      let probe: ReturnType<typeof createNodeHealthProbe> | undefined;
      return {
        db: drizzleNodePg(pool, { schema }),
        health: (migrationsSchema) => {
          probe ??= createNodeHealthProbe(connectionString, pool, migrationsSchema, report);
          return probe.health;
        },
        close: () => {
          closing ??= (async () => {
            try { await probe?.close(); } finally { await pool.end(); }
          })();
          return closing;
        },
      };
    }
  }
};

export const createDb = (driver: DbDriver, connectionString: string): Db => createDbHandle(driver, connectionString).db;
