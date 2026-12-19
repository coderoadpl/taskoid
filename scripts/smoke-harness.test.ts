import { afterEach, describe, expect, it, vi } from 'vitest';

import { fetchMagicLink, fetchPasswordResetLink } from './mailpit.js';
import { probeWorkspaceSettings } from './smoke-cli.js';
import {
  acquireSmokeDatabase,
  connectPgAdmin,
  databaseUrlFor,
  isProcessAlive,
  smokeDatabaseName,
  smokeHostTag,
  staleSmokeDatabases,
  withSmokeDatabase,
  type AdminSql,
  type SmokeDatabaseDeps,
} from './smoke-database.js';

const workspace = {
  id: 'wsp_00000000000000000000000001', name: 'Smoke', slug: 'smoke', timezone: 'UTC',
  weekStart: 1, locale: 'en' as const, createdAt: '2026-11-24T00:00:00.000Z',
};
const me = {
  user: { id: 'user' }, email: 'smoke@example.test', name: 'Smoke', emailVerified: true,
  actor: { id: 'act_00000000000000000000000001', kind: 'human' as const, displayName: 'Smoke' },
  workspace, inboxProjectId: 'prj_00000000000000000000000001', scopes: [],
};

const fixture = (initial: 'en' | 'pl', failAudit = false, duplicate = false) => {
  let locale: string = initial;
  let event = {};
  const writes: { locale: string; key: string | undefined }[] = [];
  const command = async (args: string[]) => {
    if (args.includes('update')) {
      const next = args.at(-1);
      if (!next) throw new Error('Missing locale');
      const key = args[1];
      writes.push({ locale: next, key });
      event = {
        id: 'aud_00000000000000000000000001', tenantId: 'tenant', seq: '1', at: workspace.createdAt,
        actorUserId: 'user', actorId: me.actor.id, tokenId: null, sessionId: 'session', host: null, source: 'cli',
        requestId: 'request', idempotencyKey: key, planId: null, entityType: 'workspace', entityId: workspace.id,
        action: 'workspace.update', changes: [{ field: 'locale', before: locale, after: next }],
      };
      locale = next;
    }
    if (args.includes('audit')) {
      if (failAudit) throw new Error('Audit unavailable');
      return { items: [event, { ...event, id: 'aud_00000000000000000000000002', idempotencyKey: duplicate ? writes[0]?.key : 'independent-key' }], nextCursor: null };
    }
    return { ...workspace, locale };
  };
  return { command, writes, locale: () => locale };
};

describe('workspace smoke probe', () => {
  it.each(['pl', 'en'] as const)('changes and restores %s on every run, ignoring unrelated audit events', async (locale) => {
    const state = fixture(locale);
    await probeWorkspaceSettings(me, state.command, 'first');
    await probeWorkspaceSettings(me, state.command, 'second');
    expect(state.locale()).toBe(locale);
    expect(state.writes.map((write) => write.locale)).toEqual([locale === 'pl' ? 'en' : 'pl', locale, locale === 'pl' ? 'en' : 'pl', locale]);
    expect(state.writes[0]?.key).toBe('first');
    expect(state.writes[2]?.key).toBe('second');
    expect(new Set(state.writes.map((write) => write.key)).size).toBe(4);
  });
  it('restores the original locale even when audit verification fails', async () => {
    const state = fixture('pl', true);
    await expect(probeWorkspaceSettings(me, state.command, 'failed')).rejects.toThrow('Audit unavailable');
    expect(state.locale()).toBe('pl');
  });
  it('rejects duplicate events for its own write and still restores locale', async () => {
    const state = fixture('en', false, true);
    await expect(probeWorkspaceSettings(me, state.command, 'duplicate')).rejects.toThrow('exactly one');
    expect(state.locale()).toBe('en');
  });
});


const ADMIN_URL = 'postgresql://taskoid:taskoid@localhost:46354/taskoid';
const HOST = 'abc123';

