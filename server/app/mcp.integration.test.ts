import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmdirSync } from 'node:fs';
import { createServer, request } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { serve, type ServerType } from '@hono/node-server';
import { drizzle } from 'drizzle-orm/node-postgres';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { encodePublicId } from '@taskoid/domain';
import * as schema from '#adapters/db/schema.js';
import { actors, projects, tenantAdmins, tenants, user } from '#adapters/db/schema.js';
import { buildApp } from './app.js';
import { createDeps } from './composition.js';
import { parseEnv } from './env.js';
import { MCP_PATH } from './mcp-path.js';
import { trustedProxyMatcher } from './auth-network.js';
import { nativePublicFetch } from './native-ingress.js';

const database = `taskoid_mcp_itest_${randomUUID().replaceAll('-', '')}`;
const base = new URL(process.env.DATABASE_URL ?? 'postgresql://taskoid:taskoid@127.0.0.1:46354/taskoid');
if (!['127.0.0.1', 'localhost', '[::1]'].includes(base.hostname) || base.searchParams.has('host')) {
  throw new Error('MCP integration requires a localhost database');
}
const admin = new pg.Client({ connectionString: base.href });
base.pathname = `/${database}`;
const pool = new pg.Pool({ connectionString: base.href });
const db = drizzle(pool, { schema });
const host = 'service.example-tailnet.ts.net:10443';
const origin = `https://${host}`;
const login = 'fixture@example.test';
const userId = 'owner-fixture';
const tenantId = 'workspace-fixture';
const workspaceId = '019b0000-0000-7000-8000-000000000032';
const taggedAddress = '100.100.1.3';
const taggedHost = 'fixture-codex';
let port = 0;
let server: ServerType | undefined;
let databaseCreated = false;
let localApiDir: string | undefined;

beforeAll(async () => {
  await admin.connect();
  await admin.query(`CREATE DATABASE ${database}`);
  databaseCreated = true;
  await migrate(db, { migrationsFolder: 'server/drizzle' });
  await db.insert(user).values({ id: userId, email: 'account@example.test', name: 'Owner', emailVerified: true });
  await db.insert(tenants).values({ id: tenantId, slug: tenantId, name: 'Owner Workspace', publicId: workspaceId, createdAt: new Date().toISOString() });
  await db.insert(tenantAdmins).values({ id: 'grant-owner', tenantId, userId, role: 'owner' });
  await db.insert(actors).values({ id: randomUUID(), tenantId, kind: 'human', userId, displayName: 'Owner' });
  await db.insert(projects).values({ id: randomUUID(), tenantId, key: 'OWNER', name: 'Owner project' });
  await pool.query(`INSERT INTO actors (id, tenant_id, kind, display_name, agent_kind, host_label)
    VALUES (taskoid_uuid_v7(), $1, 'agent', 'codex', 'codex', $2)`, [tenantId, taggedHost]);

  localApiDir = mkdtempSync(join(tmpdir(), 'tm-'));
  const env = parseEnv({
    APP_BASE_URL: origin, TASKOID_AUTH_MODE: 'tailscale-single-owner', TASKOID_TAILSCALE_OWNER_LOGIN: login,
    TASKOID_TAILSCALE_OWNER_USER_ID: userId, TASKOID_TAILSCALE_WORKSPACE_ID: encodePublicId('wsp', workspaceId) ?? undefined,
    TASKOID_TAILSCALE_TAGGED_AGENTS: `tag:fixture-codex=${taggedHost}`, TASKOID_TAILSCALE_LOCALAPI_SOCKET: join(localApiDir, 'w'),
  });
  if (!env.success) throw env.error;
  const deps = createDeps({ ...env.data, APP_BASE_URL: origin }, { db });
  const fetch = nativePublicFetch(buildApp(deps).fetch, true, trustedProxyMatcher(env.data.AUTH_TRUSTED_PROXIES));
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
  if (localApiDir !== undefined) rmdirSync(localApiDir);
  await pool.end();
  if (databaseCreated) await admin.query(`DROP DATABASE ${database}`);
  await admin.end();
});

const callResultSchema = z.object({
  result: z.looseObject({
    isError: z.boolean().optional(),
    structuredContent: z.looseObject({ ok: z.boolean(), error: z.looseObject({ code: z.string() }).optional() }),
  }),
});

