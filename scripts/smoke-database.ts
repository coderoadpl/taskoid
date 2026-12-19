import { createHash, randomBytes } from 'node:crypto';
import { hostname } from 'node:os';

import pg from 'pg';

const RUN_NAME = /^taskoid_smoke_([0-9a-f]{6})_(\d+)_[0-9a-f]{8}$/;
const OVERRIDE_NAME = /^taskoid_smoke(?:_[a-z0-9_]+)?$/;
const MAX_IDENTIFIER_LENGTH = 63;
const ADMIN_TERMINATED = '57P01';

export interface AdminSql {
  readonly query: (sql: string) => Promise<{ rows: unknown[] }>;
  readonly close: () => Promise<void>;
}

export type AdminConnector = (adminUrl: string) => Promise<AdminSql>;

export interface SmokeDatabaseLease {
  readonly name: string;
  readonly url: string;
  readonly release: () => Promise<void>;
}

export interface SmokeDatabaseDeps {
  readonly connect: AdminConnector;
  readonly hostTag: string;
  readonly ownPid: number;
  readonly isAlive: (pid: number) => boolean;
  readonly log: (line: string) => void;
}

export const smokeHostTag = (host: string = hostname()): string =>
  createHash('sha256').update(host).digest('hex').slice(0, 6);

export const smokeDatabaseName = (
  env: NodeJS.ProcessEnv,
  hostTag: string = smokeHostTag(),
  pid: number = process.pid,
  suffix: string = randomBytes(4).toString('hex'),
): string => {
  const override = env['SMOKE_DATABASE'];
  if (override === undefined || override === '') return `taskoid_smoke_${hostTag}_${String(pid)}_${suffix}`;
  if (!OVERRIDE_NAME.test(override) || override.length > MAX_IDENTIFIER_LENGTH) {
    throw new Error(`SMOKE_DATABASE must be taskoid_smoke or taskoid_smoke_<a-z0-9_>, at most ${String(MAX_IDENTIFIER_LENGTH)} characters, not "${override}"`);
  }
  return override;
};

export const databaseUrlFor = (baseUrl: string, name: string): string => {
  const url = new URL(baseUrl);
  url.pathname = `/${name}`;
  return url.toString();
};

export const staleSmokeDatabases = (
  names: readonly string[],
  deps: Pick<SmokeDatabaseDeps, 'hostTag' | 'ownPid' | 'isAlive'>,
): string[] =>
  names.filter((name) => {
    const match = RUN_NAME.exec(name);
    if (match === null || match[1] !== deps.hostTag) return false;
    const pid = Number(match[2]);
    return pid !== deps.ownPid && !deps.isAlive(pid);
  });

const quoted = (name: string): string => {
  if (!OVERRIDE_NAME.test(name) || name.length > MAX_IDENTIFIER_LENGTH) throw new Error(`refusing to touch database "${name}"`);
  return `"${name}"`;
};

const dropDatabase = (admin: AdminSql, name: string): Promise<{ rows: unknown[] }> =>
  admin.query(`DROP DATABASE IF EXISTS ${quoted(name)} WITH (FORCE)`);

const withAdmin = async <T>(connect: AdminConnector, adminUrl: string, work: (admin: AdminSql) => Promise<T>): Promise<T> => {
  const admin = await connect(adminUrl);
  try {
    return await work(admin);
  } finally {
    await admin.close();
  }
};

const datnames = (rows: readonly unknown[]): string[] =>
  rows.flatMap((row) =>
    typeof row === 'object' && row !== null && 'datname' in row && typeof row.datname === 'string' ? [row.datname] : [],
  );

export const acquireSmokeDatabase = async (
  adminUrl: string,
  name: string,
  deps: SmokeDatabaseDeps,
): Promise<SmokeDatabaseLease> => {
  try {
    await withAdmin(deps.connect, adminUrl, async (admin) => {
      const existing = await admin.query("SELECT datname FROM pg_database WHERE datname LIKE 'taskoid\\_smoke\\_%'");
      for (const stale of staleSmokeDatabases(datnames(existing.rows), deps)) {
        deps.log(`smoke: dropping ${stale}, left behind by a run that no longer exists`);
        await dropDatabase(admin, stale);
      }
      await dropDatabase(admin, name);
      await admin.query(`CREATE DATABASE ${quoted(name)}`);
    });
  } catch (cause) {
    throw new Error(`Could not prepare the smoke database "${name}". Is the dev Postgres up (pnpm run db:up)?\n${String(cause)}`);
  }
  let released: Promise<void> | null = null;
  return {
    name,
    url: databaseUrlFor(adminUrl, name),
    release: () => {
      released ??= withAdmin(deps.connect, adminUrl, async (admin) => {
        await dropDatabase(admin, name);
      });
      return released;
    },
  };
};

export const withSmokeDatabase = async <T>(
  adminUrl: string,
  name: string,
  deps: SmokeDatabaseDeps,
  body: (lease: SmokeDatabaseLease) => Promise<T>,
): Promise<T> => {
  const lease = await acquireSmokeDatabase(adminUrl, name, deps);
  let result: T;
  try {
    result = await body(lease);
  } catch (error) {
    await lease.release().catch((cause: unknown) => {
      deps.log(`smoke: could not drop ${name}: ${String(cause)}`);
    });
    throw error;
  }
  await lease.release();
  return result;
};

const isAdminTerminated = (error: unknown): boolean =>
  typeof error === 'object' && error !== null && 'code' in error && error.code === ADMIN_TERMINATED;

export const connectPgAdmin: AdminConnector = async (adminUrl) => {
  const client = new pg.Client({ connectionString: adminUrl });
  client.on('error', (error) => {
    if (!isAdminTerminated(error)) console.error(`smoke: admin connection error: ${String(error)}`);
  });
  await client.connect();
  return {
    query: async (sql) => ({ rows: (await client.query(sql)).rows }),
    close: () =>
      client.end().catch((error: unknown) => {
        if (!isAdminTerminated(error)) throw error;
      }),
  };
};

export const isProcessAlive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return !(typeof error === 'object' && error !== null && 'code' in error && error.code === 'ESRCH');
  }
};

export const defaultSmokeDatabaseDeps = (): SmokeDatabaseDeps => ({
  connect: connectPgAdmin,
  hostTag: smokeHostTag(),
  ownPid: process.pid,
  isAlive: isProcessAlive,
  log: (line) => console.log(line),
});
