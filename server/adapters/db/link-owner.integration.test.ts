import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';

import { drizzle } from 'drizzle-orm/node-postgres';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import pg from 'pg';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';

import { linkUpstreamOwner, type UpstreamOwnerLinkTarget } from '#core/index.js';

import { createTenantDomainRepository } from './repositories.js';
import * as schema from './schema.js';
import { account, tenantAdmins, tenantDomains, tenants, user } from './schema.js';
import { createUpstreamOwnerLinkStore } from './upstream-owner-link-store.js';
import { createUuidV7Generator } from './uuid-v7.js';

const database = `taskoid_link_owner_itest_${randomUUID().replaceAll('-', '')}`;
const base = new URL(process.env.DATABASE_URL ?? 'postgresql://taskoid:taskoid@127.0.0.1:46354/taskoid');
if (!['127.0.0.1', 'localhost', '[::1]'].includes(base.hostname) || base.searchParams.has('host')) {
  throw new Error('The link-owner integration requires a localhost database');
}
const admin = new pg.Client({ connectionString: base.href });
base.pathname = `/${database}`;
const pool = new pg.Pool({ connectionString: base.href });
const db = drizzle(pool, { schema });

const PROVIDER = 'together';
const OWNER_ID = 'owner-fixture';
const INTRUDER_ID = 'intruder-fixture';
const OWNER_SUBJECT = 'subject-of-the-owner';
const CLIENT_SECRET = 'fixture-client-secret-value';
const WORKSPACE = { id: 'workspace-fixture', publicId: '019b0000-0000-7000-8000-000000000042' };
const OTHER_WORKSPACE = { id: 'workspace-other', publicId: '019b0000-0000-7000-8000-000000000023' };
const HOST = 'taskoid.example';

const target: UpstreamOwnerLinkTarget = {
  subject: OWNER_SUBJECT,
  userId: OWNER_ID,
  workspaceId: WORKSPACE.publicId,
  host: HOST,
};

const block = {
  TOGETHER_OIDC_ISSUER: 'https://id.together.example',
  TOGETHER_OIDC_CLIENT_ID: 'taskoid-owner-instance',
  TOGETHER_OIDC_CLIENT_SECRET: CLIENT_SECRET,
  TOGETHER_OIDC_OWNER_SUBJECT: OWNER_SUBJECT,
  TOGETHER_OIDC_OWNER_USER_ID: OWNER_ID,
  TOGETHER_OIDC_OWNER_WORKSPACE_ID: 'wsp_01kc000000e008000000000022',
  TOGETHER_OIDC_REQUIRED_CLAIMS: '',
};

let databaseCreated = false;
let closing = false;
pool.on('error', (error: unknown) => {
  if (!closing || !(typeof error === 'object' && error !== null && 'code' in error && error.code === '57P01')) throw error;
});

const store = createUpstreamOwnerLinkStore(db, { providerId: PROVIDER, ids: createUuidV7Generator() });
const link = (override: Partial<UpstreamOwnerLinkTarget> = {}) => linkUpstreamOwner({ ...target, ...override }, { store });

const runScript = (extra: NodeJS.ProcessEnv = {}) =>
  spawnSync(join(process.cwd(), 'node_modules/.bin/tsx'), ['server/adapters/db/link-owner.ts'], {
    encoding: 'utf8',
    env: {
      ...process.env,
      DATABASE_URL: base.href,
      DB_DRIVER: 'node-postgres',
      APP_BASE_URL: 'https://Taskoid.Example',
      ...block,
      ...extra,
    },
  });

const stored = async (): Promise<string> => {
  const result = await pool.query(`SELECT
    coalesce((SELECT string_agg(row_to_json(u)::text, ' ' ORDER BY u.id) FROM "user" u), '') || ' | ' ||
    coalesce((SELECT string_agg(row_to_json(a)::text, ' ' ORDER BY a.id) FROM account a), '') || ' | ' ||
    coalesce((SELECT string_agg(row_to_json(t)::text, ' ' ORDER BY t.id) FROM tenants t), '') || ' | ' ||
    coalesce((SELECT string_agg(row_to_json(g)::text, ' ' ORDER BY g.id) FROM tenant_admins g), '') || ' | ' ||
    coalesce((SELECT string_agg(row_to_json(d)::text, ' ' ORDER BY d.id) FROM tenant_domains d), '') || ' | ' ||
    (SELECT count(*) FROM session)::text AS stored`);
  return z.object({ stored: z.string() }).parse(result.rows[0]).stored;
};

const links = () =>
  db
    .select({ subject: account.accountId, provider: account.providerId, userId: account.userId })
    .from(account)
    .orderBy(account.userId);

const hosts = () =>
  db
    .select({
      domain: tenantDomains.domain,
      tenantId: tenantDomains.tenantId,
      kind: tenantDomains.kind,
      verified: tenantDomains.verified,
    })
    .from(tenantDomains)
    .orderBy(tenantDomains.domain);

