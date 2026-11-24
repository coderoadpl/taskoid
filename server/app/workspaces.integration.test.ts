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
import { API_ROUTES, auditPageSchema, currentMeSchema, envelopeSchema, workspaceWireSchema } from '@taskoid/contract';
import { createAuth, createAuthPort } from '#adapters/auth/create-auth.js';
import { createAuditRepository } from '#adapters/db/audit-repository.js';
import { createWorkspaceRepository } from '#adapters/db/workspace-repository.js';
import { createUuidV7Generator } from '#adapters/db/uuid-v7.js';
import { createTenantAccessReader, createTenantDomainRepository, createTenantRepository } from '#adapters/db/repositories.js';
import { provisionWorkspace } from '#core/index.js';
import * as schema from '#adapters/db/schema.js';
import { buildApp } from './app.js';
import { baseDeps } from './testing.js';

const base = process.env['DATABASE_URL'] ?? 'postgresql://taskoid:taskoid@localhost:46354/taskoid';
const url = new URL(base);
url.pathname = '/taskoid_workspace_itest';
const pool = new pg.Pool({ connectionString: url.toString() });
const admin = new pg.Client({ connectionString: base });
const db = drizzle(pool, { schema });
const deps = baseDeps();
deps.workspaces = createWorkspaceRepository(db, createUuidV7Generator());
deps.ids = createUuidV7Generator();
deps.audit = createAuditRepository(db);
deps.clock = { nowIso: () => new Date().toISOString() };
deps.tenants = createTenantRepository(db, deps.ids);
deps.tenantAccess = createTenantAccessReader(db);
deps.tenantDomains = createTenantDomainRepository(db);
deps.auth = createAuth(db, {
  secret: 'workspace-integration-secret-at-least-32-characters', baseUrl: 'http://localhost:46317',
  baseDomain: 'localhost', secureCookies: false, rateLimitEnabled: false, trustedProxies: [],
  trustedOrigins: ['http://localhost:46317'], email: { sendMail: async () => {} },
  onUserCreated: async (user) => {
    const result = await provisionWorkspace(user, deps);
    if (!result.ok) throw new Error(result.error.message);
  },
});
deps.authPort = createAuthPort(deps.auth);
const app = buildApp(deps);
const signup = (email: string) => deps.auth.api.signUpEmail({
  body: { email, name: 'Zażółć gęślą jaźń', password: 'workspace-test-password' },
});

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
    await migrate(drizzle(pool), { migrationsFolder: 'server/drizzle' });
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