const fakePostgres = (existing: string[] = [], failOn?: RegExp) => {
  const databases = new Set(existing);
  const statements: string[] = [];
  let open = 0;
  const connect = (): Promise<AdminSql> => {
    open += 1;
    return Promise.resolve({
      query: (sql: string) => {
        statements.push(sql);
        if (failOn?.test(sql)) return Promise.reject(new Error(`refused: ${sql}`));
        const create = /^CREATE DATABASE "(.+)"$/.exec(sql);
        if (create?.[1] !== undefined) databases.add(create[1]);
        const drop = /^DROP DATABASE IF EXISTS "(.+)" WITH \(FORCE\)$/.exec(sql);
        if (drop?.[1] !== undefined) databases.delete(drop[1]);
        if (sql.startsWith('SELECT datname')) {
          return Promise.resolve({ rows: [...databases].filter((name) => name.startsWith('taskoid_smoke_')).map((datname) => ({ datname })) });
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
  const deps: SmokeDatabaseDeps = { connect, hostTag: HOST, ownPid: 4242, isAlive: (pid) => pid === 1111, log: (line) => logs.push(line) };
  return { databases, statements, deps, logs, openConnections: () => open };
};

describe('smoke database name', () => {
  it('is unique per run and carries the host tag and pid', () => {
    const names = new Set(Array.from({ length: 50 }, () => smokeDatabaseName({}, HOST, 4242)));
    expect(names.size).toBe(50);
    for (const name of names) {
      expect(name).toMatch(/^taskoid_smoke_abc123_4242_[0-9a-f]{8}$/);
      expect(name.length).toBeLessThanOrEqual(63);
    }
    expect(smokeDatabaseName({}, HOST, 7, 'deadbeef')).toBe('taskoid_smoke_abc123_7_deadbeef');
  });

  it('takes a SMOKE_DATABASE override only inside the taskoid_smoke namespace', () => {
    expect(smokeDatabaseName({ SMOKE_DATABASE: 'taskoid_smoke' })).toBe('taskoid_smoke');
    expect(smokeDatabaseName({ SMOKE_DATABASE: 'taskoid_smoke_mine' })).toBe('taskoid_smoke_mine');
    expect(smokeDatabaseName({ SMOKE_DATABASE: '' }, HOST, 1, '00000000')).toBe('taskoid_smoke_abc123_1_00000000');
    for (const bad of ['taskoid', 'taskoid_e2e', 'taskoid_smoke"; DROP DATABASE taskoid; --', 'taskoid_smokeX', `taskoid_smoke_${'a'.repeat(60)}`]) {
      expect(() => smokeDatabaseName({ SMOKE_DATABASE: bad })).toThrow(/SMOKE_DATABASE must be/);
    }
  });

  it('derives a stable six-character tag per host', () => {
    expect(smokeHostTag('elitedesk-800-g5')).toBe(smokeHostTag('elitedesk-800-g5'));
    expect(smokeHostTag('elitedesk-800-g5')).not.toBe(smokeHostTag('mac-pro-m1'));
    expect(smokeHostTag()).toMatch(/^[0-9a-f]{6}$/);
  });

  it('points the base URL at the run database and keeps credentials and query', () => {
    expect(databaseUrlFor('postgresql://u:p@localhost:46354/taskoid?sslmode=disable', 'taskoid_smoke_x')).toBe(
      'postgresql://u:p@localhost:46354/taskoid_smoke_x?sslmode=disable',
    );
  });
});

describe('stale smoke databases', () => {
  const deps = { hostTag: HOST, ownPid: 4242, isAlive: (pid: number) => pid === 1111 };

  it('picks only this host’s runs whose process is gone', () => {
    expect(
      staleSmokeDatabases(
        [
          'taskoid_smoke',
          'taskoid_smoke_mine',
          `taskoid_smoke_${HOST}_1111_aaaaaaaa`,
          `taskoid_smoke_${HOST}_4242_bbbbbbbb`,
          `taskoid_smoke_${HOST}_9999_cccccccc`,
          'taskoid_smoke_ffffff_9999_dddddddd',
          'taskoid_e2e',
        ],
        deps,
      ),
    ).toEqual([`taskoid_smoke_${HOST}_9999_cccccccc`]);
  });
});

describe('smoke database lease', () => {
  it('creates the database, drops it on success and closes every admin connection', async () => {
    const pgFake = fakePostgres();
    const name = smokeDatabaseName({}, HOST, 4242, '0badf00d');
    const result = await withSmokeDatabase(ADMIN_URL, name, pgFake.deps, (lease) => {
      expect(pgFake.databases.has(name)).toBe(true);
      expect(lease.url).toBe(`postgresql://taskoid:taskoid@localhost:46354/${name}`);
      return Promise.resolve('ok');
    });
    expect(result).toBe('ok');
    expect(pgFake.databases.has(name)).toBe(false);
    expect(pgFake.openConnections()).toBe(0);
    expect(pgFake.statements.at(-1)).toBe(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`);
  });

  it('drops the database when the run fails and rethrows the run’s error', async () => {
    const pgFake = fakePostgres();
    const name = smokeDatabaseName({}, HOST, 4242, '0badf00d');
    await expect(
      withSmokeDatabase(ADMIN_URL, name, pgFake.deps, () => Promise.reject(new Error('cli probe failed'))),
    ).rejects.toThrow('cli probe failed');
    expect(pgFake.databases.has(name)).toBe(false);
    expect(pgFake.openConnections()).toBe(0);
  });

  const lostAfterSetup = (deps: SmokeDatabaseDeps): SmokeDatabaseDeps => {
    let connections = 0;
    return {
      ...deps,
      connect: (url) => {
        connections += 1;
        return connections === 1 ? deps.connect(url) : Promise.reject(new Error('postgres went away'));
      },
    };
  };

  it('fails a green run whose database could not be dropped, so a leak never passes', async () => {
    const pgFake = fakePostgres();
    const name = smokeDatabaseName({}, HOST, 4242, '0badf00d');
    await expect(withSmokeDatabase(ADMIN_URL, name, lostAfterSetup(pgFake.deps), () => Promise.resolve('ok'))).rejects.toThrow(
      'postgres went away',
    );
    expect(pgFake.openConnections()).toBe(0);
  });

  it('reports a failed drop after a failed run without hiding the run’s error', async () => {
    const pgFake = fakePostgres();
    const name = smokeDatabaseName({}, HOST, 4242, '0badf00d');
    await expect(
      withSmokeDatabase(ADMIN_URL, name, lostAfterSetup(pgFake.deps), () => Promise.reject(new Error('run failed'))),
    ).rejects.toThrow('run failed');
    expect(pgFake.logs).toEqual([`smoke: could not drop ${name}: Error: postgres went away`]);
  });

  it('releases once however many times teardown is asked for', async () => {
    const pgFake = fakePostgres();
    const name = smokeDatabaseName({}, HOST, 4242, '0badf00d');
    const lease = await acquireSmokeDatabase(ADMIN_URL, name, pgFake.deps);
    await Promise.all([lease.release(), lease.release()]);
    await lease.release();
    expect(pgFake.statements.filter((sql) => sql.startsWith(`DROP DATABASE IF EXISTS "${name}"`))).toHaveLength(2);
  });

  it('sweeps databases left by dead runs on this host before creating its own', async () => {
    const dead = `taskoid_smoke_${HOST}_9999_cccccccc`;
    const live = `taskoid_smoke_${HOST}_1111_aaaaaaaa`;
    const otherHost = 'taskoid_smoke_ffffff_9999_dddddddd';
    const pgFake = fakePostgres([dead, live, otherHost, 'taskoid_smoke']);
    const name = smokeDatabaseName({}, HOST, 4242, '0badf00d');
    await withSmokeDatabase(ADMIN_URL, name, pgFake.deps, () => Promise.resolve());
    expect([...pgFake.databases].sort()).toEqual([live, otherHost, 'taskoid_smoke'].sort());
    expect(pgFake.logs).toEqual([`smoke: dropping ${dead}, left behind by a run that no longer exists`]);
  });

  it('explains an unreachable Postgres and leaves nothing open', async () => {
    const pgFake = fakePostgres([], /^CREATE DATABASE/);
    const name = smokeDatabaseName({}, HOST, 4242, '0badf00d');
    await expect(acquireSmokeDatabase(ADMIN_URL, name, pgFake.deps)).rejects.toThrow(
      new RegExp(`Could not prepare the smoke database "${name}"\\. Is the dev Postgres up \\(pnpm run db:up\\)\\?`),
    );
    expect(pgFake.openConnections()).toBe(0);
  });
});

describe('process liveness', () => {
  it('sees this process and not a pid that cannot exist', () => {
    expect(isProcessAlive(process.pid)).toBe(true);
    expect(isProcessAlive(2 ** 22 + 1)).toBe(false);
  });
});

describe('pg admin connector', () => {
  it('rejects when Postgres does not answer', async () => {
    await expect(connectPgAdmin('postgresql://u:p@127.0.0.1:1/taskoid')).rejects.toThrow();
  });
});

const MAILPIT = 'http://localhost:46380';

const inbox = (messages: Array<{ id: string; to: string; text: string }>): void => {
  vi.stubGlobal('fetch', (input: string) => {
    if (input === `${MAILPIT}/api/v1/messages?limit=200`) {
      return Promise.resolve(Response.json({ messages: messages.map(({ id, to }) => ({ ID: id, To: [{ Address: to }] })) }));
    }
    const message = messages.find(({ id }) => input === `${MAILPIT}/api/v1/message/${id}`);
    return Promise.resolve(message ? Response.json({ Text: message.text, HTML: '' }) : new Response(null, { status: 404 }));
  });
};

describe('Mailpit link lookup shared by concurrent runs', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  const ours = 'http://localhost:41001';
  const theirs = 'http://localhost:42002';
  const reset = (origin: string): string => `${origin}/mail/auth/reset-password/tok?callbackURL=${origin}/reset-password`;

  it('takes only the link to this run’s server when another run mailed the same address', async () => {
    inbox([
      { id: 'newest', to: 'demo@taskoid.test', text: `Reset: ${reset(theirs)}` },
      { id: 'older', to: 'DEMO@taskoid.test', text: `Reset: ${reset(ours)}` },
    ]);
    expect(await fetchPasswordResetLink(MAILPIT, 'demo@taskoid.test', { origin: ours })).toBe(reset(ours));
    expect(await fetchPasswordResetLink(MAILPIT, 'demo@taskoid.test')).toBe(reset(theirs));
  });

  it('keeps waiting, then gives up, while only the other run’s link is there', async () => {
    inbox([{ id: 'm', to: 'x@example.com', text: `${theirs}/mail/magic-link/verify?token=t` }]);
    await expect(fetchMagicLink(MAILPIT, 'x@example.com', { origin: ours, timeoutMs: 50 })).rejects.toThrow(
      'No magic link captured for x@example.com in Mailpit within 0.05s',
    );
  });
});
