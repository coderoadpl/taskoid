import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';

import { encodePublicId } from '@taskoid/domain';
import { drizzle } from 'drizzle-orm/node-postgres';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { z } from 'zod';

import { createFirstAccount, linkUpstreamOwner } from '#core/index.js';

import { createFirstAccountStore } from './first-account-store.js';
import * as schema from './schema.js';
import { tenants, user } from './schema.js';
import { createTailscaleOwnerReader } from './tailscale-owner-repository.js';
import { createUpstreamOwnerLinkStore } from './upstream-owner-link-store.js';
import { createUuidV7Generator } from './uuid-v7.js';

const database = `taskoid_first_account_itest_${randomUUID().replaceAll('-', '')}`;
const base = new URL(process.env.DATABASE_URL ?? 'postgresql://taskoid:taskoid@127.0.0.1:46354/taskoid');
if (!['127.0.0.1', 'localhost', '[::1]'].includes(base.hostname) || base.searchParams.has('host')) {
  throw new Error('The first-account integration requires a localhost database');
}
const admin = new pg.Client({ connectionString: base.href });
base.pathname = `/${database}`;
const pool = new pg.Pool({ connectionString: base.href });
const db = drizzle(pool, { schema });

const EMAIL = 'owner@taskoid.example';
const NAME = 'Owner Example';

let databaseCreated = false;
let closing = false;
pool.on('error', (error: unknown) => {
  if (!closing || !(typeof error === 'object' && error !== null && 'code' in error && error.code === '57P01')) throw error;
});

const runScript = (extra: NodeJS.ProcessEnv = {}) =>
  spawnSync(join(process.cwd(), 'node_modules/.bin/tsx'), ['server/adapters/db/first-account.ts'], {
    encoding: 'utf8',
    env: {
      ...process.env,
      DATABASE_URL: base.href,
      DB_DRIVER: 'node-postgres',
      FIRST_ACCOUNT_EMAIL: EMAIL,
      FIRST_ACCOUNT_NAME: NAME,
      ...extra,
    },
  });

const create = (email = EMAIL, store = createFirstAccountStore(db)) =>
  createFirstAccount(
    { email, name: NAME },
    { store, ids: createUuidV7Generator(), clock: { nowIso: () => new Date().toISOString() } },
  );

const raceAfterEmptyReads = async (emails: readonly [string, string]) => {
  const store = createFirstAccountStore(db);
  const initialReads: Awaited<ReturnType<typeof store.read>>[] = [];
  let release = () => {};
  let timer: ReturnType<typeof setTimeout> | undefined;
  const barrier = new Promise<void>((resolve, reject) => {
    release = resolve;
    timer = setTimeout(() => reject(new Error('Both first-account runs must read before either writes')), 5_000);
  });
  const synchronized = {
    ...store,
    read: async (marker: string) => {
      const state = await store.read(marker);
      if (initialReads.length < 2) {
        initialReads.push(state);
        if (initialReads.length === 2) release();
        await barrier;
      }
      return state;
    },
  };
  try {
    const results = await Promise.all(emails.map((email) => create(email, synchronized)));
    return { results, initialReads };
  } finally {
    clearTimeout(timer);
  }
};

const countsSchema = z.object({
  users: z.number(),
  credentials: z.number(),
  sessions: z.number(),
  workspaces: z.number(),
  audit: z.number(),
});

const counts = async () => {
  const result = await pool.query(`SELECT
    (SELECT count(*)::int FROM "user") AS users,
    (SELECT count(*)::int FROM account) AS credentials,
    (SELECT count(*)::int FROM session) AS sessions,
    (SELECT count(*)::int FROM tenants) AS workspaces,
    (SELECT count(*)::int FROM audit_events) AS audit`);
  return countsSchema.parse(result.rows[0]);
};

const printed = (stdout: string, key: string): string =>
  stdout.split('\n').find((line) => line.startsWith(`${key}=`))?.slice(key.length + 1) ?? '';

beforeAll(async () => {
  await admin.connect();
  await admin.query(`CREATE DATABASE ${database}`);
  databaseCreated = true;
  await migrate(db, { migrationsFolder: 'server/drizzle' });
}, 60_000);

beforeEach(async () => {
  await pool.query(`ALTER TABLE audit_events DISABLE TRIGGER USER;
    TRUNCATE "user", tenants CASCADE;
    ALTER TABLE audit_events ENABLE TRIGGER USER`);
});

afterAll(async () => {
  try {
    closing = true;
    await pool.end();
    if (databaseCreated) await admin.query(`DROP DATABASE ${database} WITH (FORCE)`);
  } finally {
    await admin.end();
  }
});

