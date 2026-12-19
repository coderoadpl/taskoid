import { EventEmitter } from 'node:events';
import { globSync, readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

import {
  databaseUrlFor,
  isAdminShutdown,
  isProcessAlive,
  staleTestDatabases,
  testDatabase,
  testDatabaseName,
  testHostTag,
  withTestDatabase,
  type AdminSql,
  type TestDatabaseDeps,
} from './test-database.js';

const ADMIN_URL = 'postgresql://taskoid:taskoid@localhost:46354/taskoid';
const HOST = 'abc123';
const PREFIX = 'taskoid_jobs_itest';

const fakePostgres = (existing: string[] = [], failOn?: RegExp) => {
  const databases = new Set(existing);
  const statements: string[] = [];
  let open = 0;
  let suffixes = 0;
  const connect = (adminUrl: string): Promise<AdminSql> => {
    expect(adminUrl).toBe(ADMIN_URL);
    open += 1;
    return Promise.resolve({
      query: (sql: string, params: readonly string[] = []) => {
        statements.push(sql);
        if (failOn?.test(sql)) return Promise.reject(new Error(`refused: ${sql}`));
        const create = /^CREATE DATABASE "(.+)"$/.exec(sql);
        if (create?.[1] !== undefined) databases.add(create[1]);
        const drop = /^DROP DATABASE IF EXISTS "(.+)" WITH \(FORCE\)$/.exec(sql);
        if (drop?.[1] !== undefined) databases.delete(drop[1]);
        if (sql.startsWith('SELECT datname')) {
          const prefix = params[0] ?? '';
          return Promise.resolve({ rows: [...databases].filter((name) => name.startsWith(prefix)).map((datname) => ({ datname })) });
        }
        return Promise.resolve({ rows: [] });
      },
      close: () => {
        open -= 1;
        return Promise.resolve();
      },
    });
  };
  const logs: string[] = [];
  const deps: TestDatabaseDeps = {
    connect,
    hostTag: HOST,
    pid: 4242,
    suffix: () => (suffixes++).toString(16).padStart(8, '0'),
    isAlive: (pid) => pid === 1111,
    log: (line) => logs.push(line),
  };
  return { databases, statements, deps, logs, openConnections: () => open };
};

const shutdown = (): Error => Object.assign(new Error('terminating connection due to administrator command'), { code: '57P01' });

describe('test database name', () => {
  const id = { hostTag: HOST, pid: 4242, suffix: () => 'deadbeef' };

  it('carries the prefix, host tag, pid and a random suffix', () => {
    expect(testDatabaseName(PREFIX, undefined, id)).toBe('taskoid_jobs_itest_abc123_4242_deadbeef');
    expect(testDatabaseName(PREFIX, '', id)).toBe('taskoid_jobs_itest_abc123_4242_deadbeef');
    const names = new Set(Array.from({ length: 50 }, () => testDatabase(PREFIX, { baseUrl: ADMIN_URL }).name));
    expect(names.size).toBe(50);
    for (const name of names) expect(name).toMatch(/^taskoid_jobs_itest_[0-9a-f]{6}_\d+_[0-9a-f]{8}$/);
  });

  it('stays within the Postgres identifier limit for the longest prefix in use', () => {
    const longest = testDatabaseName('taskoid_verification_itest', undefined, { hostTag: HOST, pid: 4194304, suffix: () => 'deadbeef' });
    expect(longest.length).toBeLessThanOrEqual(63);
  });

  it('takes an override only inside its own prefix namespace', () => {
    expect(testDatabaseName('taskoid_quickstart', 'taskoid_quickstart', id)).toBe('taskoid_quickstart');
    expect(testDatabaseName('taskoid_quickstart', 'taskoid_quickstart_mine', id)).toBe('taskoid_quickstart_mine');
    for (const bad of ['taskoid', 'taskoid_e2e', 'taskoid_quickstartx', 'taskoid_quickstart_X', 'taskoid_quickstart"; DROP DATABASE taskoid; --', `taskoid_quickstart_${'a'.repeat(60)}`]) {
      expect(() => testDatabaseName('taskoid_quickstart', bad, id)).toThrow(/test database must be taskoid_quickstart/);
    }
  });

  it('refuses a prefix outside the taskoid_ namespace', () => {
    for (const bad of ['postgres', 'taskoid', 'taskoid_', 'Taskoid_x', 'taskoid_x"', 'taskoid_x_']) {
      expect(() => testDatabaseName(bad, undefined, id)).toThrow(/prefix must match/);
    }
  });
});

describe('stale test databases', () => {
  const deps = { hostTag: HOST, pid: 4242, isAlive: (pid: number) => pid === 1111 };

  it('names only this prefix and host, and only runs whose process is gone', () => {
    const names = [
      'taskoid_jobs_itest_abc123_999_00000001',
      'taskoid_jobs_itest_abc123_1111_00000002',
      'taskoid_jobs_itest_abc123_4242_00000003',
      'taskoid_jobs_itest_fff000_999_00000004',
      'taskoid_jobs_itest',
      'taskoid_jobs_itest_mine',
      'taskoid_jobs_itest_extra_abc123_999_00000005',
      'taskoid_tasks_itest_abc123_999_00000006',
    ];
    expect(staleTestDatabases(PREFIX, names, deps)).toEqual(['taskoid_jobs_itest_abc123_999_00000001']);
  });
});

describe('test database lifecycle', () => {
  it('reaps dead runs, creates its own database and drops it exactly once', async () => {
    const pg = fakePostgres([
      'taskoid_jobs_itest_abc123_999_aaaaaaaa',
      'taskoid_jobs_itest_abc123_1111_bbbbbbbb',
      'taskoid_tasks_itest_abc123_999_cccccccc',
    ]);
    const database = testDatabase(PREFIX, { baseUrl: ADMIN_URL, deps: pg.deps });
    expect(database.name).toBe('taskoid_jobs_itest_abc123_4242_00000000');
    expect(database.url).toBe(`postgresql://taskoid:taskoid@localhost:46354/${database.name}`);

    await database.create();
    expect([...pg.databases].sort()).toEqual([
      'taskoid_jobs_itest_abc123_1111_bbbbbbbb',
      database.name,
      'taskoid_tasks_itest_abc123_999_cccccccc',
    ].sort());
    expect(pg.logs).toEqual(['test-database: dropping taskoid_jobs_itest_abc123_999_aaaaaaaa, left behind by a run that no longer exists']);
    expect(pg.openConnections()).toBe(0);

    await Promise.all([database.drop(), database.drop()]);
    await database.drop();
    expect(pg.databases.has(database.name)).toBe(false);
    expect(pg.statements.filter((sql) => sql === `DROP DATABASE IF EXISTS "${database.name}" WITH (FORCE)`)).toHaveLength(2);
    expect(pg.openConnections()).toBe(0);
  });

  it('names the database and the dev stack when creation fails, and still closes the admin connection', async () => {
    const pg = fakePostgres([], /^CREATE DATABASE/);
    const database = testDatabase(PREFIX, { baseUrl: ADMIN_URL, deps: pg.deps });
    await expect(database.create()).rejects.toThrow(`Could not create the test database "${database.name}". Is the dev Postgres up (pnpm run db:up)?`);
    expect(pg.openConnections()).toBe(0);
  });

  it('drops the database after the body, whether it resolves or throws', async () => {
    const ok = fakePostgres();
    const okDatabase = testDatabase(PREFIX, { baseUrl: ADMIN_URL, deps: ok.deps });
    await expect(withTestDatabase(okDatabase, (database) => Promise.resolve(ok.databases.has(database.name)))).resolves.toBe(true);
    expect(ok.databases.size).toBe(0);

    const failing = fakePostgres();
    const failingDatabase = testDatabase(PREFIX, { baseUrl: ADMIN_URL, deps: failing.deps });
    await expect(withTestDatabase(failingDatabase, () => Promise.reject(new Error('body failed')))).rejects.toThrow('body failed');
    expect(failing.databases.size).toBe(0);
  });

  it('defaults to the dev database URL', () => {
    expect(testDatabase(PREFIX).url).toMatch(/\/taskoid_jobs_itest_[0-9a-f]{6}_\d+_[0-9a-f]{8}$/);
  });
});

describe('pool guard', () => {
  it('surfaces every pool error before the drop, and only an admin shutdown during it', async () => {
    const pg = fakePostgres();
    const database = testDatabase(PREFIX, { baseUrl: ADMIN_URL, deps: pg.deps });
    const pool = database.guard(new EventEmitter());

    expect(() => pool.emit('error', shutdown())).toThrow('administrator command');
    await database.drop();
    expect(() => pool.emit('error', shutdown())).not.toThrow();
    expect(() => pool.emit('error', new Error('connection reset'))).toThrow('connection reset');
  });
});

describe('helpers', () => {
  it('recognises the admin-shutdown code only', () => {
    expect(isAdminShutdown(shutdown())).toBe(true);
    expect(isAdminShutdown(Object.assign(new Error('x'), { code: '57P02' }))).toBe(false);
    expect(isAdminShutdown('57P01')).toBe(false);
    expect(isAdminShutdown(null)).toBe(false);
  });

  it('tags hosts stably and points a URL at another database', () => {
    expect(testHostTag('host-a')).toMatch(/^[0-9a-f]{6}$/);
    expect(testHostTag('host-a')).toBe(testHostTag('host-a'));
    expect(testHostTag('host-a')).not.toBe(testHostTag('host-b'));
    expect(testHostTag()).toMatch(/^[0-9a-f]{6}$/);
    expect(databaseUrlFor(`${ADMIN_URL}?sslmode=disable`, 'taskoid_x')).toBe('postgresql://taskoid:taskoid@localhost:46354/taskoid_x?sslmode=disable');
  });

  it('treats only a missing process as dead', () => {
    expect(isProcessAlive(process.pid)).toBe(true);
    expect(isProcessAlive(2 ** 22 + 1)).toBe(false);
  });
});

const DATABASE_STATEMENT = /\b(?:CREATE|DROP) DATABASE (?:IF EXISTS )?(?!IF EXISTS)"?(?=[a-z_]|\$\{)(?:\w|\$\{[^}\n]*\})+/gi;
const STATIC_CONSTANT = /\bconst (\w+)\s*(?::[^=\n]+)?=\s*(?:(['"])[^'"`\n]*\2|`[^`$\n]*`)/g;
const STATIC_DATABASE_NAME = [
  /(?<!\b(?:testDatabase|startSeededServer)\(\s*)(['"`])\/?taskoid_\w*\1/g,
  /\btestDatabase\([^)]*\boverride\s*:/g,
];

const isStaticExpression = (expression: string, constants: ReadonlySet<string | undefined>) =>
  [...expression.replace(/(['"`])(?:\\.|(?!\1).)*\1/g, '').matchAll(/(?<![.\w$])[a-z_$][\w$]*/gi)]
    .every((identifier) => constants.has(identifier[0]));

const isStaticName = (name: string, constants: ReadonlySet<string | undefined>) =>
  [...name.matchAll(/\$\{([^}\n]*)\}/g)].every((part) => isStaticExpression(part[1] ?? '', constants));

const staticDatabaseNames = (source: string): string[] => {
  const constants = new Set([...source.matchAll(STATIC_CONSTANT)].map((match) => match[1]));
  const statements = [...source.matchAll(DATABASE_STATEMENT)]
    .map((match) => match[0])
    .filter((statement) => isStaticName(statement, constants));
  return [...statements, ...STATIC_DATABASE_NAME.flatMap((pattern) => [...source.matchAll(pattern)].map((match) => match[0]))];
};

describe('integration test databases', () => {
  it('accepts per-run names and flags every fixed one', () => {
    expect(staticDatabaseNames([
      "const itest = testDatabase('taskoid_jobs_itest');",
      "const other = testDatabase(\n  'taskoid_other_itest',\n);",
      "server = await startSeededServer('taskoid_cli_goldens', { AUTH_RATE_LIMIT: 'off' });",
      "const database = `taskoid_mcp_itest_${randomUUID().replaceAll('-', '')}`;",
      'await admin.query(`CREATE DATABASE ${database}`);',
      'await admin.query(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`);',
      "const link = (override: Partial<Target> = {}) => link({ ...override });",
      "await admin.query(`CREATE DATABASE \"taskoid_jobs_${randomUUID().replaceAll('-', '')}\"`);",
      'await admin.query(`DROP DATABASE IF EXISTS "taskoid_jobs_${process.pid}_${suffix}" WITH (FORCE)`);',
      "const PREFIX: string = 'jobs';\nawait admin.query(`CREATE DATABASE \"taskoid_${PREFIX}_${randomUUID().slice(0, 8)}\"`);",
    ].join('\n'))).toEqual([]);

    expect(staticDatabaseNames("await admin.query('CREATE DATABASE taskoid_epics_itest');")).toEqual(['CREATE DATABASE taskoid_epics_itest']);
    expect(staticDatabaseNames("await admin.query('DROP DATABASE IF EXISTS fixed WITH (FORCE)');")).toEqual(['DROP DATABASE IF EXISTS fixed']);
    expect(staticDatabaseNames("url.pathname = '/taskoid_workspace_itest';")).toEqual(["'/taskoid_workspace_itest'"]);
    expect(staticDatabaseNames("const LOCK_DB = 'migration_lock';\nawait admin.query(`CREATE DATABASE ${LOCK_DB}`);"))
      .toEqual(['CREATE DATABASE ${LOCK_DB}']);
    expect(staticDatabaseNames('const name = `fixed`;\nawait admin.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);'))
      .toEqual(['DROP DATABASE IF EXISTS ${name}']);
    expect(staticDatabaseNames("const name: string = 'fixed';\nawait admin.query(`CREATE DATABASE ${name}`);"))
      .toEqual(['CREATE DATABASE ${name}']);
    expect(staticDatabaseNames("const LOCK: 'lock' | 'other' = 'lock';\nawait admin.query(`CREATE DATABASE \"taskoid_jobs_${LOCK}\"`);"))
      .toEqual(['CREATE DATABASE "taskoid_jobs_${LOCK}']);
    expect(staticDatabaseNames("const LOCK: string = 'lock';\nawait admin.query(`DROP DATABASE IF EXISTS \"taskoid_${LOCK.toUpperCase()}_${'x'}\"`);"))
      .toEqual(['DROP DATABASE IF EXISTS "taskoid_${LOCK.toUpperCase()}_${\'x\'}']);
    expect(staticDatabaseNames("server = await startSeededServerOn('taskoid_fixed');")).toEqual(["'taskoid_fixed'"]);
    expect(staticDatabaseNames("const itest = testDatabase('taskoid_seed_itest', { override: process.env['NAME'] });"))
      .toEqual(["testDatabase('taskoid_seed_itest', { override:"]);
  });

  it('gives every Postgres integration test a database of its own per run', () => {
    const files = globSync('server/**/*.integration.test.ts');
    expect(files.length).toBeGreaterThan(30);
    const offenders = Object.fromEntries(files
      .map((file) => [file, staticDatabaseNames(readFileSync(file, 'utf8'))] as const)
      .filter(([, names]) => names.length > 0));
    expect(offenders).toEqual({});
  });
});
