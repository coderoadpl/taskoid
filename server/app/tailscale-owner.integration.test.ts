import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, rmdirSync, writeFileSync } from 'node:fs';
import { createServer, request, type IncomingHttpHeaders } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { serve, type ServerType } from '@hono/node-server';
import { drizzle } from 'drizzle-orm/node-postgres';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { API_PATHS, API_ROUTES, auditPageSchema, currentMeSchema, envelopeSchema, problemSchema } from '@taskoid/contract';
import { encodePublicId } from '@taskoid/domain';
import * as schema from '#adapters/db/schema.js';
import { actors, projects, tenantAdmins, tenantDomains, tenants, user } from '#adapters/db/schema.js';
import { buildCliBundle } from '../../scripts/cli-binary.js';
import { integrationTimeout } from '../../scripts/runner-speed.js';
import { run } from '../../scripts/smoke-cli.js';
import { buildApp } from './app.js';
import { createDeps } from './composition.js';
import { parseEnv } from './env.js';
import { trustedProxyMatcher } from './auth-network.js';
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
const taggedAddress = '100.100.1.2';
const taggedHost = agentHost('codex');
let port = 0;
let server: ServerType | undefined;
let databaseCreated = false;
let localApiDir: string | undefined;
let bundleDir: string | undefined;
let cliBundle = '';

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

  localApiDir = mkdtempSync(join(tmpdir(), 'to-'));
  const env = parseEnv({
    APP_BASE_URL: origin, TASKOID_AUTH_MODE: 'tailscale-single-owner', TASKOID_TAILSCALE_OWNER_LOGIN: login,
    TASKOID_TAILSCALE_OWNER_USER_ID: userId, TASKOID_TAILSCALE_WORKSPACE_ID: encodePublicId('wsp', workspaceId) ?? undefined,
    TASKOID_TAILSCALE_TAGGED_AGENTS: `tag:fixture-codex=${taggedHost}`, TASKOID_TAILSCALE_LOCALAPI_SOCKET: join(localApiDir, 'w'),
  });
  if (!env.success) throw env.error;
  const deps = createDeps({ ...env.data, APP_BASE_URL: origin }, { db });
  const fetch = nativePublicFetch(buildApp(deps).fetch, true, trustedProxyMatcher(env.data.AUTH_TRUSTED_PROXIES));
  bundleDir = mkdtempSync(join(tmpdir(), 'taskoid-tail-bundle-'));
  cliBundle = await buildCliBundle(join(bundleDir, 'taskoid.cjs'));
  await new Promise<void>((resolve, reject) => {
    server = serve({ hostname: '127.0.0.1', port: 0, fetch }, (address) => {
      port = address.port;
      resolve();
    });
    server.once('error', reject);
  });
}, integrationTimeout(30_000));

afterAll(async () => {
  if (server) {
    await new Promise<void>((resolve, reject) => {
      server?.close((error) => error ? reject(error) : resolve());
    });
  }
  if (bundleDir !== undefined) rmSync(bundleDir, { recursive: true, force: true });
  if (localApiDir !== undefined) rmdirSync(localApiDir);
  await pool.end();
  if (databaseCreated) await admin.query(`DROP DATABASE ${database}`);
  await admin.end();
});

