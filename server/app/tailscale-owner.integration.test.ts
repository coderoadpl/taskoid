import { randomUUID } from 'node:crypto';
import { request, type IncomingHttpHeaders } from 'node:http';
import { serve, type ServerType } from '@hono/node-server';
import { drizzle } from 'drizzle-orm/node-postgres';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { API_PATHS, API_ROUTES, auditPageSchema, envelopeSchema } from '@taskoid/contract';
import { encodePublicId } from '@taskoid/domain';
import * as schema from '#adapters/db/schema.js';
import { actors, projects, tenantAdmins, tenantDomains, tenants, user } from '#adapters/db/schema.js';
import { buildApp } from './app.js';
import { createDeps } from './composition.js';
import { parseEnv } from './env.js';
import { nativePublicFetch } from './native-ingress.js';

const database = `taskoid_tail_itest_${randomUUID().replaceAll('-', '')}`;
const base = new URL(process.env.DATABASE_URL ?? 'postgresql://taskoid:taskoid@127.0.0.1:46354/taskoid');
if (!['127.0.0.1', 'localhost', '[::1]'].includes(base.hostname) || base.searchParams.has('host')) {
  throw new Error('Tailscale integration requires a localhost database');
}
const admin = new pg.Client({ connectionString: base.href });
base.pathname = `/${database}`;
const pool = new pg.Pool({ connectionString: base.href });
const db = drizzle(pool, { schema });
const hostname = 'service.example-tailnet.ts.net';
const host = `${hostname}:10443`;
const origin = `https://${host}`;
const login = 'fixture@example.test';
const userId = 'owner-fixture';
const tenantId = 'workspace-fixture';
const otherTenantId = 'other-fixture';
const workspaceId = '019b0000-0000-7000-8000-000000000022';
const humanActorId = '019b0000-0000-7000-8000-000000000011';
const agentKinds = ['claude-code', 'codex', 't3-code', 'antigravity'] as const;
const actorKinds = ['human', ...agentKinds] as const;
const agentHost = (kind: string) => `fixture-${kind}`;
let port = 0;
let server: ServerType | undefined;
let databaseCreated = false;

beforeAll(async () => {
  await admin.connect();
  await admin.query(`CREATE DATABASE ${database}`);
  databaseCreated = true;
  await migrate(db, { migrationsFolder: 'server/drizzle' });
  await db.insert(user).values({ id: userId, email: 'account@example.test', name: 'Owner', emailVerified: true });
  await db.insert(tenants).values([
    { id: tenantId, slug: tenantId, name: 'Owner Workspace', publicId: workspaceId, createdAt: new Date().toISOString() },
    { id: otherTenantId, slug: otherTenantId, name: 'Other Workspace', createdAt: new Date().toISOString() },
  ]);
  await db.insert(tenantAdmins).values([
    { id: 'grant-owner', tenantId, userId, role: 'owner' },
    { id: 'grant-other', tenantId: otherTenantId, userId, role: 'owner' },
  ]);
  await db.insert(actors).values({ id: humanActorId, tenantId, kind: 'human', userId, displayName: 'Owner' });
  await db.insert(projects).values([
    { id: randomUUID(), tenantId, key: 'OWNER', name: 'Owner project' },
    { id: randomUUID(), tenantId: otherTenantId, key: 'OTHER', name: 'Other project' },
  ]);
  const provision = (kind: string, hostLabel: string, tenant = tenantId) => pool.query(`INSERT INTO actors
      (id, tenant_id, kind, display_name, agent_kind, host_label)
      VALUES (taskoid_uuid_v7(), $1, 'agent', $2, $2, $3)
      ON CONFLICT (tenant_id, agent_kind, host_label) WHERE kind = 'agent' DO NOTHING`, [tenant, kind, hostLabel]);
  for (const kind of agentKinds) {
    const outcomes = await Promise.all([provision(kind, agentHost(kind)), provision(kind, agentHost(kind))]);
    expect(outcomes.map((item) => item.rowCount).sort()).toEqual([0, 1]);
  }
  await provision('codex', 'only-other-tenant', otherTenantId);

  const env = parseEnv({
    APP_BASE_URL: origin, TASKOID_AUTH_MODE: 'tailscale-single-owner', TASKOID_TAILSCALE_OWNER_LOGIN: login,
    TASKOID_TAILSCALE_OWNER_USER_ID: userId, TASKOID_TAILSCALE_WORKSPACE_ID: encodePublicId('wsp', workspaceId) ?? undefined,
  });
  if (!env.success) throw env.error;
  const deps = createDeps({ ...env.data, APP_BASE_URL: origin }, { db });
  const fetch = nativePublicFetch(buildApp(deps).fetch, true);
  await new Promise<void>((resolve, reject) => {
    server = serve({ hostname: '127.0.0.1', port: 0, fetch }, (address) => {
      port = address.port;
      resolve();
    });
    server.once('error', reject);
  });
}, 30_000);

afterAll(async () => {
  if (server) {
    await new Promise<void>((resolve, reject) => {
      server?.close((error) => error ? reject(error) : resolve());
    });
  }
  await pool.end();
  if (databaseCreated) await admin.query(`DROP DATABASE ${database}`);
  await admin.end();
});