describe('US-007 personal workspace', () => {
  it('repeated seed never backfills non-demo tenants or grants', async () => {
    await pool.query("INSERT INTO tenants(id,slug,name,created_at) VALUES('non-demo','non-demo','Non demo',$1)", [new Date().toISOString()]);
    await pool.query("INSERT INTO tenant_admins(id,tenant_id,user_id,role) VALUES('non-demo-grant','non-demo','legacy-user','admin')");
    const before = await counts('non-demo');
    for (let run = 0; run < 2; run++) {
      await promisify(execFile)('pnpm', ['run', 'db:seed'], { env: { ...process.env, DATABASE_URL: url.toString(), DB_DRIVER: 'node-postgres', BETTER_AUTH_SECRET: 'workspace-integration-secret-at-least-32-characters' } });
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
    if (!me.ok) throw new Error('Missing me');
    expect((await app.request(API_ROUTES.workspace.path, { method: 'PATCH', headers, body: '{"locale":"pl"}' })).status).toBe(200);
    const audit = envelopeSchema(auditPageSchema).parse(await (await app.request(API_ROUTES.audit.path, { headers })).json());
    if (!audit.ok) throw new Error('Missing audit');
    expect(audit.data.items.find((event) => event.action === 'workspace.update')?.actorId).toBe(me.data.actor.id);
  });

  it('expand-only migration backfills legacy workspace settings, Inbox and every staff actor', async () => {
    expect(await deps.workspaces.find('legacy')).toMatchObject({ tenantId: 'legacy', slug: 'legacy', timezone: 'UTC', weekStart: 1, locale: 'en', createdAt: '2026-01-01T00:00:00.000Z' });
    expect(await deps.workspaces.findInbox('legacy')).toMatchObject({ tenantId: 'legacy', key: 'INB' });
    expect(await deps.workspaces.findActor('legacy', 'legacy-user')).toMatchObject({ kind: 'human', userId: 'legacy-user', displayName: '😀'.repeat(61) });
    expect(await counts('legacy')).toEqual([{ workspaces: 1, owners: 1, inboxes: 1, actors: 1, audit: 0 }]);
  });

  it('GET /me after sign-up returns workspace and Inbox id', async () => {
    const { workspace, headers } = await setup();
    const response = await app.request(API_ROUTES.currentMe.path, { headers });
    expect(response.status).toBe(200);
    const body = envelopeSchema(currentMeSchema).parse(await response.json());
    expect(body.ok).toBe(true);
    if (!body.ok) throw new Error('Expected me');
    expect(body.data.workspace.id).toMatch(/^wsp_/);
    expect(body.data.actor.id).toMatch(/^act_/);
    expect(body.data.inboxProjectId).toMatch(/^prj_/);
    expect(body.data.workspace.slug).toMatch(/^zazolc-gesla-jazn-/);
    expect(body.data.scopes).toEqual([]);
    expect(await counts(workspace.tenantId)).toEqual([{ workspaces: 1, owners: 1, inboxes: 1, actors: 1, audit: 3 }]);
    const audit = await pool.query('SELECT actor_id, actor_user_id, source, action FROM audit_events WHERE tenant_id = $1 ORDER BY seq', [workspace.tenantId]);
    expect(audit.rows.map((row) => row.action)).toEqual(['workspace.create', 'actor.create', 'project.create']);
    expect(audit.rows.every((row) => row.actor_id && row.actor_user_id && row.source === 'system')).toBe(true);
  });

  it('duplicate signup and concurrent provisioning cannot create a second workspace or Inbox', async () => {
    const { account, workspace } = await setup();
    await signup(account.user.email).catch(() => null);
    await Promise.all(Array.from({ length: 6 }, () => provisionWorkspace(account.user, deps)));
    expect(await counts(workspace.tenantId)).toEqual([{ workspaces: 1, owners: 1, inboxes: 1, actors: 1, audit: 3 }]);
    const user = { id: randomUUID(), name: 'Concurrent', email: 'concurrent@example.test' };
    const results = await Promise.all(Array.from({ length: 6 }, () => provisionWorkspace(user, deps)));
    expect(results.some((result) => result.ok)).toBe(true);
    expect(await counts(`personal-${user.id}`)).toEqual([{ workspaces: 1, owners: 1, inboxes: 1, actors: 1, audit: 3 }]);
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
    expect(await counts(workspace.tenantId)).toEqual([{ workspaces: 1, owners: 1, inboxes: 1, actors: 1, audit: 4 }]);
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

  it('authorized late membership provisions one human actor and attributes its audit event', async () => {
    const { account } = await setup();
    await pool.query("INSERT INTO tenants(id,slug,name,created_at) VALUES('late','late','Late','2026-01-01T00:00:00.000Z')");
    await pool.query("INSERT INTO tenant_admins(id,tenant_id,user_id,role) VALUES('late-grant','late',$1,'admin')", [account.user.id]);
    const first = await deps.workspaces.resolveHumanActor('late', { userId: account.user.id, name: 'Late Member' });
    const second = await deps.workspaces.resolveHumanActor('late', { userId: account.user.id, name: 'Late Member' });
    expect(first).toEqual(second);
    expect(first.ok && first.value.kind).toBe('human');
    expect(await counts('late')).toEqual([{ workspaces: 1, owners: 0, inboxes: 1, actors: 1, audit: 1 }]);
    const events = await pool.query('SELECT actor_id, actor_user_id, action FROM audit_events WHERE tenant_id=$1', ['late']);
    expect(events.rows).toEqual([{ actor_id: first.ok ? first.value.id : null, actor_user_id: account.user.id, action: 'actor.create' }]);
  });

  it('concurrent partial settings updates replan and audit the committed before values', async () => {
    const { workspace, headers } = await setup();
    const find = deps.workspaces.find;
    let release = () => {};
    const gate = new Promise<void>((resolve) => { release = resolve; });
    let reads = 0;
    deps.workspaces.find = async (tenantId) => {
      const result = await find(tenantId);
      if (++reads <= 2) { if (reads === 2) release(); await gate; }
      return result;
    };
    try {
      const responses = await Promise.all([{ name: 'Renamed' }, { timezone: 'Europe/Warsaw' }].map((body) => app.request(API_ROUTES.workspace.path, {
        method: 'PATCH', headers: { ...headers, 'Idempotency-Key': randomUUID() }, body: JSON.stringify(body),
      })));
      expect(responses.map((response) => response.status)).toEqual([200, 200]);
      expect(await find(workspace.tenantId)).toMatchObject({ name: 'Renamed', timezone: 'Europe/Warsaw' });
      expect(await counts(workspace.tenantId)).toEqual([{ workspaces: 1, owners: 1, inboxes: 1, actors: 1, audit: 5 }]);
    } finally { deps.workspaces.find = find; }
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

  it('additional workspace creation preserves policy and atomically provisions Inbox and owner actor', async () => {
    const { account } = await setup();
    const created = await deps.tenants.createTenantWithOwner({
      tenant: { id: 'additional', slug: 'additional', name: 'Additional', createdAt: new Date().toISOString() },
      ownerGrant: { id: 'additional-owner', userId: account.user.id },
    });
    expect(created.id).toBe('additional');
    expect(await counts(created.id)).toEqual([{ workspaces: 1, owners: 1, inboxes: 1, actors: 1, audit: 3 }]);
    await deps.tenants.deleteTenant(created.id);
    expect(await counts(created.id)).toEqual([{ workspaces: 0, owners: 0, inboxes: 0, actors: 0, audit: 0 }]);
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