describe('db:first-account against Postgres', () => {
  it('creates an owner the tailnet listener accepts and changes nothing on the next run', async () => {
    const first = runScript();

    expect(first.status, first.stderr).toBe(0);
    expect(first.stdout).toContain('First account created');
    const [owner] = await db.select().from(user);
    const [workspace] = await db.select().from(tenants);
    if (!owner || !workspace) throw new Error('The first account was not stored');
    expect(owner).toMatchObject({ email: EMAIL, name: NAME, emailVerified: true });
    expect(printed(first.stdout, 'TASKOID_TAILSCALE_OWNER_USER_ID')).toBe(owner.id);
    expect(printed(first.stdout, 'TASKOID_TAILSCALE_WORKSPACE_ID')).toBe(encodePublicId('wsp', workspace.publicId));
    expect(printed(first.stdout, 'tenant_id')).toBe(workspace.id);
    expect(await createTailscaleOwnerReader(db).findOwner(workspace.publicId, owner.id, 'taskoid.example')).not.toBeNull();
    const afterFirst = await counts();
    expect(afterFirst).toMatchObject({ users: 1, workspaces: 1, credentials: 0, sessions: 0 });

    const second = runScript();

    expect(second.status, second.stderr).toBe(0);
    expect(second.stdout).toBe(first.stdout.replace('created', 'unchanged'));
    expect(await counts()).toEqual(afterFirst);
  }, 60_000);

  it('exits non-zero without writing when another account exists', async () => {
    await db.insert(user).values({ id: 'signed-up', email: EMAIL, name: NAME, emailVerified: true });
    const before = await counts();

    const refused = runScript();

    expect(refused.status).toBe(1);
    expect(refused.stderr).toContain('First account refused: conflict ({"reason":"account_exists"})');
    expect(refused.stdout).toBe('');
    expect(await counts()).toEqual(before);
  }, 60_000);

  it('names the invalid settings and never prints the connection password', () => {
    const password = 'fixture-database-password';
    const unreachable = new URL('postgresql://127.0.0.1:1/taskoid');
    unreachable.username = 'taskoid';
    unreachable.password = password;

    const invalid = runScript({ DATABASE_URL: unreachable.href, FIRST_ACCOUNT_EMAIL: 'not-an-email', FIRST_ACCOUNT_NAME: ' ' });
    const failed = runScript({ DATABASE_URL: unreachable.href });

    expect(invalid.status).toBe(1);
    expect(invalid.stderr).toContain('invalid or missing FIRST_ACCOUNT_EMAIL, FIRST_ACCOUNT_NAME');
    expect(failed.status).toBe(1);
    expect(failed.stderr).toContain('First account failed:');
    expect(`${invalid.stdout}${invalid.stderr}${failed.stdout}${failed.stderr}`).not.toContain(password);
  }, 60_000);
});

describe('createFirstAccount over the Postgres store', () => {
  it('creates an account db:link-owner can link to Together', async () => {
    const created = await create();
    if (!created.ok) throw new Error('The first account was not created');
    const { userId, workspaceId } = created.value.account;
    const target = { subject: 'subject-of-the-owner', userId, workspaceId, host: 'taskoid.example' };
    const store = createUpstreamOwnerLinkStore(db, { providerId: 'together', ids: createUuidV7Generator() });

    expect(await linkUpstreamOwner(target, { store })).toEqual({ ok: true, value: { link: 'created', host: 'created' } });
    expect(await linkUpstreamOwner(target, { store })).toEqual({ ok: true, value: { link: 'unchanged', host: 'unchanged' } });
    expect(await counts()).toMatchObject({ users: 1, workspaces: 1, credentials: 1 });
  });

  it('refuses a workspace that has no account', async () => {
    await db.insert(tenants).values({
      id: 'orphan', publicId: '019b0000-0000-7000-8000-000000000042', slug: 'orphan', name: 'Orphan', createdAt: new Date().toISOString(),
    });

    expect(await create()).toMatchObject({ ok: false, error: { code: 'conflict', details: { reason: 'workspace_exists' } } });
    expect(await counts()).toMatchObject({ users: 0, workspaces: 1 });
  });

  it('creates one account when two runs race', async () => {
    const { results, initialReads } = await raceAfterEmptyReads([EMAIL, EMAIL]);

    expect(initialReads).toEqual(Array.from({ length: 2 }, () => ({ users: 0, workspaces: 0, provisioned: null })));
    expect(results.map((result) => (result.ok ? result.value.change : result.error.code)).sort()).toEqual(['created', 'unchanged']);
    expect(await counts()).toMatchObject({ users: 1, workspaces: 1 });
  });

  it('lets one of two racing emails win and refuses the other', async () => {
    const { results, initialReads } = await raceAfterEmptyReads([EMAIL, 'other@taskoid.example']);

    expect(initialReads).toEqual(Array.from({ length: 2 }, () => ({ users: 0, workspaces: 0, provisioned: null })));
    expect(results.filter((result) => result.ok)).toHaveLength(1);
    expect(results.find((result) => !result.ok)).toMatchObject({ error: { code: 'conflict', details: { reason: 'account_exists' } } });
    expect(await counts()).toMatchObject({ users: 1, workspaces: 1 });
  });
});
