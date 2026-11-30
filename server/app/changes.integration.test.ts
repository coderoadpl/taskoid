import { randomUUID } from 'node:crypto';
import { drizzle } from 'drizzle-orm/node-postgres';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { API_PATHS, changesPageSchema, commentWriteResultSchema, envelopeSchema, taskCreateOutputSchema } from '@taskoid/contract';
import { encodePublicId } from '@taskoid/domain';
import { createAuditRepository } from '#adapters/db/audit-repository.js';
import { createChangeFeed } from '#adapters/db/change-feed-repository.js';
import { createCommentRepository } from '#adapters/db/comments-repository.js';
import { createProjectCatalog } from '#adapters/db/projects-repository.js';
import { createTenantAccessReader, createTenantDomainRepository, createTenantRepository } from '#adapters/db/repositories.js';
import * as schema from '#adapters/db/schema.js';
import { createTaskRepository } from '#adapters/db/tasks-repository.js';
import { createUuidV7Generator } from '#adapters/db/uuid-v7.js';
import { createWorkspaceRepository } from '#adapters/db/workspace-repository.js';
import { buildApp } from './app.js';
import { baseDeps } from './testing.js';

const base = process.env['DATABASE_URL'] ?? 'postgresql://taskoid:taskoid@localhost:46354/taskoid';
const url = new URL(base);
const dbName = 'taskoid_changes_itest';
url.pathname = '/' + dbName;
const admin = new pg.Client({ connectionString: base });
const pool = new pg.Pool({ connectionString: url.toString() });
const db = drizzle(pool, { schema });
const tenant = 'changes-main';
const other = 'changes-other';
const owner = '019b0000-0000-7000-8000-0000000d0001';
const foreignOwner = '019b0000-0000-7000-8000-0000000d0002';
const agent = '019b0000-0000-7000-8000-0000000d0003';
const deps = { ...baseDeps(), ids: createUuidV7Generator(), catalog: createProjectCatalog(db), tasks: createTaskRepository(db), comments: createCommentRepository(db),
  workspaces: createWorkspaceRepository(db), audit: createAuditRepository(db), changes: createChangeFeed(db),
  liveStream: { pollMs: 20, heartbeatMs: 60_000, retryMs: 3000, maxPerIdentity: 6, recheckMs: 0, maxQueuedBytes: 1024 * 1024 },
  tenants: createTenantRepository(db), tenantAccess: createTenantAccessReader(db), tenantDomains: createTenantDomainRepository(db),
  authPort: { getAuthenticatedUser: async (headers: Headers) => {
    const userId = headers.get('x-test-user');
    return userId === null ? null : { userId, email: `${userId}@example.test`, name: userId, emailVerified: true, sessionId: 'changes-test-session' };
  } }, clock: { nowIso: () => new Date().toISOString() } };
const app = buildApp(deps);
const send = (route: string, method = 'GET', body?: unknown, extra: Record<string, string> = {}, signal?: AbortSignal) => app.request(route, {
  method, headers: { 'x-tenant': tenant, 'x-test-user': 'owner', 'content-type': 'application/json', ...extra },
  ...(body === undefined ? {} : { body: JSON.stringify(body) }), ...(signal === undefined ? {} : { signal }),
});
const success = async <T>(res: Response, parser: { parse(raw: unknown): { ok: true; data: T } | { ok: false } }) => {
  const raw: unknown = await res.json();
  expect(res.status, JSON.stringify(raw)).toBe(200);
  const parsed = parser.parse(raw);
  if (!parsed.ok) throw new Error('Expected success');
  return parsed.data;
};
const createTask = async (title: string, extra: Record<string, string> = {}) => (await success(
  await send(API_PATHS.tasks, 'POST', { title }, extra), envelopeSchema(taskCreateOutputSchema))).task;
const changes = async (query = '', extra: Record<string, string> = {}) =>
  success(await send(API_PATHS.changes + query, 'GET', undefined, extra), envelopeSchema(changesPageSchema));

const insertAgentEvent = async (entityId: string) => {
  const counter = await pool.query<{ seq: string }>('UPDATE audit_counters SET seq = seq + 1 WHERE tenant_id = $1 RETURNING seq::text AS seq', [tenant]);
  const seq = counter.rows[0]?.seq;
  if (seq === undefined) throw new Error('Missing audit counter');
  await pool.query(`INSERT INTO audit_events(id,tenant_id,seq,at,actor_user_id,actor_id,source,request_id,entity_type,entity_id,action,changes)
    VALUES($1,$2,$3,now(),'agent:claude',$4,'mcp',$5,'task',$6,'task.update','{}'::jsonb)`, [randomUUID(), tenant, seq, agent, randomUUID(), entityId]);
  return seq;
};

