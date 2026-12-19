import { emailAuthRequest } from '#adapters/auth/testing.js';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { cpSync, mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { z } from 'zod';
import { randomUUID } from 'node:crypto';
import { drizzle } from 'drizzle-orm/node-postgres';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { decodePublicId } from '@taskoid/domain';
import { API_ROUTES, auditPageSchema, currentMeSchema, envelopeSchema, workspaceWireSchema } from '@taskoid/contract';
import { createAuth } from '#adapters/auth/create-auth.js';
import { createDeps, type AppDeps } from './composition.js';
import { parseEnv } from './env.js';
import { buildInternalApp } from './internal-app.js';
import { provisionWorkspace, planWorkspaceProvision } from '#core/index.js';
import * as schema from '#adapters/db/schema.js';
import { buildApp } from './app.js';

const base = process.env['DATABASE_URL'] ?? 'postgresql://taskoid:taskoid@localhost:46354/taskoid';
const url = new URL(base);
url.pathname = '/taskoid_workspace_itest';
const pool = new pg.Pool({ connectionString: url.toString() });
const admin = new pg.Client({ connectionString: base });
const db = drizzle(pool, { schema });
let deps: AppDeps;
let app: ReturnType<typeof buildApp>;
const accountSchema = z.object({ user: z.object({ id: z.string(), email: z.string(), name: z.string() }), token: z.string().nullable() });
const authRequest = (operation: 'signUp' | 'signIn', body: unknown) => app.request(emailAuthRequest('http://localhost:46317', operation, body));
const signup = async (email: string, name = 'Zażółć gęślą jaźń') => {
  const response = await authRequest('signUp', { email, name, password: 'workspace-test-password' });
  if (!response.ok) throw new Error('Signup failed: ' + response.status);
  return accountSchema.parse(await response.json());
};

beforeAll(async () => {
  await admin.connect();
  await admin.query('DROP DATABASE IF EXISTS taskoid_workspace_itest WITH (FORCE)');
  await admin.query('CREATE DATABASE taskoid_workspace_itest');
  const folder = mkdtempSync(join(tmpdir(), 'taskoid-workspace-migrations-'));
  try {
    cpSync('server/drizzle', folder, { recursive: true });
    const journalPath = join(folder, 'meta/_journal.json');
    const journal = z.object({ entries: z.array(z.object({ idx: z.number() }).passthrough()) }).passthrough().parse(JSON.parse(readFileSync(journalPath, 'utf8')));
    writeFileSync(journalPath, JSON.stringify({ ...journal, entries: journal.entries.filter((entry) => entry.idx < 12) }));
    await migrate(drizzle(pool), { migrationsFolder: folder });
    await pool.query("INSERT INTO tenants(id,slug,name,created_at) VALUES('legacy','legacy','Legacy','2026-01-01T00:00:00.000Z')");
    await pool.query('INSERT INTO "user"(id,name,email,email_verified,created_at,updated_at) VALUES($1,$2,$3,true,now(),now())', ['legacy-user', '😀'.repeat(61), 'legacy@example.test']);
    await pool.query("INSERT INTO tenant_admins(id,tenant_id,user_id,role) VALUES('legacy-grant','legacy','legacy-user','owner')");
    const legacyAuth = createAuth(db, {
      secret: 'workspace-integration-secret-at-least-32-characters', baseUrl: 'http://localhost:46317', baseDomain: 'localhost',
      secureCookies: false, rateLimitEnabled: false, trustedProxies: [], trustedOrigins: [], email: { sendMail: async () => {} },
    });
    const legacyAccount = await legacyAuth.api.signUpEmail({ body: { email: 'pre-migration@example.test', name: '😀'.repeat(61), password: 'workspace-test-password' } });
    await pool.query("INSERT INTO tenant_admins(id,tenant_id,user_id,role) VALUES('unicode-grant','legacy',$1,'admin')", [legacyAccount.user.id]);
    await pool.query("INSERT INTO members(id,tenant_id,user_id,email,display_name,created_at) VALUES('legacy-member','legacy','bound-legacy','bound@example.test','Bound legacy',$1)", [new Date().toISOString()]);
    await migrate(drizzle(pool), { migrationsFolder: 'server/drizzle' });
    const env = parseEnv({ DATABASE_URL: url.toString(), DB_DRIVER: 'node-postgres', APP_BASE_URL: 'http://localhost:46317', APP_BASE_DOMAIN: 'localhost', BETTER_AUTH_SECRET: 'workspace-integration-secret-at-least-32-characters', AUTH_RATE_LIMIT: 'off', TENANT_CREATION: 'staff' });
    if (!env.success) throw new Error(env.error.message);
    deps = createDeps({ ...env.data, APP_BASE_URL: 'http://localhost:46317' }, { db, email: { sendMail: async () => {} } });
    app = buildApp(deps);
  } finally { rmSync(folder, { recursive: true, force: true }); }
}, 30_000);
afterAll(async () => {
  await pool.end();
  await admin.query('DROP DATABASE IF EXISTS taskoid_workspace_itest');
  await admin.end();
});

const setup = async () => {
  const account = await signup(`${randomUUID()}@example.test`);
  const workspace = await deps.workspaces.find(`personal-${account.user.id}`);
  if (!workspace || !account.token) throw new Error('Missing provisioned workspace or session');
  const headers = { authorization: `Bearer ${account.token}`, 'x-tenant': workspace.slug, 'content-type': 'application/json' };
  return { account, workspace, headers };
};

const counts = async (tenantId: string) => (await pool.query(`SELECT
  (SELECT count(*)::int FROM tenants WHERE id = $1) AS workspaces,
  (SELECT count(*)::int FROM tenant_admins WHERE tenant_id = $1 AND role = 'owner') AS owners,
  (SELECT count(*)::int FROM projects WHERE tenant_id = $1 AND is_inbox) AS inboxes,
  (SELECT count(*)::int FROM actors WHERE tenant_id = $1 AND kind = 'human') AS actors,
  (SELECT count(*)::int FROM audit_events WHERE tenant_id = $1) AS audit`, [tenantId])).rows;

const provisioningSnapshot = async () => (await pool.query(`SELECT
  (SELECT count(*) FROM tenants) AS workspaces,
  (SELECT count(*) FROM tenant_domains) AS domains,
  (SELECT count(*) FROM tenant_admins) AS grants,
  (SELECT count(*) FROM actors) AS actors,
  (SELECT count(*) FROM projects) AS projects,
  (SELECT count(*) FROM tasks) AS tasks,
  (SELECT count(*) FROM audit_events) AS audit,
  (SELECT sum(seq) FROM audit_counters) AS seq,
  (SELECT count(*) FROM idempotency_records) AS receipts`)).rows;

describe('US-007 personal workspace', () => {
  it('staff policy excludes automatic personal ownership but includes an independent grant', async () => {
    const { account, workspace, headers } = await setup();
    await pool.query('UPDATE "user" SET email_verified=true WHERE id=$1', [account.user.id]);
    const request = () => app.request('/api/tenants', { method: 'POST', headers: { ...headers, 'Taskoid-Source': 'cli', 'Taskoid-Host': 'test-cli-host' }, body: JSON.stringify({ slug: 'extra-' + randomUUID(), name: 'Additional' }) });
    const listing = await app.request('/api/tenants', { headers });
    expect(await listing.json()).toMatchObject({ ok: true, data: { canCreateTenant: false, tenants: [{ tenant: { id: workspace.tenantId } }] } });
    expect((await request()).status).toBe(403);
    const independent = await setup();
    const grant = await app.request('/api/staff', { method: 'POST', headers: independent.headers, body: JSON.stringify({ email: account.user.email }) });
    expect(grant.status).toBe(200);
    expect(await (await app.request('/api/tenants', { headers })).json()).toMatchObject({ ok: true, data: { canCreateTenant: true } });
    expect((await app.request('/api/tenants', { method: 'POST', headers: { ...headers, 'Taskoid-Source': 'invalid' }, body: '{"slug":"invalid-metadata","name":"Invalid"}' })).status).toBe(400);
    const created = await request();
    expect(created.status).toBe(200);
    const body = z.object({ data: z.object({ tenant: z.object({ id: z.string() }) }) }).parse(await created.json());
    const events = await pool.query('SELECT source, session_id, actor_user_id, host FROM audit_events WHERE tenant_id=$1', [body.data.tenant.id]);
    expect(events.rows).toHaveLength(9);
    expect(events.rows.every((event) => event.source === 'cli' && event.host === 'test-cli-host' && event.session_id && event.actor_user_id === account.user.id)).toBe(true);
  });

  it('an independently regranted role in the users own personal workspace counts for staff policy', async () => {
    const owner = await setup();
    const otherOwner = await setup();
    await pool.query('UPDATE "user" SET email_verified=true WHERE id=$1', [owner.account.user.id]);
    await pool.query("INSERT INTO tenant_admins(id,tenant_id,user_id,role) VALUES($1,$2,$3,'owner')", [randomUUID(), owner.workspace.tenantId, otherOwner.account.user.id]);
    await pool.query('DELETE FROM tenant_admins WHERE tenant_id=$1 AND user_id=$2', [owner.workspace.tenantId, owner.account.user.id]);
    const headers = { ...otherOwner.headers, 'x-tenant': owner.workspace.slug };
    expect((await app.request('/api/staff', { method: 'POST', headers, body: JSON.stringify({ email: owner.account.user.email }) })).status).toBe(200);
    expect(await (await app.request('/api/tenants', { headers: owner.headers })).json()).toMatchObject({ ok: true, data: { canCreateTenant: true } });
  });

  it('a failed real HTTP signup recovers exactly one complete workspace on authenticated access', async () => {
    const email = 'recover-' + randomUUID() + '@example.test';
    await pool.query('CREATE SEQUENCE workspace_recovery_attempt');
    await pool.query(`CREATE FUNCTION reject_first_bootstrap() RETURNS trigger LANGUAGE plpgsql AS $audit$ BEGIN
      IF NEW.action = 'workspace.create' AND EXISTS(SELECT 1 FROM "user" WHERE id=NEW.actor_user_id AND email LIKE 'recover-%')
        AND nextval('workspace_recovery_attempt')=1 THEN RAISE EXCEPTION 'once only'; END IF;
      RETURN NEW; END $audit$`);
    await pool.query('CREATE TRIGGER reject_first_bootstrap BEFORE INSERT ON audit_events FOR EACH ROW EXECUTE FUNCTION reject_first_bootstrap()');
    try {
      const failed = await authRequest('signUp', { email, name: 'Recovery', password: 'workspace-test-password' });
      expect(failed.status).toBe(500);
      const saved = z.object({ id: z.string() }).parse((await pool.query('SELECT id FROM "user" WHERE email=$1', [email])).rows[0]);
      expect(await counts('personal-' + saved.id)).toEqual([{ workspaces: 0, owners: 0, inboxes: 0, actors: 0, audit: 0 }]);
      const signedIn = await authRequest('signIn', { email, password: 'workspace-test-password' });
      expect(signedIn.status).toBe(200);
      const account = accountSchema.parse(await signedIn.json());
      const headers = { authorization: 'Bearer ' + account.token };
      await pool.query("INSERT INTO tenant_admins(id,tenant_id,user_id,role) VALUES($1,'legacy',$2,'admin')", [randomUUID(), account.user.id]);
      const before = await provisioningSnapshot();
      for (const [tenant, status] of [['legacy', 200], ['unknown', 404]] as const) {
        const preview = await app.request(API_ROUTES.tasksCreate.path + '?dryRun=true', {
          method: 'POST', headers: { ...headers, 'x-tenant': tenant, 'content-type': 'application/json' }, body: '{"title":"Preview"}',
        });
        expect(preview.status).toBe(status);
        expect(await provisioningSnapshot()).toEqual(before);
        expect(await deps.workspaces.find('personal-' + account.user.id)).toBeNull();
      }
      const requests = await Promise.all([app.request('/api/tenants', { headers }), app.request('/api/tenants', { headers })]);
      expect(requests.map((response) => response.status)).toEqual([200, 200]);
      const workspace = await deps.workspaces.find('personal-' + account.user.id);
      if (!workspace) throw new Error('Workspace not recovered');
      expect((await app.request(API_ROUTES.currentMe.path, { headers: { ...headers, 'x-tenant': workspace.slug } })).status).toBe(200);
      expect(await counts(workspace.tenantId)).toEqual([{ workspaces: 1, owners: 1, inboxes: 1, actors: 1, audit: 9 }]);
    } finally {
      await pool.query('DROP TRIGGER reject_first_bootstrap ON audit_events');
      await pool.query('DROP FUNCTION reject_first_bootstrap()');
      await pool.query('DROP SEQUENCE workspace_recovery_attempt');
    }
  });

  it('only registered managed subdomains pass Caddy ask and resolve me by Host', async () => {
    const { workspace, account, headers } = await setup();
    const internal = buildInternalApp(deps);
    const domain = workspace.slug + '.localhost';
    expect(await (await app.request('/api/domains', { headers })).json()).toMatchObject({ ok: true, data: { domains: [] } });
    for (const path of ['/api/domains/remove', '/api/domains/check']) {
      expect((await app.request(path, { method: 'POST', headers, body: JSON.stringify({ domain }) })).status).toBe(403);
    }
    expect(await deps.tenantDomains.findAnyByDomain(domain)).toMatchObject({ kind: 'subdomain', verified: true });
    expect((await internal.request('/internal/domain-check?domain=' + domain)).status).toBe(200);
    expect((await internal.request('/internal/domain-check?domain=unregistered.localhost')).status).toBe(404);
    expect((await app.request(API_ROUTES.currentMe.path, { headers: { authorization: 'Bearer ' + account.token, host: domain } })).status).toBe(200);
  });

  it('a Unicode-named pre-migration staff user can read me after migration', async () => {
    const response = await authRequest('signIn', { email: 'pre-migration@example.test', password: 'workspace-test-password' });
    const account = accountSchema.parse(await response.json());
    const me = await app.request(API_ROUTES.currentMe.path, { headers: { authorization: 'Bearer ' + account.token, 'x-tenant': 'legacy' } });
    expect(me.status).toBe(200);
    expect(await me.json()).toMatchObject({ ok: true, data: { actor: { displayName: '😀'.repeat(61) } } });
  });

  it('repeated seed never backfills non-demo tenants or grants', { timeout: 45_000 }, async () => {
    await pool.query("INSERT INTO tenants(id,slug,name,created_at) VALUES('non-demo','non-demo','Non demo',$1)", [new Date().toISOString()]);
    await pool.query("INSERT INTO tenant_admins(id,tenant_id,user_id,role) VALUES('non-demo-grant','non-demo','legacy-user','admin')");
    const before = await counts('non-demo');
    for (let run = 0; run < 2; run++) {
      await promisify(execFile)(join('node_modules', '.bin', 'tsx'), [join('server', 'adapters', 'db', 'seed.ts')], {
        timeout: 20_000,
        env: { ...process.env, DATABASE_URL: url.toString(), DB_DRIVER: 'node-postgres', BETTER_AUTH_SECRET: 'workspace-integration-secret-at-least-32-characters' },
      });
      expect(await counts('non-demo')).toEqual(before);
    }
  });

  it('new Unicode boundary names survive bootstrap and jsonb audit', async () => {
    for (const name of ['a'.repeat(119) + '😀', '😀'.repeat(61)]) {
      const user = { id: randomUUID(), name, email: randomUUID() + '@example.test' };
      expect((await provisionWorkspace(user, deps)).ok).toBe(true);
      expect((await deps.workspaces.find('personal-' + user.id))?.name).toBe(name);
      expect((await deps.workspaces.findActor('personal-' + user.id, user.id))?.displayName).toBe(name);
      const events = await pool.query('SELECT changes FROM audit_events WHERE tenant_id=$1 ORDER BY seq', ['personal-' + user.id]);
      expect(events.rows[0]?.changes).toEqual([{ field: 'name', before: null, after: name }]);
    }
  });

  it('legacy long and whitespace names survive reads and unrelated PATCH unchanged', async () => {
    const { workspace, headers } = await setup();
    for (const name of ['x'.repeat(200), '  Legacy  ']) {
      await pool.query('UPDATE tenants SET name=$1 WHERE id=$2', [name, workspace.tenantId]);
      const read = await app.request(API_ROUTES.currentMe.path, { headers });
      expect(await read.json()).toMatchObject({ ok: true, data: { workspace: { name } } });
      const patch = await app.request(API_ROUTES.workspace.path, { method: 'PATCH', headers, body: '{"locale":"pl"}' });
      expect(patch.status).toBe(200);
      expect(await patch.json()).toMatchObject({ ok: true, data: { name, locale: 'pl' } });
      expect((await deps.workspaces.find(workspace.tenantId))?.name).toBe(name);
    }
  });

  it('legacy tenant INSERT commits with one Inbox and live project keys can be reused after soft delete', async () => {
    const id = randomUUID();
    await pool.query('INSERT INTO tenants(id,slug,name,created_at) VALUES($1,$1,$1,$2)', [id, new Date().toISOString()]);
    expect(await deps.workspaces.findInbox(id)).toMatchObject({ key: 'INB' });
    const invalidTenant = randomUUID();
    await expect(pool.query("WITH tenant AS (INSERT INTO tenants(id,slug,name,created_at) VALUES($1,$1,$1,$2) RETURNING id) INSERT INTO projects(id,tenant_id,key,name) SELECT $3,id,'INB','Not an Inbox' FROM tenant", [invalidTenant, new Date().toISOString(), randomUUID()])).rejects.toThrow('Workspace must contain an Inbox');
    expect(await deps.workspaces.find(invalidTenant)).toBeNull();
    const project = randomUUID();
    await pool.query("INSERT INTO projects(id,tenant_id,key,name) VALUES($1,$2,'OPS','Operations')", [project, id]);
    await expect(pool.query("INSERT INTO projects(id,tenant_id,key,name) VALUES($1,$2,'OPS','Duplicate')", [randomUUID(), id])).rejects.toThrow();
    await pool.query('UPDATE projects SET deleted_at=now() WHERE id=$1', [project]);
    await pool.query("INSERT INTO projects(id,tenant_id,key,name) VALUES($1,$2,'OPS','Replacement')", [randomUUID(), id]);
    expect((await pool.query("SELECT count(*)::int AS n FROM projects WHERE tenant_id=$1 AND key='OPS' AND deleted_at IS NULL", [id])).rows).toEqual([{ n: 1 }]);
  });

  it('workspace audit actorId equals the public actor id returned by me', async () => {
    const { headers } = await setup();
    const me = envelopeSchema(currentMeSchema).parse(await (await app.request(API_ROUTES.currentMe.path, { headers })).json());
    if (!me.ok || me.data.actor === null) throw new Error('Missing me');
    expect((await app.request(API_ROUTES.workspace.path, { method: 'PATCH', headers, body: '{"locale":"pl"}' })).status).toBe(200);
    const audit = envelopeSchema(auditPageSchema).parse(await (await app.request(API_ROUTES.audit.path, { headers })).json());
    if (!audit.ok) throw new Error('Missing audit');
    expect(audit.data.items.find((event) => event.action === 'workspace.update')?.actorId).toBe(me.data.actor.id);
  });

  it('expand-only migration backfills legacy workspace settings, Inbox and every staff actor', async () => {
    expect(await deps.workspaces.find('legacy')).toMatchObject({ tenantId: 'legacy', slug: 'legacy', timezone: 'UTC', weekStart: 1, locale: 'en', createdAt: '2026-01-01T00:00:00.000Z' });
    expect(await deps.workspaces.findInbox('legacy')).toMatchObject({ tenantId: 'legacy', key: 'INB' });
    expect(await deps.workspaces.findActor('legacy', 'legacy-user')).toMatchObject({ kind: 'human', userId: 'legacy-user', displayName: '😀'.repeat(61) });
    expect(await deps.workspaces.findActor('legacy', 'bound-legacy')).toMatchObject({ kind: 'human', displayName: 'Bound legacy' });
    expect(await counts('legacy')).toEqual([{ workspaces: 1, owners: 1, inboxes: 1, actors: 3, audit: 0 }]);
  });

  it('GET /me after sign-up returns workspace and Inbox id', async () => {
    const { workspace, headers } = await setup();
    const response = await app.request(API_ROUTES.currentMe.path, { headers });
    expect(response.status).toBe(200);
    const body = envelopeSchema(currentMeSchema).parse(await response.json());
    expect(body.ok).toBe(true);
    if (!body.ok) throw new Error('Expected me');
    expect(body.data.workspace.id).toMatch(/^wsp_/);
    expect(body.data.actor?.id).toMatch(/^act_/);
    expect(body.data.inboxProjectId).toMatch(/^prj_/);
    expect(body.data.workspace.slug).toMatch(/^zazolc-gesla-jazn-/);
    expect(body.data.scopes).toEqual([]);
    expect(await counts(workspace.tenantId)).toEqual([{ workspaces: 1, owners: 1, inboxes: 1, actors: 1, audit: 9 }]);
    const audit = await pool.query('SELECT actor_id, actor_user_id, source, action FROM audit_events WHERE tenant_id = $1 ORDER BY seq', [workspace.tenantId]);
    expect(audit.rows.map((row) => row.action)).toEqual(['workspace.create', 'actor.create', 'project.create', ...Array.from({ length: 6 }, () => 'status.create')]);
    expect(audit.rows.every((row) => row.actor_id && row.actor_user_id && row.source === 'system')).toBe(true);
  });

  it('duplicate signup and concurrent provisioning cannot create a second workspace or Inbox', async () => {
    const { account, workspace } = await setup();
    await signup(account.user.email).catch(() => null);
    await Promise.all(Array.from({ length: 6 }, () => provisionWorkspace(account.user, deps)));
    expect(await counts(workspace.tenantId)).toEqual([{ workspaces: 1, owners: 1, inboxes: 1, actors: 1, audit: 9 }]);
    const user = { id: randomUUID(), name: 'Concurrent', email: 'concurrent@example.test' };
    const results = await Promise.all(Array.from({ length: 6 }, () => provisionWorkspace(user, deps)));
    expect(results.some((result) => result.ok)).toBe(true);
    expect(await counts(`personal-${user.id}`)).toEqual([{ workspaces: 1, owners: 1, inboxes: 1, actors: 1, audit: 9 }]);
  });

  it('workspace settings validate IANA timezone and round-trip through audited idempotent PATCH', async () => {
    const { workspace, headers } = await setup();
    for (const patch of [{ timezone: 'Not/AZone' }, { weekStart: 0 }, { weekStart: 8 }, { locale: 'de' }, { surprise: true }, {}]) {
      expect((await app.request(API_ROUTES.workspace.path, { method: 'PATCH', headers, body: JSON.stringify(patch) })).status).toBe(400);
    }
    const send = (suffix = '') => app.request(API_ROUTES.workspace.path + suffix, {
      method: 'PATCH', headers: { ...headers, 'Idempotency-Key': 'settings' },
      body: JSON.stringify({ name: 'Personal', timezone: 'Europe/Warsaw', weekStart: 7, locale: 'pl' }),
    });
    const dry = await send('?dryRun=true');
    expect(dry.status).toBe(200);
    expect((await deps.workspaces.find(workspace.tenantId))?.locale).toBe('en');
    const first = await send();
    expect(first.status).toBe(200);
    const original = await first.text();
    const replay = await send();
    expect(replay.headers.get('Idempotent-Replayed')).toBe('true');
    expect(await replay.text()).toBe(original);
    const read = await app.request(API_ROUTES.workspace.path, { headers });
    expect(envelopeSchema(workspaceWireSchema).parse(await read.json())).toMatchObject({ ok: true, data: { name: 'Personal', timezone: 'Europe/Warsaw', weekStart: 7, locale: 'pl' } });
    expect(await counts(workspace.tenantId)).toEqual([{ workspaces: 1, owners: 1, inboxes: 1, actors: 1, audit: 10 }]);
  });

  it('workspace reads allow members while settings require the human owner session', async () => {
    const { account, workspace, headers } = await setup();
    await pool.query("UPDATE tenant_admins SET role='admin' WHERE tenant_id=$1", [workspace.tenantId]);
    expect((await app.request(API_ROUTES.workspace.path, { headers })).status).toBe(200);
    expect((await app.request(API_ROUTES.workspace.path, { method: 'PATCH', headers, body: '{"locale":"pl"}' })).status).toBe(403);
    await pool.query('DELETE FROM tenant_admins WHERE tenant_id=$1', [workspace.tenantId]);
    await pool.query('INSERT INTO members(id,tenant_id,user_id,email,created_at) VALUES($1,$2,$3,$4,$5)', [randomUUID(), workspace.tenantId, account.user.id, account.user.email, new Date().toISOString()]);
    expect((await app.request(API_ROUTES.workspace.path, { headers })).status).toBe(200);
    expect((await app.request(API_ROUTES.workspace.path, { method: 'PATCH', headers, body: '{"locale":"pl"}' })).status).toBe(403);
    expect((await app.request(API_ROUTES.workspace.path)).status).toBe(401);
  });

  it.each(['refresh-due', 'expired'] as const)('dryRun leaves a %s session unchanged while normal requests retain session maintenance', async (state) => {
    const { account, headers } = await setup();
    await pool.query(`UPDATE session SET created_at=now()-interval '2 days', updated_at=now()-interval '2 days',
      expires_at=now()+$2::interval WHERE token=$1`, [account.token, state === 'expired' ? '-1 hour' : '5 days']);
    const sessions = async () => (await pool.query('SELECT * FROM session WHERE token=$1', [account.token])).rows;
    const beforeSessions = await sessions();
    expect(beforeSessions).toHaveLength(1);
    const beforeProvisioning = await provisioningSnapshot();
    const preview = await app.request(API_ROUTES.tasksCreate.path + '?dryRun=true', {
      method: 'POST', headers, body: '{"title":"Read-only preview"}',
    });
    expect(preview.status).toBe(state === 'expired' ? 401 : 200);
    expect(await sessions()).toEqual(beforeSessions);
    expect(await provisioningSnapshot()).toEqual(beforeProvisioning);
    const normal = await app.request(API_ROUTES.currentMe.path, { headers });
    expect(normal.status).toBe(state === 'expired' ? 401 : 200);
    expect(await sessions()).not.toEqual(beforeSessions);
    expect(await sessions()).toHaveLength(state === 'expired' ? 0 : 1);
  });

  it('pending membership binds a verified email with one audited actor, but never during dryRun or unverified', async () => {
    const owner = await setup();
    const member = await setup();
    await pool.query('INSERT INTO members(id,tenant_id,email,display_name,created_at) VALUES($1,$2,$3,$4,$5)', [randomUUID(), owner.workspace.tenantId, member.account.user.email, 'Pending Member', new Date().toISOString()]);
    const headers = { ...member.headers, 'x-tenant': owner.workspace.slug };
    const before = await counts(owner.workspace.tenantId);
    expect((await app.request(API_ROUTES.currentMe.path, { headers })).status).toBe(404);
    expect(await counts(owner.workspace.tenantId)).toEqual(before);
    expect(await deps.workspaces.findActor(owner.workspace.tenantId, member.account.user.id)).toBeNull();
    await pool.query('UPDATE "user" SET email_verified=true WHERE id=$1', [member.account.user.id]);
    expect((await app.request(API_ROUTES.tasksCreate.path + '?dryRun=true', { method: 'POST', headers, body: '{"title":"Not authorized"}' })).status).toBe(404);
    expect(await counts(owner.workspace.tenantId)).toEqual(before);
    expect(await deps.workspaces.findActor(owner.workspace.tenantId, member.account.user.id)).toBeNull();
    const reads = await Promise.all([app.request(API_ROUTES.currentMe.path, { headers }), app.request(API_ROUTES.currentMe.path, { headers })]);
    expect(reads.map((response) => response.status)).toEqual([200, 200]);
    expect(await reads[0]?.json()).toEqual(await reads[1]?.json());
    expect(await counts(owner.workspace.tenantId)).toEqual([{ workspaces: 1, owners: 1, inboxes: 1, actors: 2, audit: 10 }]);
    const rows = await pool.query('SELECT user_id FROM members WHERE tenant_id=$1', [owner.workspace.tenantId]);
    expect(rows.rows).toEqual([{ user_id: member.account.user.id }]);
  });

  it('first staff dryRun and simultaneous first GETs do not provision or mutate anything', async () => {
    const owner = await setup();
    const staff = await setup();
    const grant = await app.request('/api/staff', { method: 'POST', headers: owner.headers, body: JSON.stringify({ email: staff.account.user.email }) });
    expect(grant.status).toBe(200);
    const headers = { ...staff.headers, 'x-tenant': owner.workspace.slug };
    const snapshot = async () => (await pool.query(`SELECT
      (SELECT count(*) FROM actors WHERE tenant_id=$1) AS actors,
      (SELECT count(*) FROM tasks WHERE tenant_id=$1) AS tasks,
      (SELECT count(*) FROM audit_events WHERE tenant_id=$1) AS audit,
      (SELECT seq FROM audit_counters WHERE tenant_id=$1) AS seq,
      (SELECT count(*) FROM idempotency_records WHERE tenant_id=$1) AS receipts`, [owner.workspace.tenantId])).rows;
    const before = await snapshot();
    const preview = await app.request(API_ROUTES.tasksCreate.path + '?dryRun=true', { method: 'POST', headers: { ...headers, 'Idempotency-Key': randomUUID() }, body: '{"title":"Preview"}' });
    expect(preview.status).toBe(200);
    expect(await snapshot()).toEqual(before);
    const reads = await Promise.all([app.request(API_ROUTES.currentMe.path, { headers }), app.request(API_ROUTES.currentMe.path, { headers })]);
    expect(reads.map((response) => response.status)).toEqual([200, 200]);
    expect(await reads[0]?.json()).toEqual(await reads[1]?.json());
    expect(await snapshot()).toEqual(before);
    const actors = await pool.query('SELECT id FROM actors WHERE tenant_id=$1 AND user_id=$2', [owner.workspace.tenantId, staff.account.user.id]);
    expect(actors.rows).toHaveLength(1);
    expect((await pool.query("SELECT count(*)::int AS n FROM audit_events WHERE tenant_id=$1 AND action='actor.create' AND actor_user_id=$2", [owner.workspace.tenantId, staff.account.user.id])).rows).toEqual([{ n: 1 }]);
  });

  it.each(['owner', 'admin', 'member'] as const)('legacy %s access repairs exactly one audited actor through concurrent GET /me, never dryRun', async (role) => {
    const { account, headers } = await setup();
    const tenantId = 'late-' + role;
    await pool.query('INSERT INTO tenants(id,slug,name,created_at) VALUES($1,$1,$2,$3)', [tenantId, 'Late', new Date().toISOString()]);
    if (role === 'member') {
      await pool.query('INSERT INTO members(id,tenant_id,user_id,email,display_name,created_at) VALUES($1,$2,$3,$4,$5,$6)', [randomUUID(), tenantId, account.user.id, account.user.email, 'Late Member', new Date().toISOString()]);
    } else {
      await pool.query('INSERT INTO tenant_admins(id,tenant_id,user_id,role) VALUES($1,$2,$3,$4)', [randomUUID(), tenantId, account.user.id, role]);
    }
    const scopedHeaders = { ...headers, 'x-tenant': tenantId };
    const before = await provisioningSnapshot();
    const preview = await app.request(API_ROUTES.tasksCreate.path + '?dryRun=true', { method: 'POST', headers: scopedHeaders, body: '{"title":"Preview"}' });
    expect(preview.status).toBe(200);
    expect(await provisioningSnapshot()).toEqual(before);
    expect(await deps.workspaces.findActor(tenantId, account.user.id)).toBeNull();
    const settingsBefore = await deps.workspaces.find(tenantId);
    const settingsRequest = (suffix = '') => app.request(API_ROUTES.workspace.path + suffix, {
      method: 'PATCH', headers: { ...scopedHeaders, 'Idempotency-Key': 'legacy-settings' }, body: '{"locale":"pl"}',
    });
    const settingsPreview = await settingsRequest('?dryRun=true');
    expect(settingsPreview.status).toBe(role === 'owner' ? 200 : 403);
    if (role === 'owner') {
      expect(await settingsPreview.json()).toMatchObject({ ok: true, data: { dryRun: true, result: { locale: 'pl' }, changes: [{ field: 'locale', before: 'en', after: 'pl' }] } });
    }
    expect(await deps.workspaces.find(tenantId)).toEqual(settingsBefore);
    expect(await provisioningSnapshot()).toEqual(before);
    expect(await deps.workspaces.findActor(tenantId, account.user.id)).toBeNull();
    const responses = await Promise.all([app.request(API_ROUTES.currentMe.path, { headers: scopedHeaders }), app.request(API_ROUTES.currentMe.path, { headers: scopedHeaders })]);
    expect(responses.map((response) => response.status)).toEqual([200, 200]);
    expect(await responses[0]?.json()).toEqual(await responses[1]?.json());
    const actor = await deps.workspaces.findActor(tenantId, account.user.id);
    expect(actor?.kind).toBe('human');
    expect(await counts(tenantId)).toEqual([{ workspaces: 1, owners: role === 'owner' ? 1 : 0, inboxes: 1, actors: 1, audit: 1 }]);
    const events = await pool.query('SELECT actor_id, actor_user_id, action FROM audit_events WHERE tenant_id=$1', [tenantId]);
    expect(events.rows).toEqual([{ actor_id: actor?.id, actor_user_id: account.user.id, action: 'actor.create' }]);
    const repaired = await provisioningSnapshot();
    expect((await app.request(API_ROUTES.currentMe.path, { headers: scopedHeaders })).status).toBe(200);
    expect(await provisioningSnapshot()).toEqual(repaired);
    const settingsWrite = await settingsRequest();
    expect(settingsWrite.status).toBe(settingsPreview.status);
    if (role === 'owner') {
      expect(await settingsWrite.json()).toMatchObject({ ok: true, data: { locale: 'pl' } });
      expect((await pool.query("SELECT count(*)::int AS n FROM audit_events WHERE tenant_id=$1 AND action='workspace.update'", [tenantId])).rows).toEqual([{ n: 1 }]);
    }
  });

  it('a dryRun flag on a read is not a preview: GET /me?dryRun=true reports an actor that exists', async () => {
    const { account, headers } = await setup();
    const tenantId = 'late-read-' + randomUUID().slice(0, 8);
    await pool.query('INSERT INTO tenants(id,slug,name,created_at) VALUES($1,$1,$2,$3)', [tenantId, 'Late read', new Date().toISOString()]);
    await pool.query('INSERT INTO tenant_admins(id,tenant_id,user_id,role) VALUES($1,$2,$3,$4)', [randomUUID(), tenantId, account.user.id, 'admin']);
    const response = await app.request(API_ROUTES.currentMe.path + '?dryRun=true', { headers: { ...headers, 'x-tenant': tenantId } });
    expect(response.status).toBe(200);
    const body = envelopeSchema(currentMeSchema).parse(await response.json());
    if (!body.ok || body.data.actor === null) throw new Error('expected a successful /me with an actor');
    const actor = await deps.workspaces.findActor(tenantId, account.user.id);
    expect(actor).not.toBeNull();
    expect(decodePublicId('act', body.data.actor.id)).toBe(actor?.id);
  });

  it('settings previews never replace a disabled owner actor with a planned active actor', async () => {
    const { account, workspace, headers } = await setup();
    await pool.query('UPDATE actors SET disabled_at=now() WHERE tenant_id=$1 AND user_id=$2', [workspace.tenantId, account.user.id]);
    const actorBefore = await deps.workspaces.findActor(workspace.tenantId, account.user.id);
    const settingsBefore = await deps.workspaces.find(workspace.tenantId);
    const before = await provisioningSnapshot();
    for (const suffix of ['?dryRun=true', '']) {
      const response = await app.request(API_ROUTES.workspace.path + suffix, { method: 'PATCH', headers, body: '{"locale":"pl"}' });
      expect(response.status).toBe(403);
    }
    expect(await deps.workspaces.findActor(workspace.tenantId, account.user.id)).toEqual(actorBefore);
    expect(await deps.workspaces.find(workspace.tenantId)).toEqual(settingsBefore);
    expect(await provisioningSnapshot()).toEqual(before);
  });

  it('re-granting legacy staff repairs the missing actor without changing the grant', async () => {
    const owner = await setup();
    const staff = await setup();
    const grantId = randomUUID();
    await pool.query("INSERT INTO tenant_admins(id,tenant_id,user_id,role) VALUES($1,$2,$3,'admin')", [grantId, owner.workspace.tenantId, staff.account.user.id]);
    const request = () => app.request('/api/staff', { method: 'POST', headers: owner.headers, body: JSON.stringify({ email: staff.account.user.email }) });
    expect(await (await request()).json()).toMatchObject({ ok: true, data: { granted: false, staff: { id: grantId, role: 'admin' } } });
    expect(await deps.workspaces.findActor(owner.workspace.tenantId, staff.account.user.id)).not.toBeNull();
    const repaired = await provisioningSnapshot();
    expect((await request()).status).toBe(200);
    expect(await provisioningSnapshot()).toEqual(repaired);
  });

  it.each([false, true])('concurrent settings updates replan committed before values (same field: %s)', async (sameField) => {
    const { workspace, headers } = await setup();
    const find = deps.workspaces.find;
    const apply = deps.workspaces.applyUpdate;
    let release = () => {};
    const gate = new Promise<void>((resolve) => { release = resolve; });
    let reads = 0;
    deps.workspaces.applyUpdate = async (...args) => {
      if (++reads <= 2) { if (reads === 2) release(); await gate; }
      return apply(...args);
    };
    try {
      const responses = await Promise.all([{ name: 'Renamed' }, sameField ? { name: 'Second' } : { timezone: 'Europe/Warsaw' }].map((body) => app.request(API_ROUTES.workspace.path, {
        method: 'PATCH', headers: { ...headers, 'Idempotency-Key': randomUUID() }, body: JSON.stringify(body),
      })));
      expect(responses.map((response) => response.status)).toEqual([200, 200]);
      if (sameField) {
        const events = await pool.query("SELECT changes FROM audit_events WHERE tenant_id=$1 AND action='workspace.update' ORDER BY seq", [workspace.tenantId]);
        const changes = z.array(z.object({ changes: z.array(z.object({ field: z.string(), before: z.string(), after: z.string() })) })).parse(events.rows).map((event) => event.changes[0]);
        expect(changes).toHaveLength(2);
        expect(changes[0]?.before).toBe(workspace.name);
        expect(changes[1]?.before).toBe(changes[0]?.after);
        expect(changes[1]?.after).toBe((await find(workspace.tenantId))?.name);
        expect(new Set(changes.map((change) => change?.after))).toEqual(new Set(['Renamed', 'Second']));
      } else expect(await find(workspace.tenantId)).toMatchObject({ name: 'Renamed', timezone: 'Europe/Warsaw' });
      expect(await counts(workspace.tenantId)).toEqual([{ workspaces: 1, owners: 1, inboxes: 1, actors: 1, audit: 11 }]);
    } finally { deps.workspaces.applyUpdate = apply; }
  });

  it('provisioning rolls back workspace owner Inbox and actor if auditing fails', async () => {
    await pool.query(`CREATE FUNCTION reject_workspace_audit() RETURNS trigger LANGUAGE plpgsql AS $audit$ BEGIN
      IF NEW.actor_user_id = 'rejected-user' THEN RAISE EXCEPTION 'audit rejected'; END IF; RETURN NEW; END $audit$`);
    await pool.query('CREATE TRIGGER reject_workspace_audit BEFORE INSERT ON audit_events FOR EACH ROW EXECUTE FUNCTION reject_workspace_audit()');
    try {
      await expect(provisionWorkspace({ id: 'rejected-user', name: 'Rejected', email: 'reject@example.test' }, deps)).rejects.toThrow();
      expect(await counts('personal-rejected-user')).toEqual([{ workspaces: 0, owners: 0, inboxes: 0, actors: 0, audit: 0 }]);
    } finally {
      await pool.query('DROP TRIGGER reject_workspace_audit ON audit_events');
      await pool.query('DROP FUNCTION reject_workspace_audit()');
    }
  });

  it.each([false, true])('a legacy custom managed-host reservation returns 409 without partial provisioning (verified: %s)', async (verified) => {
    const owner = await setup();
    const other = await setup();
    await pool.query('UPDATE "user" SET email_verified=true WHERE id=$1', [owner.account.user.id]);
    await pool.query("INSERT INTO tenant_admins(id,tenant_id,user_id,role) VALUES($1,$2,$3,'admin')", [randomUUID(), other.workspace.tenantId, owner.account.user.id]);
    const slug = 'reserved-' + randomUUID();
    const domain = slug + '.localhost';
    await pool.query("INSERT INTO tenant_domains(id,tenant_id,domain,kind,verified) VALUES($1,$2,$3,'custom',$4)", [randomUUID(), other.workspace.tenantId, domain, verified]);
    const before = await provisioningSnapshot();
    const response = await app.request('/api/tenants', { method: 'POST', headers: owner.headers, body: JSON.stringify({ slug, name: 'Reserved' }) });
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ code: 'conflict' });
    expect(await provisioningSnapshot()).toEqual(before);
    expect(await deps.tenants.findBySlug(slug)).toBeNull();
    expect(await deps.tenantDomains.findAnyByDomain(domain)).toMatchObject({ tenantId: other.workspace.tenantId, kind: 'custom', verified });
  });

  it('concurrent workspace creation for one slug returns a conflict instead of an internal error', async () => {
    const owner = await setup();
    await pool.query('UPDATE "user" SET email_verified=true WHERE id=$1', [owner.account.user.id]);
    const openApp = buildApp({ ...deps, tenantCreationMode: 'open' });
    const slug = 'race-' + randomUUID();
    const original = deps.tenants.findBySlug;
    let release = () => {};
    const gate = new Promise<void>((resolve) => { release = resolve; });
    let reads = 0;
    deps.tenants.findBySlug = async (candidate) => {
      const result = await original(candidate);
      if (candidate === slug) { if (++reads === 2) release(); await gate; }
      return result;
    };
    try {
      const send = () => openApp.request('/api/tenants', { method: 'POST', headers: owner.headers, body: JSON.stringify({ slug, name: 'Race' }) });
      const responses = await Promise.all([send(), send()]);
      expect(responses.map((response) => response.status).sort()).toEqual([200, 409]);
      const workspace = await original(slug);
      if (!workspace) throw new Error('Workspace not created');
      expect(await counts(workspace.id)).toEqual([{ workspaces: 1, owners: 1, inboxes: 1, actors: 1, audit: 9 }]);
    } finally { deps.tenants.findBySlug = original; }
  });

  it('additional workspace creation preserves policy and atomically provisions Inbox and owner actor', async () => {
    const { account } = await setup();
    const plan = planWorkspaceProvision(account.user, deps, {
      tenant: { id: 'additional', slug: 'additional', name: 'Additional', createdAt: new Date().toISOString() },
      ownerGrant: { id: 'additional-owner' },
    });
    const created = await deps.tenants.createTenantWithOwner({
      tenant: { id: 'additional', slug: 'additional', name: 'Additional', createdAt: new Date().toISOString() },
      ownerGrant: { id: 'additional-owner', userId: account.user.id }, plan,
    });
    expect(created).toMatchObject({ ok: true, value: { id: 'additional' } });
    expect(await counts('additional')).toEqual([{ workspaces: 1, owners: 1, inboxes: 1, actors: 1, audit: 9 }]);
    await deps.tenants.deleteTenant('additional');
    expect(await counts('additional')).toEqual([{ workspaces: 0, owners: 0, inboxes: 0, actors: 0, audit: 0 }]);
  });

  it('Inbox uniqueness and workspace public identity are enforced in Postgres', async () => {
    const { workspace } = await setup();
    await expect(pool.query("INSERT INTO projects(id,tenant_id,key,name,is_inbox) VALUES($1,$2,'OTHER','Other Inbox',true)", [randomUUID(), workspace.tenantId])).rejects.toThrow();
    await expect(pool.query('UPDATE tenants SET public_id=$1 WHERE id=$2', [randomUUID(), workspace.tenantId])).rejects.toThrow('immutable');
    await expect(pool.query('UPDATE projects SET archived_at=now() WHERE tenant_id=$1', [workspace.tenantId])).rejects.toThrow();
    await expect(pool.query('DELETE FROM projects WHERE tenant_id=$1', [workspace.tenantId])).rejects.toThrow('Inbox cannot be deleted');
    await expect(pool.query('UPDATE projects SET is_inbox=false WHERE tenant_id=$1', [workspace.tenantId])).rejects.toThrow('Inbox cannot be reassigned');
    const other = await setup();
    expect(other.workspace.id).not.toBe(workspace.id);
    expect(workspace.id[14]).toBe('7');
  });
});
