import { describe, expect, it } from 'vitest';

import {
  classifyMailpitPid,
  composeArgs,
  mailpitArgs,
  missingMailpitRemedy,
  missingPostgresRemedy,
  nativeDatabaseMismatch,
  nativeStackPlan,
  parseStackCommand,
  pgCtlStartArgs,
  pgCtlStatusArgs,
  pgCtlStopArgs,
  redactUrl,
  selectStackMode,
} from './dev-stack-plan.js';

const home = '/home/dev';

describe('dev stack command', () => {
  it('reads direct and pnpm-delimited commands', () => {
    expect(parseStackCommand(['up'])).toBe('up');
    expect(parseStackCommand(['--', 'down'])).toBe('down');
  });

  it('rejects anything else', () => {
    expect(parseStackCommand([])).toBeUndefined();
    expect(parseStackCommand(['restart'])).toBeUndefined();
  });
});

describe('dev stack mode', () => {
  it('uses Docker when a daemon answers and native otherwise', () => {
    expect(selectStackMode({}, () => true)).toBe('docker');
    expect(selectStackMode({}, () => false)).toBe('native');
    expect(selectStackMode({ TASKOID_DEV_STACK: '' }, () => true)).toBe('docker');
  });

  it('honours an explicit TASKOID_DEV_STACK without probing Docker', () => {
    const probe = (): boolean => {
      throw new Error('must not probe');
    };
    expect(selectStackMode({ TASKOID_DEV_STACK: 'native' }, probe)).toBe('native');
    expect(selectStackMode({ TASKOID_DEV_STACK: 'docker' }, probe)).toBe('docker');
  });

  it('rejects an unknown TASKOID_DEV_STACK', () => {
    expect(() => selectStackMode({ TASKOID_DEV_STACK: 'podman' }, () => true)).toThrow(
      /must be "docker" or "native"/,
    );
  });
});

describe('native stack plan', () => {
  it('defaults to the per-user instance on the Taskoid ports', () => {
    const plan = nativeStackPlan({}, home);
    expect(plan.postgres).toEqual({
      baseDir: '/home/dev/.local/share/taskoid-pg',
      pgCtl: '/home/dev/.local/share/taskoid-pg/pkg/package/native/bin/pg_ctl',
      dataDir: '/home/dev/.local/share/taskoid-pg/data',
      logFile: '/home/dev/.local/share/taskoid-pg/postgres.log',
      port: 46354,
    });
    expect(plan.database).toEqual({
      maintenanceUrl: 'postgresql://taskoid:taskoid@localhost:46354/postgres',
      name: 'taskoid',
      host: 'localhost',
      port: 46354,
    });
    expect(plan.mailpit).toEqual({
      bin: '/home/dev/.local/share/taskoid-mailpit/bin/mailpit',
      smtpPort: 46325,
      apiPort: 46380,
      apiUrl: 'http://localhost:46380',
      pidFile: '/home/dev/.local/state/taskoid/mailpit.pid',
      logFile: '/home/dev/.local/state/taskoid/mailpit.log',
    });
  });

  it('follows the overrides', () => {
    const plan = nativeStackPlan(
      {
        TASKOID_PG_DIR: '/srv/pg',
        TASKOID_MAILPIT_BIN: '/opt/mailpit',
        TASKOID_STATE_DIR: '/run/taskoid',
        DB_PORT: '45000',
        MAILPIT_SMTP_PORT: '45001',
        MAILPIT_API_PORT: '45002',
        DATABASE_URL: 'postgresql://u:p@127.0.0.1:45000/my%20db?sslmode=disable',
      },
      home,
    );
    expect(plan.postgres.pgCtl).toBe('/srv/pg/pkg/package/native/bin/pg_ctl');
    expect(plan.postgres.port).toBe(45000);
    expect(plan.database).toEqual({
      maintenanceUrl: 'postgresql://u:p@127.0.0.1:45000/postgres?sslmode=disable',
      name: 'my db',
      host: '127.0.0.1',
      port: 45000,
    });
    expect(plan.mailpit.bin).toBe('/opt/mailpit');
    expect(plan.mailpit.pidFile).toBe('/run/taskoid/mailpit.pid');
    expect(plan.mailpit.apiUrl).toBe('http://localhost:45002');
  });

  it('keeps state under XDG_STATE_HOME when it is set', () => {
    expect(nativeStackPlan({ XDG_STATE_HOME: '/xdg' }, home).mailpit.logFile).toBe(
      '/xdg/taskoid/mailpit.log',
    );
  });

  it('rejects a port that is not a TCP port', () => {
    expect(() => nativeStackPlan({ DB_PORT: '70000' }, home)).toThrow(/DB_PORT must be a TCP port/);
    expect(() => nativeStackPlan({ MAILPIT_API_PORT: 'x' }, home)).toThrow(/MAILPIT_API_PORT/);
  });

  it('rejects a DATABASE_URL without a database, never echoing its password', () => {
    expect(() => nativeStackPlan({ DATABASE_URL: 'postgresql://u:hunter2@localhost:1/' }, home)).toThrow(
      'DATABASE_URL names no database: postgresql://u:***@localhost:1/',
    );
  });

  it('rejects an unparseable DATABASE_URL without echoing it', () => {
    let message = '';
    try {
      nativeStackPlan({ DATABASE_URL: 'postgres//u:hunter2@nowhere' }, home);
    } catch (cause) {
      message = cause instanceof Error ? cause.message : String(cause);
    }
    expect(message).toBe('DATABASE_URL is not a valid URL');
  });
});