const linkTo = (userId: string, subject: string) =>
  db.insert(account).values({ id: randomUUID(), accountId: subject, providerId: PROVIDER, userId, updatedAt: new Date() });

const attachHost = (tenantId: string, verified: boolean) =>
  db.insert(tenantDomains).values({ id: randomUUID(), tenantId, domain: HOST, kind: 'custom', verified });

beforeAll(async () => {
  await admin.connect();
  await admin.query(`CREATE DATABASE ${database}`);
  databaseCreated = true;
  await migrate(db, { migrationsFolder: 'server/drizzle' });
  await db.insert(user).values([
    { id: OWNER_ID, email: 'owner@taskoid.example', name: 'Owner', emailVerified: true },
    { id: INTRUDER_ID, email: 'intruder@taskoid.example', name: 'Intruder', emailVerified: true },
  ]);
  const createdAt = new Date().toISOString();
  await db.insert(tenants).values([
    { ...WORKSPACE, slug: WORKSPACE.id, name: 'Owner Workspace', createdAt },
    { ...OTHER_WORKSPACE, slug: OTHER_WORKSPACE.id, name: 'Other Workspace', createdAt },
  ]);
  await db.insert(tenantAdmins).values([
    { id: 'grant-owner', tenantId: WORKSPACE.id, userId: OWNER_ID, role: 'owner' },
    { id: 'grant-intruder', tenantId: OTHER_WORKSPACE.id, userId: INTRUDER_ID, role: 'owner' },
  ]);
}, 60_000);

