import { assert, type Run } from './smoke-cli.js';

const DEV_POSTGRES_PORT = '46354';
const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);
const PROTECTED_DATABASES = new Set(['taskoid', 'taskoid_smoke', 'taskoid_e2e', 'taskoid_demo', 'postgres', 'template0', 'template1']);
const ROUTING_PARAMS = ['host', 'hostaddr', 'port', 'dbname', 'service'];
const INHERITED_LIBPQ_OVERRIDES = ['PGHOSTADDR', 'PGSERVICE', 'PGSERVICEFILE', 'PGSYSCONFDIR', 'PGPASSFILE'];

const parseDrillUrl = (databaseUrl: string): URL => {
  const url = new URL(databaseUrl);
  const routing = ROUTING_PARAMS.filter((param) => url.searchParams.has(param));
  assert(routing.length === 0, `refusing a database URL with ${routing.join(', ')} in its query: node-postgres and libpq would not agree on the server`);
  return url;
};

export const assertDrillDatabaseUrl = (databaseUrl: string, allowHost: string | undefined): void => {
  const url = parseDrillUrl(databaseUrl);
  const name = decodeURIComponent(url.pathname.slice(1));
  assert(!PROTECTED_DATABASES.has(name), `the drill must never touch ${name}`);
  assert(/^taskoid_dr_[a-z0-9_]+$/.test(name), `the drill only drops and recreates taskoid_dr_* databases, not ${name}`);
  const port = url.port || '5432';
  const devStack = LOCAL_HOSTS.has(url.hostname) && port === DEV_POSTGRES_PORT;
  assert(devStack || allowHost === `${url.hostname}:${port}`,
    `the drill runs only on the native dev stack (localhost:${DEV_POSTGRES_PORT}), not ${url.hostname}:${port}; set DR_DRILL_ALLOW_HOST=${url.hostname}:${port} to opt in`);
};

export const libpqEnv = (databaseUrl: string): NodeJS.ProcessEnv => {
  const url = parseDrillUrl(databaseUrl);
  return {
    ...Object.fromEntries(INHERITED_LIBPQ_OVERRIDES.map((name) => [name, undefined])),
    PGHOST: url.hostname.replace(/^\[(.*)\]$/, '$1'),
    PGPORT: url.port || '5432',
    PGUSER: decodeURIComponent(url.username),
    PGPASSWORD: decodeURIComponent(url.password),
    PGDATABASE: decodeURIComponent(url.pathname.slice(1)),
  };
};

export const drillRestoreEnv = (restoreUrl: string, passphraseFile: string, tmpDir: string): NodeJS.ProcessEnv => {
  const env = libpqEnv(restoreUrl);
  return {
    ...env,
    PGDATABASE: undefined,
    RESTORE_MAINTENANCE_DB: 'postgres',
    RESTORE_MODE: 'direct',
    RESTORE_DATABASE: env['PGDATABASE'],
    RESTORE_CONFIRM: env['PGDATABASE'],
    PASSPHRASE_FILE: passphraseFile,
    TMPDIR: tmpDir,
  };
};

export interface Nfr9Budget {
  readonly remainingMs: () => number;
  readonly assertFinished: (result: Run, step: string) => void;
}

export const createNfr9Budget = (startedAt: number, limitMs: number, now: () => number = Date.now): Nfr9Budget => {
  const limit = `the NFR-9 limit of ${String(limitMs / 1000)}s`;
  return {
    remainingMs: () => {
      const left = limitMs - (now() - startedAt);
      assert(left > 0, `the drill already exceeded ${limit}`);
      return left;
    },
    assertFinished: (result, step) => {
      assert(result.code !== 124, `${step} did not finish within ${limit}: ${result.stderr.trim().split('\n').at(-1) ?? ''}`);
    },
  };
};