const send = (path: string, headers: Record<string, string> = {}, body?: Record<string, string>, { omitLogin = false } = {}) => new Promise<{
  status: number | undefined;
  body: unknown;
  headers: IncomingHttpHeaders;
}>((resolve, reject) => {
  const json = body === undefined ? undefined : JSON.stringify(body);
  const req = request({ hostname: '127.0.0.1', port, path, method: body === undefined ? 'GET' : 'POST', headers: {
    Host: host, ...(omitLogin ? {} : { 'Tailscale-User-Login': login }),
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

  it('records every human and agent write from the real no-login CLI', async () => {
    const home = mkdtempSync(join(tmpdir(), 'taskoid-native-cli-'));
    const cliHost = agentHost('claude-code');
    const seen: IncomingHttpHeaders[] = [];
    const proxy = createServer((incoming, outgoing) => {
      seen.push(incoming.headers);
      const upstream = request({
        hostname: '127.0.0.1', port, path: incoming.url, method: incoming.method,
        headers: { ...incoming.headers, host, 'Tailscale-User-Login': login },
      }, (response) => {
        outgoing.writeHead(response.statusCode ?? 502, response.headers);
        response.pipe(outgoing);
      });
      upstream.on('error', () => { outgoing.writeHead(502).end(); });
      incoming.pipe(upstream);
    });
    try {
      const proxyPort = await new Promise<number>((resolve, reject) => {
        proxy.once('error', reject);
        proxy.listen(0, '127.0.0.1', () => {
          const address = proxy.address();
          if (address && typeof address !== 'string') resolve(address.port);
          else reject(new Error('No TCP address for the Serve fixture'));
        });
      });
      const endpoint = `http://127.0.0.1:${String(proxyPort)}`;
      const hostnameFixture = join(home, 'hostname.cjs');
      writeFileSync(hostnameFixture, `require("node:os").hostname = () => ${JSON.stringify(cliHost)};`);
      const configDir = join(home, '.config', 'taskoid');
      mkdirSync(configDir, { recursive: true });
      writeFileSync(join(configDir, 'config.json'), JSON.stringify({
        version: 2, currentOrigin: endpoint, profiles: { [endpoint]: { token: 'unused-fixture-token', tenant: null } },
      }));
      const cli = (args: string[], env: NodeJS.ProcessEnv = {}) => run(
        process.execPath, ['--require', hostnameFixture, cliBundle, '--json', ...args],
        { HOME: home, TASKOID_ORIGIN: undefined, TASKOID_API_URL: undefined, TASKOID_WORKSPACE: undefined,
          TASKOID_TENANT: undefined, TASKOID_ACTOR: undefined, TASKOID_SESSION: undefined, ...env }, home, integrationTimeout(15_000),
      );
      const selected = await cli(['origin', 'use', endpoint, '--auth-mode', 'tailscale-single-owner']);
      expect(selected.code, selected.stdout + selected.stderr).toBe(0);
      expect(seen).toHaveLength(0);
      const read = await cli(['me']);
      expect(read.code, read.stdout + read.stderr).toBe(0);
      expect(seen).toHaveLength(1);
      expect(seen[0]).not.toHaveProperty('taskoid-actor');
      expect(seen[0]).not.toHaveProperty('taskoid-session');

      const before = z.object({ seq: z.string() }).parse((await pool.query(
        'SELECT COALESCE(max(seq), 0)::text AS seq FROM audit_events WHERE tenant_id=$1', [tenantId],
      )).rows[0]);
      const incomplete = await cli(['--actor', 'human', 'label', 'create', 'No session']);
      expect(incomplete.code, incomplete.stdout + incomplete.stderr).toBe(2);
      expect(problemSchema.parse(JSON.parse(incomplete.stdout))).toMatchObject({
        code: 'validation', detail: expect.stringContaining('missing or invalid: session'),
      });
      expect(seen).toHaveLength(1);

      const humanSession = 'CLI/Human+fixture';
      const agentSession = 'CLI/Agent@fixture';
      const human = await cli(['--actor', 'human', '--session', humanSession, 'label', 'create', 'CLI human']);
      expect(human.code, human.stdout + human.stderr).toBe(0);
      const agent = await cli(['label', 'create', 'CLI agent'], { TASKOID_ACTOR: 'claude-code', TASKOID_SESSION: agentSession });
      expect(agent.code, agent.stdout + agent.stderr).toBe(0);
      expect(seen).toHaveLength(3);
      for (const headers of seen) {
        expect(headers).not.toHaveProperty('authorization');
        expect(headers).not.toHaveProperty('tailscale-user-login');
      }

      const recorded = (await pool.query(`SELECT e.action, COALESCE(a.agent_kind, a.kind) AS actor,
        e.actor_user_id AS "userId", e.host, e.session_id AS session, e.source
        FROM audit_events e LEFT JOIN actors a ON a.id = e.actor_id AND a.tenant_id = e.tenant_id
        WHERE e.tenant_id=$1 AND e.seq > $2 ORDER BY e.seq`, [tenantId, before.seq])).rows;
      expect(recorded).toEqual([
        { action: 'label.create', actor: 'human', userId, host: cliHost, session: humanSession, source: 'cli' },
        { action: 'label.create', actor: 'claude-code', userId, host: cliHost, session: agentSession, source: 'cli' },
      ]);
    } finally {
      if (proxy.listening) await new Promise<void>((resolve, reject) => proxy.close((error) => error ? reject(error) : resolve()));
      rmSync(home, { recursive: true, force: true });
    }
  }, integrationTimeout(20_000));

  it('records a tagged write through LocalAPI and denies human claims and daemon loss without new audit rows', async () => {
    if (localApiDir === undefined) throw new Error('Expected LocalAPI fixture directory');
    const socketPath = join(localApiDir, 'w');
    const lookups: (string | undefined)[] = [];
    const localApi = createServer((incoming, outgoing) => {
      lookups.push(incoming.url);
      outgoing.end(JSON.stringify({
        Node: { Name: 'not-the-audit-label.example-tailnet.ts.net.', Tags: ['tag:fixture-codex'], StableID: 'nFixture' },
        UserProfile: { LoginName: 'tagged-devices' },
      }));
    });
    const tagged = { 'X-Forwarded-For': taggedAddress };
    const sessionId = 'tagged-codex/session';
    const headers = { ...tagged, 'Taskoid-Actor': 'codex', 'Taskoid-Session': sessionId, 'Taskoid-Source': 'cli' };
    const noLogin = { omitLogin: true };
    const readAudit = async (viaTag: boolean) => {
      const response = await send(API_PATHS.audit, viaTag ? tagged : {}, undefined, viaTag ? noLogin : {});
      expect(response.status).toBe(200);
      const result = envelopeSchema(auditPageSchema).parse(response.body);
      if (!result.ok) throw new Error('Expected audit events');
      return result.data.items;
    };
    const before = await readAudit(false);
    let written: Awaited<ReturnType<typeof readAudit>>;
    try {
      await new Promise<void>((resolve, reject) => {
        localApi.once('error', reject);
        localApi.listen(socketPath, resolve);
      });
      const me = await send(API_PATHS.currentMe, tagged, undefined, noLogin);
      expect(me.status, JSON.stringify(me.body)).toBe(200);
      expect(envelopeSchema(currentMeSchema).parse(me.body)).toMatchObject({ ok: true, data: { actor: null } });
      const created = await send(API_PATHS.tasks, headers, { title: 'Tagged task' }, noLogin);
      expect(created.status, JSON.stringify(created.body)).toBe(200);
      const { id: actorId } = z.object({ id: z.uuid() }).parse((await pool.query(
        'SELECT id FROM actors WHERE tenant_id=$1 AND agent_kind=$2 AND host_label=$3', [tenantId, 'codex', taggedHost],
      )).rows[0]);
      written = await readAudit(true);
      expect(written).toHaveLength(before.length + 1);
      expect(written.at(-1)).toMatchObject({
        action: 'task.create', actorId: encodePublicId('act', actorId), actorUserId: userId, host: taggedHost, sessionId, source: 'cli',
      });
      const denied = await send(API_PATHS.tasks, { ...headers, 'Taskoid-Actor': 'human' }, { title: 'Not human' }, noLogin);
      expect(denied.status).toBe(403);
      expect(problemSchema.parse(denied.body)).toMatchObject({ code: 'forbidden', detail: 'Human writes require an owner device' });
      expect(lookups).toEqual(Array<string>(4).fill(`/localapi/v0/whois?addr=${taggedAddress}`));
      expect(await readAudit(false)).toEqual(written);
    } finally {
      if (localApi.listening) await new Promise<void>((resolve, reject) => localApi.close((error) => error ? reject(error) : resolve()));
    }
    const unavailable = await send(API_PATHS.tasks, headers, { title: 'Daemon offline' }, noLogin);
    expect(unavailable.status).toBe(503);
    expect(problemSchema.parse(unavailable.body)).toMatchObject({
      code: 'unavailable', detail: 'Tailnet identity is unavailable', details: { reason: 'tailnet_identity_unavailable' },
    });
    expect(await readAudit(false)).toEqual(written);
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