afterEach(async () => {
  await pool.query(`DELETE FROM account; DELETE FROM tenant_domains;
    UPDATE tenant_admins SET role = 'owner' WHERE id = 'grant-owner'`);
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

describe('db:link-owner against Postgres', () => {
  it('links the pinned owner, attaches the verified host and changes nothing on the next run', async () => {
    const first = runScript();

    expect(first.status).toBe(0);
    expect(first.stdout).toContain('link created, host created');
    expect(await links()).toEqual([{ subject: OWNER_SUBJECT, provider: PROVIDER, userId: OWNER_ID }]);
    expect(await hosts()).toEqual([{ domain: HOST, tenantId: WORKSPACE.id, kind: 'custom', verified: true }]);
    expect(await createTenantDomainRepository(db).findByDomain(HOST)).toMatchObject({ tenantId: WORKSPACE.id });
    const afterFirst = await stored();

    const second = runScript();

    expect(second.status).toBe(0);
    expect(second.stdout).toContain('link unchanged, host unchanged');
    expect(await stored()).toBe(afterFirst);
    expect(`${first.stdout}${first.stderr}${second.stdout}${second.stderr}${afterFirst}`).not.toContain(CLIENT_SECRET);
  }, 60_000);

  it('exits non-zero without writing when the subject is linked to another user', async () => {
    await linkTo(INTRUDER_ID, OWNER_SUBJECT);
    const before = await stored();

    const refused = runScript();

    expect(refused.status).toBe(1);
    expect(refused.stderr).toContain('Owner link refused: conflict ({"reason":"subject_linked"})');
    expect(refused.stderr).not.toContain(CLIENT_SECRET);
    expect(await stored()).toBe(before);
  }, 60_000);

  it('exits non-zero without writing when the pinned user does not exist', async () => {
    const before = await stored();

    const refused = runScript({ TOGETHER_OIDC_OWNER_USER_ID: 'ghost-user' });

    expect(refused.status).toBe(1);
    expect(refused.stderr).toContain('Owner link refused: not_found ({"reason":"user"})');
    expect(await stored()).toBe(before);
  }, 60_000);

  it.each([
    ['partial', { TOGETHER_OIDC_CLIENT_SECRET: '' }],
    ['malformed', { TOGETHER_OIDC_OWNER_WORKSPACE_ID: 'workspace-fixture' }],
    [
      'missing',
      {
        TOGETHER_OIDC_ISSUER: '',
        TOGETHER_OIDC_CLIENT_ID: '',
        TOGETHER_OIDC_CLIENT_SECRET: '',
        TOGETHER_OIDC_OWNER_SUBJECT: '',
        TOGETHER_OIDC_OWNER_USER_ID: '',
        TOGETHER_OIDC_OWNER_WORKSPACE_ID: '',
      },
    ],
  ])('refuses a %s configuration block before it reads the database', async (_name, extra) => {
    const before = await stored();

    const refused = runScript(extra);

    expect(refused.status).toBe(1);
    expect(refused.stderr).toContain('link-owner requires the complete TOGETHER_OIDC_* block');
    expect(`${refused.stdout}${refused.stderr}`).not.toContain(CLIENT_SECRET);
    expect(await stored()).toBe(before);
  }, 60_000);
});

describe('linkUpstreamOwner over the Postgres store', () => {
  it('refuses when the owner is already linked to another subject and keeps that link', async () => {
    await linkTo(OWNER_ID, 'earlier-subject');
    const before = await stored();

    expect(await link()).toMatchObject({ ok: false, error: { code: 'conflict', details: { reason: 'owner_linked' } } });
    expect(await stored()).toBe(before);
  });

  it('refuses a host attached to another workspace before it writes the link', async () => {
    await attachHost(OTHER_WORKSPACE.id, true);
    const before = await stored();

    expect(await link()).toMatchObject({ ok: false, error: { code: 'conflict', details: { reason: 'host_attached' } } });
    expect(await stored()).toBe(before);
    expect(await links()).toEqual([]);
  });

  it('refuses an unverified host row claimed by another workspace', async () => {
    await attachHost(OTHER_WORKSPACE.id, false);
    const before = await stored();

    expect(await link()).toMatchObject({ ok: false, error: { code: 'conflict', details: { reason: 'host_attached' } } });
    expect(await stored()).toBe(before);
  });

  it('verifies the unverified host row of the owner workspace', async () => {
    await attachHost(WORKSPACE.id, false);

    expect(await link()).toEqual({ ok: true, value: { link: 'created', host: 'verified' } });
    expect(await hosts()).toEqual([{ domain: HOST, tenantId: WORKSPACE.id, kind: 'custom', verified: true }]);
    expect(await link()).toEqual({ ok: true, value: { link: 'unchanged', host: 'unchanged' } });
  });

  it('refuses a pinned user who administers the workspace without owning it', async () => {
    await pool.query(`UPDATE tenant_admins SET role = 'admin' WHERE id = 'grant-owner'`);
    const before = await stored();

    expect(await link()).toMatchObject({ ok: false, error: { code: 'conflict', details: { reason: 'workspace_owner' } } });
    expect(await stored()).toBe(before);
  });

  it('refuses a pinned user who owns only another workspace', async () => {
    const before = await stored();

    expect(await link({ workspaceId: OTHER_WORKSPACE.publicId })).toMatchObject({
      ok: false,
      error: { code: 'conflict', details: { reason: 'workspace_owner' } },
    });
    expect(await stored()).toBe(before);
  });

  it('refuses an unknown workspace', async () => {
    const before = await stored();

    expect(await link({ workspaceId: '019b0000-0000-7000-8000-0000000000ff' })).toMatchObject({
      ok: false,
      error: { code: 'not_found', details: { reason: 'workspace' } },
    });
    expect(await stored()).toBe(before);
  });

  it('lets exactly one of two racing users take the subject and writes nothing for the loser', async () => {
    const results = await Promise.all([
      link(),
      link({ userId: INTRUDER_ID, workspaceId: OTHER_WORKSPACE.publicId, host: 'other.example' }),
    ]);

    const linked = await links();
    expect(linked).toHaveLength(1);
    expect(results.filter((result) => result.ok)).toHaveLength(1);
    const winner = results[0].ok ? { userId: OWNER_ID, host: HOST } : { userId: INTRUDER_ID, host: 'other.example' };
    expect(linked[0]).toMatchObject({ subject: OWNER_SUBJECT, userId: winner.userId });
    expect((await hosts()).map(({ domain }) => domain)).toEqual([winner.host]);
  });

  it('lets exactly one of two racing subjects take the owner and converges on the winner', async () => {
    const subjects = ['first-racing-subject', 'second-racing-subject'] as const;
    const settled = await Promise.allSettled(subjects.map((subject) => link({ subject })));

    const results = settled.map((outcome) => (outcome.status === 'fulfilled' ? outcome.value : null));
    expect(results.filter((result) => result?.ok === true)).toEqual([
      { ok: true, value: { link: 'created', host: 'created' } },
    ]);
    expect(results.filter((result) => result?.ok === false)).toMatchObject([
      { ok: false, error: { code: 'conflict', details: { reason: 'owner_linked' } } },
    ]);
    const winner = results[0]?.ok === true ? subjects[0] : subjects[1];
    const loser = winner === subjects[0] ? subjects[1] : subjects[0];
    expect(await links()).toEqual([{ subject: winner, provider: PROVIDER, userId: OWNER_ID }]);
    expect(await hosts()).toEqual([{ domain: HOST, tenantId: WORKSPACE.id, kind: 'custom', verified: true }]);
    const afterRace = await stored();

    expect(await link({ subject: winner })).toEqual({ ok: true, value: { link: 'unchanged', host: 'unchanged' } });
    expect(await link({ subject: loser })).toMatchObject({
      ok: false,
      error: { code: 'conflict', details: { reason: 'owner_linked' } },
    });
    expect(await stored()).toBe(afterRace);
  });

  it('rolls back the host write when the owner link loses to a concurrent subject', async () => {
    await linkTo(OWNER_ID, 'earlier-subject');
    const before = await stored();

    await store.apply({ ...target, subject: 'later-subject' }, WORKSPACE.id, { link: 'created', host: 'created' });

    expect(await stored()).toBe(before);
    expect(await hosts()).toEqual([]);
  });
});