const sse = (response: Response) => {
  const body = response.body;
  if (body === null) throw new Error('stream has no body');
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let text = '';
  const until = async (predicate: (text: string) => boolean) => {
    while (!predicate(text)) {
      const chunk = await reader.read();
      if (chunk.done) return false;
      text += decoder.decode(chunk.value);
    }
    return true;
  };
  return { until, text: () => text };
};

beforeAll(async () => {
  await admin.connect();
  await admin.query(`DROP DATABASE IF EXISTS ${dbName} WITH (FORCE)`);
  await admin.query(`CREATE DATABASE ${dbName}`);
  await migrate(db, { migrationsFolder: 'server/drizzle' });
}, 30_000);
beforeEach(async () => {
  await pool.query('DELETE FROM tenants');
  for (const id of [tenant, other]) await pool.query("INSERT INTO tenants(id,slug,name,created_at) VALUES($1,$1,'Change tests',now())", [id]);
  for (const [actorId, id] of [[owner, tenant], [foreignOwner, other]] as const) {
    await pool.query("INSERT INTO actors(id,tenant_id,kind,display_name,user_id) VALUES($1,$2,'human','owner','owner')", [actorId, id]);
    await pool.query("INSERT INTO tenant_admins(id,tenant_id,user_id,role) VALUES($1 || '-owner',$1,'owner','owner')", [id]);
  }
  await pool.query("INSERT INTO actors(id,tenant_id,kind,display_name,agent_kind,host_label,color) VALUES($1,$2,'agent','Claude','claude-code','dev-box','amber')", [agent, tenant]);
});
afterAll(async () => { await pool.end(); await admin.query(`DROP DATABASE IF EXISTS ${dbName}`); await admin.end(); });

describe('the change feed with Postgres', () => {
  it('pages one workspace in sequence order, resolves projects and names the actor kind', async () => {
    const start = await changes();
    expect(start.items).toEqual([]);
    const task = await createTask('Watched task');
    const comment = (await success(await send(API_PATHS.taskComments.replace(':id', task.id), 'POST', { body: 'Hello' }),
      envelopeSchema(commentWriteResultSchema))).comment;
    const foreignTask = await createTask('Foreign task', { 'x-tenant': other });
    const agentSeq = await insertAgentEvent(task.id);

    const page = await changes(`?since=${start.nextSeq}`);
    expect(page.hasMore).toBe(false);
    expect(page.nextSeq).toBe(agentSeq);
    expect(page.items.map((item) => BigInt(item.seq))).toEqual([...page.items.map((item) => BigInt(item.seq))].sort((a, b) => (a < b ? -1 : 1)));
    const taskCreate = page.items.find((item) => item.entityId === task.id && item.actorKind === 'human');
    expect(taskCreate).toMatchObject({ entityType: 'task', actorId: encodePublicId('act', owner), projectId: task.projectId });
    expect(page.items.find((item) => item.entityId === comment.id)).toMatchObject({ entityType: 'comment', projectId: task.projectId });
    expect(page.items.at(-1)).toMatchObject({ seq: agentSeq, entityId: task.id, actorKind: 'agent', actorId: encodePublicId('act', agent), projectId: task.projectId });
    expect(page.items.some((item) => item.entityId === foreignTask.id)).toBe(false);
    const foreign = await changes('?since=0', { 'x-tenant': other });
    expect(foreign.items.some((item) => item.entityId === task.id)).toBe(false);
    expect(foreign.items.some((item) => item.entityId === foreignTask.id)).toBe(true);

    const first = await changes(`?since=${start.nextSeq}&limit=1`);
    expect(first.items).toHaveLength(1);
    expect(first.hasMore).toBe(true);
    const ahead = await send(`${API_PATHS.changes}?since=${BigInt(agentSeq) + 5n}`);
    expect(ahead.status).toBe(410);
    expect(await ahead.json()).toMatchObject({ code: 'cursor_expired', details: { nextSeq: agentSeq } });

    expect((await send(API_PATHS.taskDelete.replace(':id', task.id), 'DELETE')).status).toBe(200);
    const afterDelete = await changes(`?since=${agentSeq}`);
    const trashed = afterDelete.items.filter((item) => item.entityId === task.id);
    expect(trashed.length).toBeGreaterThan(0);
    expect(trashed.every((item) => item.projectId === task.projectId)).toBe(true);
  });

  it('streams another write within a poll tick after ready', async () => {
    const stop = new AbortController();
    const stream = sse(await send(API_PATHS.eventsStream, 'GET', undefined, {}, stop.signal));
    expect(await stream.until((text) => text.includes('event: ready'))).toBe(true);
    const task = await createTask('Live task');
    expect(await stream.until((text) => text.includes(`"entityId":"${task.id}"`))).toBe(true);
    expect(stream.text()).toMatch(/event: change\nid: \d+\ndata: /);
    stop.abort();
  });
});
