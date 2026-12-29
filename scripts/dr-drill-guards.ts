import { chmodSync, existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { assert, type Run } from './smoke-cli.js';

const UNIX_SOCKET_MAX_BYTES = 102;
const WORST_NESTED_GPG_SOCKET_SUFFIX = '/rtmp/taskoid-restore.XXXXXX/gnupg/S.gpg-agent.browser';
const CLEANUP_SIGNALS: readonly NodeJS.Signals[] = ['SIGHUP', 'SIGINT', 'SIGTERM'];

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

interface TrackedChild {
  readonly pid?: number | undefined;
  readonly exitCode: number | null;
  readonly signalCode: NodeJS.Signals | null;
}

export interface DrillScratch {
  readonly root: string;
  readonly dir: (name: string) => string;
  readonly trackChild: (child: TrackedChild) => () => void;
  readonly cleanup: () => void;
}

const fitsUnixSocketBudget = (candidateDir: string): boolean => {
  const probe = existsSync(candidateDir) ? realpathSync(candidateDir) : candidateDir;
  return Buffer.byteLength(join(probe, 'tdr-XXXXXX')) + Buffer.byteLength(WORST_NESTED_GPG_SOCKET_SUFFIX) <= UNIX_SOCKET_MAX_BYTES;
};

export const createDrillScratch = (preferredTmpDir: string = tmpdir()): DrillScratch => {
  const base = fitsUnixSocketBudget(preferredTmpDir) ? preferredTmpDir : '/tmp';
  const root = mkdtempSync(join(base, 'tdr-'));
  chmodSync(root, 0o700);
  const children = new Set<TrackedChild>();
  const stopChildren = (): void => {
    for (const child of children) {
      if (child.exitCode !== null || child.signalCode !== null) continue;
      const { pid } = child;
      if (pid === undefined) continue;
      try {
        process.kill(-pid, 'SIGKILL');
      } catch {
        try {
          process.kill(pid, 'SIGKILL');
        } catch {
          // Process already exited.
        }
      }
    }
    children.clear();
  };
  const cleanupAll = (): void => {
    stopChildren();
    rmSync(root, { recursive: true, force: true });
  };
  const detachListeners = (): void => {
    process.off('exit', cleanupAll);
    for (const signal of CLEANUP_SIGNALS) process.off(signal, onSignal);
  };
  const onSignal = (signal: NodeJS.Signals): void => {
    if (process.listenerCount(signal) > 1) return;
    detachListeners();
    cleanupAll();
    process.kill(process.pid, signal);
  };
  process.on('exit', cleanupAll);
  for (const signal of CLEANUP_SIGNALS) process.on(signal, onSignal);
  return {
    root,
    dir: (name: string) => {
      const path = join(root, name);
      mkdirSync(path, { mode: 0o700 });
      chmodSync(path, 0o700);
      return path;
    },
    trackChild: (child: TrackedChild) => {
      children.add(child);
      return () => {
        children.delete(child);
      };
    },
    cleanup: () => {
      detachListeners();
      cleanupAll();
    },
  };
};