describe('redactUrl', () => {
  it('masks the password and keeps everything else', () => {
    expect(redactUrl('postgresql://u:hunter2@db:5432/app?ssl=1')).toBe('postgresql://u:***@db:5432/app?ssl=1');
    expect(redactUrl('postgresql://db/app')).toBe('postgresql://db/app');
    expect(redactUrl('not a url hunter2')).toBe('<unparseable URL>');
  });

  it('masks credentials passed as query parameters', () => {
    const redacted = redactUrl('postgresql://localhost:46354/?user=dev&password=hunter2&sslpassword=hunter3');
    expect(redacted).not.toContain('hunter2');
    expect(redacted).not.toContain('hunter3');
    expect(redacted).toContain('user=dev');
  });

  it('never echoes a query-parameter password when DATABASE_URL names no database', () => {
    let message = '';
    try {
      nativeStackPlan({ DATABASE_URL: 'postgresql://localhost:46354/?user=dev&password=hunter2' }, home);
    } catch (error) {
      message = error instanceof Error ? error.message : String(error);
    }
    expect(message).toContain('DATABASE_URL names no database');
    expect(message).not.toContain('hunter2');
  });
});

describe('native database target', () => {
  it('accepts a loopback DATABASE_URL on the native Postgres port', () => {
    for (const host of ['localhost', '127.0.0.1', '[::1]']) {
      const plan = nativeStackPlan({ DATABASE_URL: `postgresql://u:p@${host}:46354/taskoid` }, home);
      expect(nativeDatabaseMismatch(plan.database, plan.postgres)).toBeUndefined();
    }
  });

  it.each([
    ['another host', 'postgresql://u:hunter2@db.example.test:46354/taskoid', 'db.example.test:46354'],
    ['another port', 'postgresql://u:hunter2@localhost:5433/taskoid', 'localhost:5433'],
    ['the default port', 'postgresql://u:hunter2@localhost/taskoid', 'localhost:5432'],
    [
      'another target through query parameters',
      'postgresql://u:hunter2@localhost:46354/taskoid?host=elsewhere.test&port=5432',
      'elsewhere.test:5432',
    ],
    ['another port through a query parameter', 'postgresql://u:hunter2@localhost:46354/taskoid?port=5433', 'localhost:5433'],
  ])('fails with a remedy when DATABASE_URL names %s', (_label, databaseUrl, target) => {
    const plan = nativeStackPlan({ DATABASE_URL: databaseUrl }, home);
    const message = nativeDatabaseMismatch(plan.database, plan.postgres);
    expect(message).toContain(`DATABASE_URL points at ${target}`);
    expect(message).toContain('localhost:46354');
    expect(message).toContain('DB_PORT');
    expect(message).toContain('TASKOID_DEV_STACK=docker');
    expect(message).not.toContain('hunter2');
  });
});

describe('Mailpit pid file', () => {
  const bin = '/home/dev/.local/share/taskoid-mailpit/bin/mailpit';
  const cmdline = `${bin}\u0000--smtp\u0000127.0.0.1:46325\u0000`;

  it('is absent when there is no readable pid', () => {
    expect(classifyMailpitPid(undefined, false, undefined, bin)).toEqual({ kind: 'absent' });
  });

  it('trusts a live pid only when its executable is the configured Mailpit binary', () => {
    expect(classifyMailpitPid(42, true, cmdline, bin)).toEqual({ kind: 'ours', pid: 42 });
  });

  it.each([
    ['a dead pid', false, cmdline],
    ['a pid reused by another program', true, '/usr/bin/vim\u0000notes.txt\u0000'],
    ['a program that only mentions Mailpit', true, `/bin/sh\u0000-c\u0000${bin}\u0000`],
    ['a pid whose cmdline cannot be read', true, undefined],
  ])('treats %s as stale', (_label, alive, line) => {
    expect(classifyMailpitPid(42, alive, line, bin)).toEqual({ kind: 'stale', pid: 42 });
  });
});

describe('stack commands', () => {
  const plan = nativeStackPlan({}, home);

  it('drives the dev compose file', () => {
    expect(composeArgs('up')).toEqual(['compose', '-f', 'docker-compose.dev.yml', 'up', '-d']);
    expect(composeArgs('down')).toEqual(['compose', '-f', 'docker-compose.dev.yml', 'down']);
  });

  it('starts, probes and stops Postgres on the planned data dir and port', () => {
    const dataDir = '/home/dev/.local/share/taskoid-pg/data';
    expect(pgCtlStatusArgs(plan.postgres)).toEqual(['-D', dataDir, 'status']);
    expect(pgCtlStartArgs(plan.postgres)).toEqual([
      '-D',
      dataDir,
      '-l',
      '/home/dev/.local/share/taskoid-pg/postgres.log',
      '-o',
      '-p 46354',
      '-w',
      'start',
    ]);
    expect(pgCtlStopArgs(plan.postgres)).toEqual(['-D', dataDir, '-m', 'fast', '-w', 'stop']);
  });

  it('binds Mailpit to loopback and accepts the app SMTP credentials', () => {
    expect(mailpitArgs(plan.mailpit)).toEqual([
      '--smtp',
      '127.0.0.1:46325',
      '--listen',
      '127.0.0.1:46380',
      '--smtp-auth-accept-any',
      '--smtp-auth-allow-insecure',
    ]);
  });

  it('names the missing piece and the way out in each remedy', () => {
    const postgres = missingPostgresRemedy(plan.postgres);
    expect(postgres).toContain('/home/dev/.local/share/taskoid-pg/data/PG_VERSION');
    expect(postgres).toContain('@embedded-postgres/linux-x64@16.15.0-beta.19');
    expect(postgres).toContain('never runs initdb');
    expect(missingMailpitRemedy(plan.mailpit)).toContain('TASKOID_MAILPIT_BIN');
  });
});
