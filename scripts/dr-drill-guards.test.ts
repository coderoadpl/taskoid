import { spawn } from 'node:child_process';
import { once } from 'node:events';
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
  const realTmp = realpathSync('/tmp');
  const dirWithRealLength = (targetRealBytes: number): string => {
    const pad = targetRealBytes - (realTmp.length + 1);
    const dir = join('/tmp', `d${'x'.repeat(pad - 1)}`);
    mkdirSync(dir, { recursive: true });
    expect(Buffer.byteLength(realpathSync(dir))).toBe(targetRealBytes);
    return dir;
  };

  it('uses a short mode-0700 directory so nested S.gpg-agent.browser sockets fit macOS sun_path and removes it on cleanup', () => {
    const longTmp = '/tmp/var-folders-7z-sv6x2h6x3qngvfx_8rpzh5q00000gn-T-long';
    mkdirSync(longTmp, { recursive: true });
    const scratch = createDrillScratch(longTmp);
    try {
      expect(statSync(scratch.root).mode & 0o777).toBe(0o700);
      for (const name of ['btmp', 'rtmp']) {
        const sub = scratch.dir(name);
        expect(statSync(sub).mode & 0o777).toBe(0o700);
        const worstHome = join(realpathSync(sub), 'taskoid-restore.XXXXXX', 'gnupg');
        expect(Buffer.byteLength(worstHome)).toBeLessThanOrEqual(82);
        expect(Buffer.byteLength(join(worstHome, 'S.gpg-agent.browser'))).toBeLessThanOrEqual(102);
      }
    } finally {
      scratch.cleanup();
      rmSync(longTmp, { recursive: true, force: true });
    }
    expect(existsSync(scratch.root)).toBe(false);
  });

  it('pins the exact 82-byte vs 83-byte GNUPGHOME boundary for S.gpg-agent.browser', () => {
    const fitsDir = dirWithRealLength(37);
    const overflowsDir = dirWithRealLength(38);
    const kept = createDrillScratch(fitsDir);
    const fallback = createDrillScratch(overflowsDir);
    try {
      const keptHome = join(realpathSync(kept.dir('rtmp')), 'taskoid-restore.XXXXXX', 'gnupg');
      expect(kept.root.startsWith(`${fitsDir}/`)).toBe(true);
      expect(Buffer.byteLength(keptHome)).toBe(82);

      const fallbackHome = join(realpathSync(fallback.dir('rtmp')), 'taskoid-restore.XXXXXX', 'gnupg');
      expect(fallback.root.startsWith('/tmp/tdr-')).toBe(true);
      expect(fallback.root.startsWith(`${overflowsDir}/`)).toBe(false);
      expect(Buffer.byteLength(fallbackHome)).toBeLessThanOrEqual(82);
    } finally {
      kept.cleanup();
      fallback.cleanup();
      rmSync(fitsDir, { recursive: true, force: true });
      rmSync(overflowsDir, { recursive: true, force: true });
    }
  });

  const isAlive = (pid: number): boolean => {
    try {
      process.kill(pid, 0);
      return true;
    } catch {
      return false;
    }
  };

  const waitGone = async (pid: number): Promise<boolean> => {
    for (let i = 0; i < 40; i++) {
      if (!isAlive(pid)) return true;
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    return !isAlive(pid);
  };

  it.each(['SIGHUP', 'SIGINT', 'SIGTERM'] as const)('removes the scratch directory, passphrase and tracked server process on %s', async (signal) => {
    const guardsUrl = new URL('./dr-drill-guards.ts', import.meta.url).href;
    const child = spawn(
      process.execPath,
      [
        '--import',
        'tsx',
        '--input-type=module',
        '-e',
        [
          "import { spawn } from 'node:child_process';",
          "import { writeFileSync } from 'node:fs';",
          "import { join } from 'node:path';",
          `import { createDrillScratch } from ${JSON.stringify(guardsUrl)};`,
          "const s = createDrillScratch('/tmp');",
          "writeFileSync(join(s.dir('key'), 'backup-passphrase'), 'synthetic\\n', { mode: 0o600 });",
          "const srv = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { detached: true, stdio: 'ignore' });",
          's.trackChild(srv);',
          'console.log(`${s.root} ${String(srv.pid)}`);',
          'setInterval(() => {}, 1000);',
        ].join(' '),
      ],
      { stdio: ['ignore', 'pipe', 'pipe'] },
    );
    let output = '';
    let stderr = '';
    child.stderr.setEncoding('utf8').on('data', (chunk: string) => { stderr += chunk; });
    await new Promise<void>((resolve, reject) => {
      child.once('error', reject);
      child.once('close', (code, sig) => { reject(new Error(`child exited early (code=${String(code)}, signal=${String(sig)}): ${stderr}`)); });
      child.stdout.setEncoding('utf8').on('data', (chunk: string) => {
        output += chunk;
        if (output.includes('\n')) resolve();
      });
    });
    const [scratchRoot = '', pidText = ''] = output.trim().split(' ');
    const serverPid = Number(pidText);
    expect(Number.isInteger(serverPid) && serverPid > 0).toBe(true);
    expect(existsSync(join(scratchRoot, 'key', 'backup-passphrase'))).toBe(true);
    expect(isAlive(serverPid)).toBe(true);
    try {
      const closed = once(child, 'close');
      child.kill(signal);
      const [, exitSignal] = await closed;
      expect(exitSignal).toBe(signal);
      expect(existsSync(scratchRoot)).toBe(false);
      expect(await waitGone(serverPid)).toBe(true);
    } finally {
      if (isAlive(serverPid)) {
        try {
          process.kill(-serverPid, 'SIGKILL');
        } catch {
          try {
            process.kill(serverPid, 'SIGKILL');
          } catch {
            // Already exited.
          }
        }
      }
    }
  }, 15_000);

  it('defers cleanup when another signal handler is active and cleans up once it detaches', async () => {
    const guardsUrl = new URL('./dr-drill-guards.ts', import.meta.url).href;
    const child = spawn(
      process.execPath,
      [
        '--import',
        'tsx',
        '--input-type=module',
        '-e',
        [
          `import { createDrillScratch } from ${JSON.stringify(guardsUrl)};`,
          "const s = createDrillScratch('/tmp');",
          'const other = () => {',
          "  console.log('other-handled');",
          "  process.off('SIGINT', other);",
          "  console.log('detached');",
          '};',
          "process.on('SIGINT', other);",
          'console.log(`ready ${s.root}`);',
          'setInterval(() => {}, 1000);',
        ].join(' '),
      ],
      { stdio: ['ignore', 'pipe', 'pipe'] },
    );
    let stdout = '';
    let stderr = '';
    child.stderr.setEncoding('utf8').on('data', (chunk: string) => { stderr += chunk; });
    const waitForLine = (marker: string): Promise<void> =>
      new Promise<void>((resolve, reject) => {
        if (stdout.includes(marker)) { resolve(); return; }
        const onData = (chunk: string): void => {
          stdout += chunk;
          if (stdout.includes(marker)) {
            child.stdout.off('data', onData);
            child.off('close', onClose);
            resolve();
          }
        };
        const onClose = (code: number | null, sig: NodeJS.Signals | null): void => {
          child.stdout.off('data', onData);
          reject(new Error(`child exited before ${marker} (code=${String(code)}, signal=${String(sig)}): ${stderr}`));
        };
        child.stdout.setEncoding('utf8').on('data', onData);
        child.once('close', onClose);
      });
    await waitForLine('\n');
    const scratchRoot = stdout.trim().replace(/^ready /, '');
    expect(existsSync(scratchRoot)).toBe(true);

    child.kill('SIGINT');
    await waitForLine('detached\n');
    expect(stdout).toContain('other-handled\n');
    expect(existsSync(scratchRoot)).toBe(true);

    const closed = once(child, 'close');
    child.kill('SIGINT');
    const [, exitSignal] = await closed;
    expect(exitSignal).toBe('SIGINT');
    expect(existsSync(scratchRoot)).toBe(false);
  }, 15_000);
});
