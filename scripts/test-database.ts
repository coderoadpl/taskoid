import { createHash, randomBytes } from 'node:crypto';
import { hostname } from 'node:os';

import pg from 'pg';

import { resolveDatabaseUrl } from '../server/core/config.js';

const PREFIX = /^taskoid_[a-z0-9_]*[a-z0-9]$/;
const MAX_IDENTIFIER_LENGTH = 63;
const ADMIN_SHUTDOWN = '57P01';

export interface AdminSql {
  readonly query: (sql: string, params?: readonly string[]) => Promise<{ rows: unknown[] }>;
  readonly close: () => Promise<void>;
}

export type AdminConnector = (adminUrl: string) => Promise<AdminSql>;

export interface TestDatabaseDeps {
  readonly connect: AdminConnector;
  readonly hostTag: string;
  readonly pid: number;
  readonly suffix: () => string;
  readonly isAlive: (pid: number) => boolean;
  readonly log: (line: string) => void;
}

export interface ErrorEmitter {
  on(event: 'error', listener: (error: Error) => void): unknown;
}

export interface TestDatabase {
  readonly name: string;
  readonly url: string;
  readonly create: () => Promise<void>;
  readonly drop: () => Promise<void>;
  readonly guard: <T extends ErrorEmitter>(pool: T) => T;
}

export interface TestDatabaseOptions {
  readonly baseUrl?: string;
  readonly override?: string | undefined;
  readonly deps?: Partial<TestDatabaseDeps>;
}

const errorCode = (error: unknown): unknown =>
  typeof error === 'object' && error !== null && 'code' in error ? error.code : undefined;

export const isAdminShutdown = (error: unknown): boolean => errorCode(error) === ADMIN_SHUTDOWN;

export const testHostTag = (host: string = hostname()): string =>
  createHash('sha256').update(host).digest('hex').slice(0, 6);

const assertPrefix = (prefix: string): void => {
  if (!PREFIX.test(prefix)) throw new Error(`test database prefix must match taskoid_<a-z0-9_>, not "${prefix}"`);
};

const runNamePattern = (prefix: string): RegExp => new RegExp(`^${prefix}_([0-9a-f]{6})_(\\d+)_[0-9a-f]{8}$`);

export const testDatabaseName = (
  prefix: string,
  override: string | undefined,
  { hostTag, pid, suffix }: Pick<TestDatabaseDeps, 'hostTag' | 'pid' | 'suffix'>,
): string => {
  assertPrefix(prefix);
  const name = override === undefined || override === '' ? `${prefix}_${hostTag}_${String(pid)}_${suffix()}` : override;
  const inNamespace = name === prefix || name.startsWith(`${prefix}_`);
  if (!inNamespace || !/^[a-z0-9_]+$/.test(name) || name.length > MAX_IDENTIFIER_LENGTH) {
    throw new Error(`test database must be ${prefix} or ${prefix}_<a-z0-9_>, at most ${String(MAX_IDENTIFIER_LENGTH)} characters, not "${name}"`);
  }
  return name;
};

export const databaseUrlFor = (baseUrl: string, name: string): string => {
  const url = new URL(baseUrl);
  url.pathname = `/${name}`;
  return url.toString();
};

export const staleTestDatabases = (
  prefix: string,
  names: readonly string[],
  { hostTag, pid, isAlive }: Pick<TestDatabaseDeps, 'hostTag' | 'pid' | 'isAlive'>,
): string[] => {
  assertPrefix(prefix);
  const pattern = runNamePattern(prefix);
  return names.filter((name) => {
    const match = pattern.exec(name);
    if (match === null || match[1] !== hostTag) return false;
    const owner = Number(match[2]);
    return owner !== pid && !isAlive(owner);
  });
};

export const isProcessAlive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return errorCode(error) !== 'ESRCH';
  }
};

export const connectPgAdmin: AdminConnector = async (adminUrl) => {
  const client = new pg.Client({ connectionString: adminUrl });
  client.on('error', (error) => {
    if (!isAdminShutdown(error)) throw error;
  });
  await client.connect();
  return {
    query: async (sql, params = []) => ({ rows: (await client.query(sql, [...params])).rows }),
    close: () => client.end(),
  };
};

const defaultDeps = (): TestDatabaseDeps => ({
  connect: connectPgAdmin,
  hostTag: testHostTag(),
  pid: process.pid,
  suffix: () => randomBytes(4).toString('hex'),
  isAlive: isProcessAlive,
  log: (line) => console.log(line),
});

const datnames = (rows: readonly unknown[]): string[] =>
  rows.flatMap((row) =>
    typeof row === 'object' && row !== null && 'datname' in row && typeof row.datname === 'string' ? [row.datname] : [],
  );

export const testDatabase = (prefix: string, options: TestDatabaseOptions = {}): TestDatabase => {
  const deps = { ...defaultDeps(), ...options.deps };
  const name = testDatabaseName(prefix, options.override, deps);
  const adminUrl = options.baseUrl ?? resolveDatabaseUrl(process.env);
  const quoted = `"${name}"`;
  let closing = false;
  let dropped: Promise<void> | null = null;

  const withAdmin = async (work: (admin: AdminSql) => Promise<void>): Promise<void> => {
    const admin = await deps.connect(adminUrl);
    try {
      await work(admin);
    } finally {
      await admin.close();
    }
  };

  const create = async (): Promise<void> => {
    try {
      await withAdmin(async (admin) => {
        const existing = await admin.query('SELECT datname FROM pg_database WHERE starts_with(datname, $1)', [`${prefix}_`]);
        for (const stale of staleTestDatabases(prefix, datnames(existing.rows), deps)) {
          deps.log(`test-database: dropping ${stale}, left behind by a run that no longer exists`);
          await admin.query(`DROP DATABASE IF EXISTS "${stale}" WITH (FORCE)`);
        }
        await admin.query(`DROP DATABASE IF EXISTS ${quoted} WITH (FORCE)`);
        await admin.query(`CREATE DATABASE ${quoted}`);
      });
    } catch (cause) {
      throw new Error(`Could not create the test database "${name}". Is the dev Postgres up (pnpm run db:up)?\n${String(cause)}`);
    }
  };

  const drop = (): Promise<void> => {
    closing = true;
    dropped ??= withAdmin(async (admin) => {
      await admin.query(`DROP DATABASE IF EXISTS ${quoted} WITH (FORCE)`);
    });
    return dropped;
  };

  const guard = <T extends ErrorEmitter>(pool: T): T => {
    pool.on('error', (error) => {
      if (!(closing && isAdminShutdown(error))) throw error;
    });
    return pool;
  };

  return { name, url: databaseUrlFor(adminUrl, name), create, drop, guard };
};

export const withTestDatabase = async <T>(
  database: TestDatabase,
  body: (database: TestDatabase) => Promise<T>,
): Promise<T> => {
  await database.create();
  try {
    return await body(database);
  } finally {
    await database.drop();
  }
};