let nextId = 1;
const callTool = (name: string, args: Record<string, unknown>, headers: Record<string, string>, { omitLogin = false } = {}) =>
  new Promise<{ status: number | undefined; body: unknown }>((resolve, reject) => {
    const json = JSON.stringify({ jsonrpc: '2.0', id: nextId++, method: 'tools/call', params: { name, arguments: args } });
    const req = request({ hostname: '127.0.0.1', port, path: MCP_PATH, method: 'POST', headers: {
      Host: host, ...(omitLogin ? {} : { 'Tailscale-User-Login': login }),
      'Content-Type': 'application/json', Accept: 'application/json', 'Content-Length': Buffer.byteLength(json), ...headers,
    } }, (response) => {
      let data = '';
      response.setEncoding('utf8');
      response.on('data', (text: string) => { data += text; });
      response.on('error', reject);
      response.on('end', () => {
        try { resolve({ status: response.statusCode, body: JSON.parse(data) }); }
        catch (error) { reject(error); }
      });
    });
    req.on('error', reject);
    req.end(json);
  });

const structured = (body: unknown) => callResultSchema.parse(body).result.structuredContent;

const persisted = async (title: string) => z.object({ tasks: z.number(), audit: z.number() }).parse((await pool.query(`SELECT
  (SELECT count(*)::int FROM tasks WHERE tenant_id=$1 AND title=$2) AS tasks,
  (SELECT count(*)::int FROM audit_events WHERE tenant_id=$1 AND action='task.create' AND changes::text LIKE '%' || $2 || '%') AS audit`,
[tenantId, title])).rows[0]);

const agentAttribution = { 'Taskoid-Actor': 'codex', 'Taskoid-Host': taggedHost, 'Taskoid-Session': 'mcp-codex/session' };

describe('MCP over HTTP against Postgres', () => {
  it('applies a retried create_tasks command once: one task and one audit event', async () => {
    const title = `Retried MCP task ${randomUUID()}`;
    const args = { commandId: `mcp-retry-${randomUUID()}`, items: [{ clientItemId: 'one', title }] };
    const first = await callTool('create_tasks', args, agentAttribution);
    expect(first.status, JSON.stringify(first.body)).toBe(200);
    expect(structured(first.body)).toMatchObject({ ok: true });
    const retry = await callTool('create_tasks', args, agentAttribution);
    expect(retry.status, JSON.stringify(retry.body)).toBe(200);
    expect(structured(retry.body)).toMatchObject({ ok: true });
    expect(await persisted(title)).toEqual({ tasks: 1, audit: 1 });
    const source = z.object({ source: z.string(), host: z.string().nullable() }).parse((await pool.query(
      "SELECT source, host FROM audit_events WHERE tenant_id=$1 AND action='task.create' AND changes::text LIKE '%' || $2 || '%'", [tenantId, title],
    )).rows[0]);
    expect(source).toEqual({ source: 'mcp', host: taggedHost });
  });

  it('allows a tagged-host agent write through LocalAPI identity', async () => {
    if (localApiDir === undefined) throw new Error('Expected LocalAPI fixture directory');
    const socketPath = join(localApiDir, 'w');
    const localApi = createServer((_incoming, outgoing) => {
      outgoing.end(JSON.stringify({
        Node: { Name: 'not-the-audit-label.example-tailnet.ts.net.', Tags: ['tag:fixture-codex'], StableID: 'nFixture' },
        UserProfile: { LoginName: 'tagged-devices' },
      }));
    });
    const title = `Tagged MCP task ${randomUUID()}`;
    try {
      await new Promise<void>((resolve, reject) => {
        localApi.once('error', reject);
        localApi.listen(socketPath, resolve);
      });
      const created = await callTool(
        'create_tasks',
        { commandId: `mcp-tagged-${randomUUID()}`, items: [{ clientItemId: 'one', title }] },
        { 'X-Forwarded-For': taggedAddress, 'Taskoid-Actor': 'codex', 'Taskoid-Session': 'tagged-codex/session' },
        { omitLogin: true },
      );
      expect(created.status, JSON.stringify(created.body)).toBe(200);
      expect(structured(created.body)).toMatchObject({ ok: true });
    } finally {
      if (localApi.listening) await new Promise<void>((resolve, reject) => localApi.close((error) => error ? reject(error) : resolve()));
    }
    expect(await persisted(title)).toEqual({ tasks: 1, audit: 1 });
  });

  it('denies a write with invalid attribution and persists nothing', async () => {
    const title = `Denied MCP task ${randomUUID()}`;
    const denied = await callTool(
      'create_tasks',
      { commandId: `mcp-denied-${randomUUID()}`, items: [{ clientItemId: 'one', title }] },
      { ...agentAttribution, 'Taskoid-Host': 'Fixture-Codex' },
    );
    expect(denied.status, JSON.stringify(denied.body)).toBe(200);
    expect(callResultSchema.parse(denied.body).result).toMatchObject({ isError: true, structuredContent: { ok: false, error: { code: 'forbidden' } } });
    expect(await persisted(title)).toEqual({ tasks: 0, audit: 0 });
  });
});