const send = (path: string, headers: Record<string, string> = {}, body?: Record<string, string>) => new Promise<{
  status: number | undefined;
  body: unknown;
  headers: IncomingHttpHeaders;
}>((resolve, reject) => {
  const json = body === undefined ? undefined : JSON.stringify(body);
  const req = request({ hostname: '127.0.0.1', port, path, method: body === undefined ? 'GET' : 'POST', headers: {
    Host: host, 'Tailscale-User-Login': login,
    ...(json === undefined ? {} : { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(json) }), ...headers,
  } }, (response) => {
    let data = '';
    response.setEncoding('utf8');
    response.on('data', (text: string) => { data += text; });
    response.on('error', reject);
    response.on('end', () => {
      try { resolve({ status: response.statusCode, body: JSON.parse(data), headers: response.headers }); }
      catch (error) { reject(error); }
    });
  });
  req.on('error', reject);
  req.end(json);
});

const attribution = (kind: string, hostname = agentHost(kind)) => ({
  'Taskoid-Actor': kind, 'Taskoid-Host': hostname, 'Taskoid-Session': `session-${kind}`, 'Taskoid-Source': 'cli',
});

describe('Tailscale owner API across the native listener and Postgres', () => {
  it('reads Overview for the pinned workspace only', async () => {
    const response = await send(API_ROUTES.overview.path);
    expect(response.status).toBe(200);
    const result = envelopeSchema(API_ROUTES.overview.contract.output).parse(response.body);
    if (!result.ok) throw new Error('Expected Overview');
    expect(result.data.projects.map(({ key }) => key).sort()).toEqual(['INB', 'OWNER']);
    expect(response.headers['set-cookie']).toBeUndefined();
  });

  it('records all five kinds, persisted actor ids, the owner user id, and exact host and session', async () => {
    for (const kind of actorKinds) {
      const created = await send(API_PATHS.labelCreate, { ...attribution(kind), origin, 'sec-fetch-site': 'same-origin' }, { name: `Label ${kind}` });
      expect(created.status).toBe(200);
      expect(created.headers['set-cookie']).toBeUndefined();
    }
    const events = await send(API_PATHS.audit);
    expect(events.status).toBe(200);
    const result = envelopeSchema(auditPageSchema).parse(events.body);
    if (!result.ok) throw new Error('Expected audit events');
    const stored = z.array(z.object({ id: z.uuid(), actor: z.enum(actorKinds), userId: z.string(), host: z.string(), session: z.string() })).parse(
      (await pool.query(`SELECT a.id, COALESCE(a.agent_kind, a.kind) AS actor,
        e.actor_user_id AS "userId", e.host, e.session_id AS session
        FROM audit_events e JOIN actors a ON a.id = e.actor_id AND a.tenant_id = e.tenant_id
        WHERE e.tenant_id=$1 AND e.action='label.create' ORDER BY e.seq`, [tenantId])).rows,
    );
    expect(stored.map(({ actor, userId: recordedUser, host: recordedHost, session }) => ({ actor, recordedUser, recordedHost, session }))).toEqual(
      actorKinds.map((actor) => ({ actor, recordedUser: userId, recordedHost: agentHost(actor), session: `session-${actor}` })),
    );
    expect(stored[0]?.id).toBe(humanActorId);
    expect(result.data.items).toMatchObject(stored.map((row) => ({
      actorId: encodePublicId('act', row.id), actorUserId: userId, host: row.host, sessionId: row.session, source: 'cli',
    })));
  });

  it('fails closed on mismatched scoping or revocation and leaves dry runs side-effect free', async () => {
    const mutation = { name: 'Would not persist' };
    const dryRun = `${API_PATHS.labelCreate}?dryRun=true`;
    expect((await send(dryRun, attribution('codex', 'only-other-tenant'), mutation)).status).toBe(403);
    expect((await send(dryRun, attribution('antigravity', 'Fixture-Antigravity'), mutation)).status).toBe(403);
    expect((await send(dryRun, attribution('antigravity'), mutation)).status).toBe(200);
    expect((await send(API_PATHS.me, { 'x-tenant': otherTenantId })).status).toBe(403);
    await pool.query("UPDATE actors SET disabled_at=now() WHERE tenant_id=$1 AND agent_kind='codex'", [tenantId]);
    expect((await send(API_PATHS.labelCreate, attribution('codex'), mutation)).status).toBe(403);
    await pool.query("UPDATE tenant_admins SET role='admin' WHERE id='grant-owner'");
    expect((await send(API_PATHS.me)).status).toBe(403);
    await pool.query("UPDATE tenant_admins SET role='owner' WHERE id='grant-owner'");
    await pool.query("UPDATE actors SET disabled_at=now() WHERE id=$1", [humanActorId]);
    expect((await send(API_PATHS.me)).status).toBe(403);
    await pool.query("UPDATE actors SET disabled_at=NULL WHERE id=$1", [humanActorId]);
    await db.insert(tenantDomains).values({ id: 'wrong-host', tenantId: otherTenantId, domain: hostname, kind: 'custom', verified: true });
    expect((await send(API_PATHS.me)).status).toBe(403);
    expect((await send(API_PATHS.healthLive, { 'Tailscale-User-Login': '' })).status).toBe(200);
    const contents = z.object({ actors: z.number(), labels: z.number(), audit: z.number() }).parse((await pool.query(`SELECT
      (SELECT count(*)::int FROM actors WHERE tenant_id=$1) AS actors,
      (SELECT count(*)::int FROM labels WHERE tenant_id=$1 AND name=$2) AS labels,
      (SELECT count(*)::int FROM audit_events WHERE tenant_id=$1 AND changes::text LIKE '%' || $2 || '%') AS audit`, [tenantId, mutation.name])).rows[0]);
    expect(contents).toEqual({ actors: 5, labels: 0, audit: 0 });
  });
});
