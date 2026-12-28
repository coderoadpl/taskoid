import { existsSync, mkdirSync, realpathSync, rmSync, statSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { assertDrillDatabaseUrl, createDrillScratch, createNfr9Budget, drillRestoreEnv, libpqEnv } from './dr-drill-guards.js';

const dev = (name: string, query = ''): string => `postgresql://taskoid:taskoid@localhost:46354/${name}${query}`;

describe('drill database guard', () => {
  it('accepts the drill databases on the native dev stack', () => {
    for (const host of ['localhost', '127.0.0.1', '[::1]']) {
      expect(() => assertDrillDatabaseUrl(`postgresql://taskoid:taskoid@${host}:46354/taskoid_dr_source`, undefined)).not.toThrow();
    }
  });

  it('refuses the protected and any non-drill database', () => {
    for (const name of ['taskoid', 'taskoid_smoke', 'taskoid_e2e', 'taskoid_demo', 'postgres']) {
      expect(() => assertDrillDatabaseUrl(dev(name), undefined)).toThrow(`never touch ${name}`);
    }
    expect(() => assertDrillDatabaseUrl(dev('together_dr_source'), undefined)).toThrow(/only drops and recreates taskoid_dr_\*/);
    expect(() => assertDrillDatabaseUrl(dev('taskoid_smoke_abc123_4242_0badf00d'), undefined)).toThrow(/only drops and recreates taskoid_dr_\*/);
  });

  it('refuses another server unless that exact host is opted in', () => {
    const other = 'postgresql://u:p@db.internal:5432/taskoid_dr_source';
    expect(() => assertDrillDatabaseUrl(other, undefined)).toThrow(/DR_DRILL_ALLOW_HOST=db\.internal:5432/);
    expect(() => assertDrillDatabaseUrl('postgresql://u:p@localhost:5432/taskoid_dr_source', undefined)).toThrow(/native dev stack/);
    expect(() => assertDrillDatabaseUrl(other, 'db.internal:6543')).toThrow(/native dev stack/);
    expect(() => assertDrillDatabaseUrl(other, 'db.internal:5432')).not.toThrow();
  });

  it('refuses host and port overrides in the query string', () => {
    for (const query of ['?host=/var/run/postgresql', '?port=5432', '?hostaddr=10.0.0.1', '?sslmode=disable&dbname=taskoid']) {
      expect(() => assertDrillDatabaseUrl(dev('taskoid_dr_restore', query), undefined)).toThrow(/node-postgres and libpq would not agree/);
      expect(() => libpqEnv(dev('taskoid_dr_restore', query))).toThrow(/node-postgres and libpq would not agree/);
    }
  });
});

const staleShell = { PGHOSTADDR: '10.9.9.9', PGSERVICE: 'prod', PGSERVICEFILE: '/etc/pg_service.conf', PGSYSCONFDIR: '/etc/postgresql-common', PGPASSFILE: '/home/u/.pgpass', RESTORE_MAINTENANCE_DB: 'postgresql://u:p@10.9.9.9:5432/postgres' };

describe('libpq environment', () => {
  it('maps the URL onto the libpq variables', () => {
    expect(libpqEnv('postgresql://dr%40user:p%3Ass@[::1]:46354/taskoid_dr_source')).toMatchObject({
      PGHOST: '::1',
      PGPORT: '46354',
      PGUSER: 'dr@user',
      PGPASSWORD: 'p:ss',
      PGDATABASE: 'taskoid_dr_source',
    });
  });

  it('unsets every inherited libpq variable that could pick another server than the validated URL', () => {
    const effective: NodeJS.ProcessEnv = { ...staleShell, ...libpqEnv(dev('taskoid_dr_source')) };
    for (const name of ['PGHOSTADDR', 'PGSERVICE', 'PGSERVICEFILE', 'PGSYSCONFDIR', 'PGPASSFILE']) {
      expect(Object.hasOwn(effective, name), name).toBe(true);
      expect(effective[name], name).toBeUndefined();
    }
    expect(effective).toMatchObject({ PGHOST: 'localhost', PGPORT: '46354', PGDATABASE: 'taskoid_dr_source' });
  });

  it('pins the restore target and maintenance database instead of inheriting them', () => {
    const effective = { ...staleShell, ...drillRestoreEnv(dev('taskoid_dr_restore'), '/tmp/key', '/tmp/scratch') };
    expect(effective).toMatchObject({
      PGHOST: 'localhost',
      PGPORT: '46354',
      PGHOSTADDR: undefined,
      PGSERVICE: undefined,
      PGDATABASE: undefined,
      RESTORE_MAINTENANCE_DB: 'postgres',
      RESTORE_MODE: 'direct',
      RESTORE_DATABASE: 'taskoid_dr_restore',
      RESTORE_CONFIRM: 'taskoid_dr_restore',
      PASSPHRASE_FILE: '/tmp/key',
      TMPDIR: '/tmp/scratch',
    });
  });
});

describe('NFR-9 budget', () => {
  it('hands each step the time left and fails once it is spent', () => {
    let clock = 1_000;
    const budget = createNfr9Budget(1_000, 60_000, () => clock);
    expect(budget.remainingMs()).toBe(60_000);
    clock = 45_000;
    expect(budget.remainingMs()).toBe(16_000);
    clock = 61_000;
    expect(() => budget.remainingMs()).toThrow('the drill already exceeded the NFR-9 limit of 60s');
  });

  it('reports a timed-out step as an NFR-9 failure', () => {
    const budget = createNfr9Budget(0, 1_800_000, () => 0);
    expect(() => budget.assertFinished({ code: 0, stdout: '', stderr: '' }, 'backup.sh')).not.toThrow();
    expect(() => budget.assertFinished({ code: 124, stdout: '', stderr: 'sh ops/backup/backup.sh once did not exit within 5 ms' }, 'backup.sh'))
      .toThrow('backup.sh did not finish within the NFR-9 limit of 1800s: sh ops/backup/backup.sh once did not exit within 5 ms');
  });
});

describe('drill scratch directory', () => {
  it('uses a short mode-0700 directory so nested gpg-agent sockets fit sun_path even with macOS TMPDIR and removes it on cleanup', () => {
    const longTmp = '/tmp/var-folders-7z-sv6x2h6x3qngvfx_8rpzh5q00000gn-T-long';
    mkdirSync(longTmp, { recursive: true });
    const scratch = createDrillScratch(longTmp);
    try {
      expect(statSync(scratch.root).mode & 0o777).toBe(0o700);
      for (const name of ['b', 'r']) {
        const sub = scratch.dir(name);
        expect(statSync(sub).mode & 0o777).toBe(0o700);
        const worstSocket = join(realpathSync(sub), 'taskoid-restore.XXXXXX', 'gnupg', 'S.gpg-agent.extra');
        expect(Buffer.byteLength(worstSocket)).toBeLessThanOrEqual(103);
      }
    } finally {
      scratch.cleanup();
      rmSync(longTmp, { recursive: true, force: true });
    }
    expect(existsSync(scratch.root)).toBe(false);
  });
});
