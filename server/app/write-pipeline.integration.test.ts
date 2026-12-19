import { applyTestTask } from '#adapters/db/testing-task-write.js';
import { createProjectCatalog } from '#adapters/db/projects-repository.js';
import { encodePublicId } from '@taskoid/domain';
import { createWorkspaceRepository } from '#adapters/db/workspace-repository.js';
import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { decodePublicId } from '@taskoid/domain';
import { taskWrite } from '#core/testing/write.js';
import { applyWrite } from '#adapters/db/write-pipeline.js';
import { createUuidV7Generator } from '#adapters/db/uuid-v7.js';
import { drizzle } from 'drizzle-orm/node-postgres';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { API_ROUTES, auditPageSchema, commentWriteResultSchema, envelopeSchema, taskCreateOutputSchema, taskRelationWriteResultSchema } from '@taskoid/contract';
import { buildApp } from './app.js';
import { baseDeps } from './testing.js';
import { createTaskRepository } from '#adapters/db/tasks-repository.js';
import { createAuditRepository } from '#adapters/db/audit-repository.js';
import { createWorkLogRepository } from '#adapters/db/work-logs-repository.js';
import { createTenantRepository, createTenantAccessReader, createTenantDomainRepository } from '#adapters/db/repositories.js';
import * as schema from '#adapters/db/schema.js';

const base = process.env['DATABASE_URL'] ?? 'postgresql://taskoid:taskoid@localhost:46354/taskoid';
const url = new URL(base);
url.pathname = '/taskoid_write_itest';
const pool = new pg.Pool({ connectionString: url.toString() });
const admin = new pg.Client({ connectionString: base });
const db = drizzle(pool, { schema });
const deps = baseDeps();
deps.ids = createUuidV7Generator();
deps.workspaces = createWorkspaceRepository(db);
deps.tasks = createTaskRepository(db);
deps.catalog = createProjectCatalog(db);
deps.audit = createAuditRepository(db);
deps.workLogs = createWorkLogRepository(db);
deps.tenants = createTenantRepository(db);
deps.tenantAccess = createTenantAccessReader(db);
deps.tenantDomains = createTenantDomainRepository(db);
deps.authPort = { getAuthenticatedUser: async () => ({ userId: 'writer', email: 'writer@example.test', name: 'Writer', emailVerified: true, sessionId: 'test-session' }) };
const app = buildApp(deps);
const tenantId = 'write-tests';
const headers = { 'x-tenant': 'write-tests', 'content-type': 'application/json' };
const post = (key: string, title = key, suffix = '') => app.request(API_ROUTES.tasksCreate.path + suffix, {
  method: 'POST', headers: { ...headers, 'Idempotency-Key': key, 'Taskoid-Source': 'cli', 'Taskoid-Host': 'test-host' }, body: JSON.stringify({ title }),
});
const counts = async (table = 'tasks') => (await pool.query(`SELECT
  (SELECT count(*)::int FROM ${table}) AS resources,
  (SELECT count(*)::int FROM audit_events) AS audit,
  (SELECT count(*)::int FROM idempotency_records) AS receipts`)).rows;

beforeAll(async () => {
  await admin.connect();
  await admin.query('DROP DATABASE IF EXISTS taskoid_write_itest WITH (FORCE)');
  await admin.query('CREATE DATABASE taskoid_write_itest');
  await migrate(drizzle(pool), { migrationsFolder: 'server/drizzle' });
}, 30_000);
beforeEach(async () => {
  await pool.query('DELETE FROM tenants');
  await pool.query("INSERT INTO tenants (id,slug,name,created_at) VALUES ($1,$1,'Writes',$2)", [tenantId, new Date().toISOString()]);
  await pool.query("INSERT INTO actors(id,tenant_id,kind,display_name,user_id) VALUES ('019b0000-0000-7000-8000-000000000001',$1,'human','Writer','writer')", [tenantId]);
  await pool.query("INSERT INTO tenant_admins (id,tenant_id,user_id,role) VALUES ('grant',$1,'writer','owner')", [tenantId]);
});
afterAll(async () => {
  await pool.end();
  await admin.query('DROP DATABASE IF EXISTS taskoid_write_itest');
  await admin.end();
});

const outsidePipeline = new Set(['tokenCreate', 'tokenRotate', 'tokenRevoke', 'oauthGrantRevoke']);
const v1Writes = Object.entries(API_ROUTES).filter(([, route]) => route.path.startsWith('/api/v1/') && route.method !== 'GET');

describe('v1 shared write pipeline with real Postgres', () => {
  it('keeps only the secret-issuing token routes outside idempotent replay', () => {
    const errorsOf = (codes: readonly string[]) => codes;
    expect(v1Writes.filter(([, route]) => !('contract' in route && errorsOf(route.contract.errors).includes('idempotency_key_reused'))).map(([name]) => name).sort())
      .toEqual([...outsidePipeline].sort());
  });
  it.each(v1Writes.filter(([name]) => !outsidePipeline.has(name)))(
    'registry write %s replays three times byte-for-byte without repeating its resource delta or audit', async (name, route) => {
      let projectId = '', statusId = '', sectionId = '', labelId = '', taskId = '', eventId = '', epicId = '', relatedTaskId = '', relationId = '', commentId = '';
      let taskVersion = 1;
      if (name.startsWith('comment') || ['taskUpdate', 'taskComplete', 'taskCancel', 'taskReopen', 'taskDelete', 'taskRestore', 'auditRevert', 'taskRelationCreate', 'taskRelationDelete', 'taskImportedAuditEvents'].includes(name)) {
        const created = await app.request(API_ROUTES.tasksCreate.path, { method: 'POST', headers, body: JSON.stringify({ title: 'Base task' }) });
        const result = envelopeSchema(taskCreateOutputSchema).parse(await created.json());
        if (!result.ok) throw new Error('Task fixture failed');
        taskId = result.data.task.id;
        if (name.startsWith('comment') && name !== 'commentCreate') {
          const createdComment = await app.request(API_ROUTES.commentCreate.path.replace(':id', taskId), { method: 'POST', headers, body: JSON.stringify({ body: 'Base comment' }) });
          const parsedComment = envelopeSchema(commentWriteResultSchema).parse(await createdComment.json());
          if (!parsedComment.ok) throw new Error('Comment fixture failed');
          commentId = parsedComment.data.comment.id;
          if (name === 'commentRestore') {
            expect((await app.request(API_ROUTES.commentDelete.path.replace(':id', commentId), { method: 'DELETE', headers, body: '{}' })).status).toBe(200);
            taskVersion = 2;
          }
        }
        if (name.startsWith('taskRelation')) {
          const other = await app.request(API_ROUTES.tasksCreate.path, { method: 'POST', headers, body: JSON.stringify({ title: 'Other task' }) });
          const parsed = envelopeSchema(taskCreateOutputSchema).parse(await other.json());
          if (!parsed.ok) throw new Error('Relation target fixture failed');
          relatedTaskId = parsed.data.task.id;
          if (name === 'taskRelationDelete') {
            const linked = await app.request(API_ROUTES.taskRelationCreate.path.replace(':id', taskId), { method: 'POST', headers, body: JSON.stringify({ kind: 'blocks', taskId: relatedTaskId }) });
            const edge = envelopeSchema(taskRelationWriteResultSchema).parse(await linked.json());
            if (!edge.ok) throw new Error('Relation fixture failed');
            relationId = edge.data.relation.id;
          }
        }
        if (name === 'taskReopen') {
          const completed = await app.request(API_ROUTES.taskComplete.path.replace(':id', taskId), { method: 'POST', headers, body: '{}' });
          expect(completed.status).toBe(200);
          taskVersion = 2;
        }
        if (name === 'taskRestore') {
          expect((await app.request(API_ROUTES.taskDelete.path.replace(':id', taskId), { method: 'DELETE', headers, body: '{}' })).status).toBe(200);
          taskVersion = 2;
        }
        if (name === 'auditRevert') {
          expect((await app.request(API_ROUTES.taskUpdate.path.replace(':id', taskId), { method: 'PATCH', headers, body: JSON.stringify({ title: 'Changed' }) })).status).toBe(200);
          const event = await pool.query("SELECT id FROM audit_events WHERE action='task.update' ORDER BY seq DESC LIMIT 1");
          eventId = encodePublicId('aud', z.object({ id: z.string() }).parse(event.rows[0]).id) ?? '';
          taskId = '';
        }
      }
      if (name.startsWith('label')) {
        const created = await app.request(API_ROUTES.labelCreate.path, { method: 'POST', headers, body: JSON.stringify({ name: 'Base' }) });
        labelId = z.object({ data: z.object({ id: z.string() }) }).parse(await created.json()).data.id;
        if (name === 'labelRestore') expect((await app.request(API_ROUTES.labelDelete.path.replace(':id', labelId), { method: 'DELETE', headers, body: '{}' })).status).toBe(200);
      }
      if (name.startsWith('epic') && name !== 'epicCreate') {
        const created = await app.request(API_ROUTES.epicCreate.path, { method: 'POST', headers, body: JSON.stringify({ name: 'Base' }) });
        epicId = z.object({ data: z.object({ epic: z.object({ id: z.string() }) }) }).parse(await created.json()).data.epic.id;
        if (name === 'epicRestore') expect((await app.request(API_ROUTES.epicDelete.path.replace(':id', epicId), { method: 'DELETE', headers, body: '{}' })).status).toBe(200);
        if (name === 'epicReopen') expect((await app.request(API_ROUTES.epicComplete.path.replace(':id', epicId), { method: 'POST', headers, body: '{}' })).status).toBe(200);
      }
      if (/^(project|status|section)/.test(name)) {
        const created = await app.request(API_ROUTES.projectCreate.path, { method: 'POST', headers, body: JSON.stringify({ key: 'BASE', name: 'Base' }) });
        const value = z.object({ data: z.object({ id: z.string() }) }).parse(await created.json());
        projectId = value.data.id;
        const status = z.object({ id: z.string() }).parse((await pool.query("SELECT id FROM statuses WHERE project_id=$1 AND name='Review'", [decodePublicId('prj', projectId)])).rows[0]);
        statusId = encodePublicId('sts', status.id) ?? '';
        const section = await app.request(API_ROUTES.sectionCreate.path, { method: 'POST', headers, body: JSON.stringify({ projectId, name: 'Base' }) });
        sectionId = z.object({ data: z.object({ id: z.string() }) }).parse(await section.json()).data.id;
        if (name === 'projectRestore') expect((await app.request(API_ROUTES.projectDelete.path.replace(':id', projectId), { method: 'DELETE', headers, body: '{}' })).status).toBe(200);
      }
      let workLogId = '', workLogTaskId = '';
      if (name.startsWith('workLog')) {
        const project = await app.request(API_ROUTES.projectCreate.path, { method: 'POST', headers, body: JSON.stringify({ key: 'WLOG', name: 'Work logs' }) });
        projectId = z.object({ data: z.object({ id: z.string() }) }).parse(await project.json()).data.id;
        const task = envelopeSchema(taskCreateOutputSchema).parse(await (await app.request(API_ROUTES.tasksCreate.path, { method: 'POST', headers, body: JSON.stringify({ title: 'Logged task' }) })).json());
        if (!task.ok) throw new Error('Work log task fixture failed');
        workLogTaskId = task.data.task.id;
        if (name !== 'workLogUpsert') {
          const created = await app.request(API_ROUTES.workLogUpsert.path.replace(':agentKind', 'codex').replace(':id', 'base-session'), { method: 'PUT', headers, body: JSON.stringify({ host: 'test-host' }) });
          workLogId = z.object({ data: z.object({ workLog: z.object({ id: z.string() }) }) }).parse(await created.json()).data.workLog.id;
        }
      }
      const mappingHost = name.startsWith('t3HostMapping') ? 'test-host' : '';
      if (name === 't3HostMappingDelete') {
        expect((await app.request(API_ROUTES.t3HostMappingPut.path.replace(':id', mappingHost), { method: 'PUT', headers, body: JSON.stringify({ environmentId: 'env-0' }) })).status).toBe(200);
      }
      const fixtures: Record<string, { input: unknown; action: string; table: string; added: number; events?: number }> = {
        workLogLinkThread: { input: { url: 'https://app.t3.codes/threads/env-1/thread-1' }, action: 'work_log.link_thread', table: 'work_logs', added: 0 },
        t3HostMappingPut: { input: { environmentId: 'env-1' }, action: 't3_host_mapping.upsert', table: 't3_host_mappings', added: 1 },
        t3HostMappingDelete: { input: {}, action: 't3_host_mapping.delete', table: 't3_host_mappings', added: 0 },
        workLogUpsert: { input: { host: 'test-host', title: 'Replayed' }, action: 'work_log.create', table: 'work_logs', added: 1 },
        workLogUpdate: { input: { title: 'Updated' }, action: 'work_log.update', table: 'work_logs', added: 0 },
        workLogLinkTask: { input: { relation: 'primary' }, action: 'work_log.link_task', table: 'worklog_tasks', added: 1 },
        workLogEvent: { input: { eventName: 'turn.completed', sourceEventId: 'replay-1' }, action: 'work_log.event', table: 'work_log_events', added: 1 },
        workLogRoute: { input: { projectId }, action: 'work_log.route', table: 'work_logs', added: 0 },
        taskUpdate: { input: { title: 'Updated task' }, action: 'task.update', table: 'tasks', added: 0 },
        taskComplete: { input: {}, action: 'task.completed', table: 'tasks', added: 0 },
        taskCancel: { input: {}, action: 'task.cancelled', table: 'tasks', added: 0 },
        taskReopen: { input: {}, action: 'task.reopened', table: 'tasks', added: 0 },
        labelCreate: { input: { name: 'New' }, action: 'label.create', table: 'labels', added: 1 },
        labelUpdate: { input: { name: 'Renamed' }, action: 'label.update', table: 'labels', added: 0 },
        labelDelete: { input: {}, action: 'label.delete', table: 'labels', added: 0 },
        projectCreate: { input: { key: 'NEW', name: 'New' }, action: 'project.create', table: 'projects', added: 1, events: 7 },
        projectUpdate: { input: { name: 'Updated' }, action: 'project.update', table: 'projects', added: 0 },
        projectDelete: { input: {}, action: 'project.delete', table: 'projects', added: 0 },
        projectArchive: { input: {}, action: 'project.archive', table: 'projects', added: 0 },
        projectUnarchive: { input: {}, action: 'project.unarchive', table: 'projects', added: 0 },
        statusCreate: { input: { projectId, name: 'New', category: 'started' }, action: 'status.create', table: 'statuses', added: 1 },
        statusUpdate: { input: { name: 'Updated' }, action: 'status.update', table: 'statuses', added: 0 },
        statusDelete: { input: {}, action: 'status.delete', table: 'statuses', added: -1 },
        sectionCreate: { input: { projectId, name: 'New' }, action: 'section.create', table: 'sections', added: 1 },
        sectionUpdate: { input: { name: 'Updated' }, action: 'section.update', table: 'sections', added: 0 },
        sectionDelete: { input: {}, action: 'section.delete', table: 'sections', added: -1 },
        sectionArchive: { input: {}, action: 'section.archive', table: 'sections', added: 0 },
        tasksCreate: { input: { title: 'Registry replay' }, action: 'task.create', table: 'tasks', added: 1 },
        commentCreate: { input: { body: 'Replay comment' }, action: 'comment.create', table: 'comments', added: 1 },
        commentUpdate: { input: { body: 'Updated comment' }, action: 'comment.update', table: 'comments', added: 0 },
        commentDelete: { input: {}, action: 'comment.delete', table: 'comments', added: 0 },
        commentRestore: { input: {}, action: 'comment.restore', table: 'comments', added: 0 },
        taskRelationCreate: { input: { kind: 'blocks', taskId: relatedTaskId }, action: 'task_relation.create', table: 'task_relations', added: 1 },
        taskRelationDelete: { input: {}, action: 'task_relation.delete', table: 'task_relations', added: -1 },
        taskDelete: { input: {}, action: 'task.delete', table: 'tasks', added: 0 },
        taskRestore: { input: {}, action: 'task.restore', table: 'tasks', added: 0 },
        tasksBulk: { input: { ops: [{ clientItemId: 'one', op: 'create', input: { title: 'Bulk replay' } }] }, action: 'task.create', table: 'tasks', added: 1 },
        tasksQuick: { input: { text: 'Quick replay p2', mode: 'create' }, action: 'task.create', table: 'tasks', added: 1 },
        auditRevert: { input: {}, action: 'task.revert', table: 'tasks', added: 0 },
        projectRestore: { input: {}, action: 'project.restore', table: 'projects', added: 0 },
        labelRestore: { input: {}, action: 'label.restore', table: 'labels', added: 0 },
        workspaceUpdate: { input: { locale: 'pl' }, action: 'workspace.update', table: 'tenants', added: 0 },
        epicCreate: { input: { name: 'New' }, action: 'epic.create', table: 'epics', added: 1 },
        epicUpdate: { input: { name: 'Renamed' }, action: 'epic.update', table: 'epics', added: 0 },
        epicDelete: { input: {}, action: 'epic.delete', table: 'epics', added: 0 },
        epicStart: { input: {}, action: 'epic.started', table: 'epics', added: 0 },
        epicComplete: { input: {}, action: 'epic.completed', table: 'epics', added: 0 },
        epicCancel: { input: {}, action: 'epic.cancelled', table: 'epics', added: 0 },
        epicReopen: { input: {}, action: 'epic.reopened', table: 'epics', added: 0 },
        epicRestore: { input: {}, action: 'epic.restore', table: 'epics', added: 0 },
        epicBatch: { input: { proposals: [{ key: 'todoist:v1:epic:replay', name: 'Replay' }] }, action: 'epic_batch.create', table: 'epics', added: 1, events: 2 },
        taskImportedAuditEvents: { input: { events: [{ sourceId: 'replay-1', at: '2025-01-01T00:00:00Z', text: 'Imported note' }] }, action: 'task.imported_audit', table: 'tasks', added: 0 },
      };
      const fixture = fixtures[name];
      if (!fixture) throw new Error('Add a registry write fixture for ' + name);
      const key = randomUUID();
      const send = (suffix = '') => app.request(route.path.replace(':agentKind', 'codex').replace(':taskId', workLogTaskId).replace(':id', (name === 'workLogUpsert' ? 'replay-session' : workLogId) || mappingHost || eventId || commentId || taskId || epicId || (name.startsWith('label') ? labelId : name.startsWith('project') ? projectId : name.startsWith('status') ? statusId : sectionId)).replace(':relationId', relationId) + suffix, { method: route.method, headers: { ...headers, ...(taskId && name !== 'commentCreate' && name !== 'taskImportedAuditEvents' && !name.startsWith('taskRelation') ? { 'If-Match': `"${taskVersion}"` } : {}), 'Idempotency-Key': key, 'Taskoid-Source': 'cli', 'Taskoid-Host': 'test-host' }, body: JSON.stringify(fixture.input) });
      const before = await counts(fixture.table);
      const preview = await send('?dryRun=true');
      expect(preview.status).toBe(200);
      expect(await preview.json()).toMatchObject({ ok: true, data: { dryRun: true, warnings: [] } });
      expect(await counts(fixture.table)).toEqual(before);
      const first = await send();
      expect(first.status).toBe(200);
      if (['workspaceUpdate', 'tasksBulk', 'tasksQuick', 'auditRevert', 'taskRelationCreate', 'taskRelationDelete', 'taskImportedAuditEvents', 'epicBatch', 't3HostMappingDelete'].includes(name)) expect(first.headers.get('etag')).toBeNull();
      else expect(first.headers.get('etag')).toMatch(/^"[1-9][0-9]*"$/);
      const body = await first.text();
      const firstCount = await counts(fixture.table);
      const baseline = z.object({ resources: z.number(), audit: z.number(), receipts: z.number() }).parse(before[0]);
      expect(firstCount).toEqual([{ resources: baseline.resources + fixture.added, audit: baseline.audit + (fixture.events ?? 1), receipts: baseline.receipts + 1 }]);
      for (let i = 0; i < 3; i += 1) {
        const replay = await send();
        expect(replay.status).toBe(first.status);
        expect(await replay.text()).toBe(body);
        expect(replay.headers.get('Idempotent-Replayed')).toBe('true');
        for (const header of ['content-type', 'cache-control', 'x-request-id', 'etag']) expect(replay.headers.get(header)).toBe(first.headers.get(header));
      }
      expect(await counts(fixture.table)).toEqual(firstCount);
      const events = await pool.query('SELECT * FROM audit_events WHERE idempotency_key=$1', [key]);
      expect(events.rows).toHaveLength(fixture.events ?? 1);
      expect(new Set(events.rows.map((event) => event.entity_id)).size).toBe(fixture.events ?? 1);
      expect(events.rows.find((event) => event.action === fixture.action)).toMatchObject({ action: fixture.action, actor_user_id: 'writer', actor_id: '019b0000-0000-7000-8000-000000000001', token_id: null, session_id: 'test-session', host: 'test-host', source: name === 'taskImportedAuditEvents' ? 'import' : 'cli', request_id: first.headers.get('x-request-id'), plan_id: null });
    },
  );
  it.each(['?dryrun=true', '?dryRun=true&dryRun=false', '?dryRun=true&dryRun=true'])('rejects ambiguous preview query %s without writes', async (suffix) => {
    const before = await counts();
    const response = await post(randomUUID(), 'preview', suffix);
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ code: 'validation', details: suffix.startsWith('?dryrun=') ? { unknownFields: ['dryrun'] } : { duplicateFields: ['dryRun'] } });
    expect(await counts()).toEqual(before);
  });
  it.each(['?__proto__=true', '?%5F%5Fproto%5F%5F=true', '?dryRun=true&__proto__=true'])('rejects reserved query key %s without writes or consuming the key', async (suffix) => {
    const before = await counts();
    const key = randomUUID();
    const response = await post(key, 'preview', suffix);
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ code: 'validation', details: { unknownFields: ['__proto__'] } });
    expect(await counts()).toEqual(before);
    const valid = await post(key, 'preview');
    expect(valid.status).toBe(200);
    expect(valid.headers.get('Idempotent-Replayed')).toBeNull();
  });
  it('rejects audit page limits above the shared maximum', async () => {
    const response = await app.request(API_ROUTES.audit.path + '?limit=201', { headers });
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ code: 'validation' });
  });
  it('assigns contiguous sequences to three audit entries in one atomic plan', async () => {
    const plans = Array.from({ length: 3 }, (_, i) => taskWrite({ id: deps.ids.nextId(), tenantId, title: 'Batch ' + i, createdBy: 'writer', createdAt: new Date().toISOString() }));
    const first = plans[0];
    if (!first) throw new Error('Expected a batch');
    const plan = { ...first, rows: plans.flatMap((p) => p.rows), audit: plans.flatMap((p) => p.audit) };
    expect((await applyTestTask(db, plan)).ok).toBe(true);
    expect(await counts()).toEqual([{ resources: 3, audit: 3, receipts: 0 }]);
    const events = await pool.query('SELECT id::text, seq::text, entity_id FROM audit_events ORDER BY seq');
    expect(events.rows).toEqual(plan.audit.map((event, index) => ({ id: event.id, seq: String(index + 1), entity_id: event.entityId })));
  });
  it.each([0, 2])('rolls back all effects when domain RETURNING has %i rows instead of one', async (actual) => {
    const row = { id: deps.ids.nextId(), tenantId, title: 'Mismatch', createdBy: 'writer', createdAt: new Date().toISOString() };
    const plan = taskWrite(row);
    plan.request = { ...plan.request, idempotencyKey: randomUUID() };
    const rows = Array.from({ length: actual }, () => ({ ...row, id: deps.ids.nextId() }));
    const before = await counts();
    await expect(applyWrite(db, plan, sql`
      INSERT INTO tasks (id, tenant_id, title, created_by, created_at)
      SELECT r.id::uuid, ${tenantId}, r.title, r."createdBy", r."createdAt"::timestamptz
      FROM jsonb_to_recordset(${JSON.stringify(rows)}::jsonb)
        AS r(id text, title text, "createdBy" text, "createdAt" text), eligible RETURNING id
    `)).rejects.toMatchObject({ cause: { message: expect.stringContaining('write_mismatch') } });
    expect(await counts()).toEqual(before);
    expect((await pool.query('SELECT * FROM audit_counters')).rows).toEqual([]);
  });
  it('rejects key reuse with another canonical body with 422', async () => {
    const key = randomUUID();
    expect((await post(key)).status).toBe(200);
    const response = await post(key, 'changed');
    expect(response.status).toBe(422);
    expect(await response.json()).toMatchObject({ code: 'idempotency_key_reused', retryable: false });
  });
  it('scopes the same key independently to workspace and session user', async () => {
    const key = randomUUID();
    expect((await post(key)).status).toBe(200);
    await pool.query("INSERT INTO tenants (id,slug,name,created_at) VALUES ('scope','scope','Scope',$1)", [new Date().toISOString()]);
    await pool.query("INSERT INTO tenant_admins (id,tenant_id,user_id,role) VALUES ('scope-grant','scope','writer','owner'),('second-writer','write-tests','writer-2','admin')");
    const scoped = await app.request(API_ROUTES.tasksCreate.path, { method: 'POST', headers: { ...headers, 'x-tenant': 'scope', 'Idempotency-Key': key }, body: JSON.stringify({ title: key }) });
    expect(scoped.status).toBe(200);
    expect(scoped.headers.get('Idempotent-Replayed')).toBeNull();
    const auth = deps.authPort;
    try {
      deps.authPort = { getAuthenticatedUser: async () => ({ userId: 'writer-2', email: 'writer2@example.test', name: 'Writer 2', emailVerified: true }) };
      const secondPrincipal = await post(key);
      expect(secondPrincipal.status).toBe(200);
      expect(secondPrincipal.headers.get('Idempotent-Replayed')).toBeNull();
      expect((await pool.query('SELECT count(*)::int AS count FROM idempotency_records WHERE key=$1', [key])).rows).toEqual([{ count: 3 }]);
    } finally {
      deps.authPort = auth;
      await pool.query("DELETE FROM tenants WHERE id='scope'");
    }
  });
  it('two concurrent requests with one key never create two resources', async () => {
    const key = randomUUID();
    const results = await Promise.all([post(key), post(key)]);
    const statuses = results.map((response) => response.status).sort();
    expect([[200, 200], [200, 409]]).toContainEqual(statuses);
    if (statuses[1] === 200) expect(results.filter((r) => r.headers.get('Idempotent-Replayed') === 'true')).toHaveLength(1);
    expect((await pool.query('SELECT count(*)::int AS count FROM tasks WHERE title=$1', [key])).rows).toEqual([{ count: 1 }]);
    expect((await pool.query('SELECT count(*)::int AS count FROM audit_events WHERE idempotency_key=$1', [key])).rows).toEqual([{ count: 1 }]);
  });
  it('returns retryable 409 while an identical principal key is locked in flight', async () => {
    const key = randomUUID();
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', [JSON.stringify([tenantId, 'user:writer', key])]);
      const response = await post(key);
      expect(response.status).toBe(409);
      expect(await response.json()).toMatchObject({ code: 'idempotency_in_progress', retryable: true });
    } finally { await client.query('ROLLBACK'); client.release(); }
    expect((await post(key)).status).toBe(200);
  });
  it('dry-run leaves tasks audit and receipts unchanged and does not consume its key', async () => {
    const key = randomUUID();
    const before = await counts();
    const response = await post(key, 'preview', '?dryRun=true');
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ ok: true, data: { dryRun: true, result: { task: { title: 'preview' } }, changes: expect.arrayContaining([{ entity: 'task', id: expect.stringMatching(/^tsk_/), field: 'title', before: null, after: 'preview' }]), warnings: [] } });
    expect(await counts()).toEqual(before);
    expect((await post(key, 'different real input')).status).toBe(200);
  });
  it('does not cache validation failures as completed receipts', async () => {
    const key = randomUUID();
    const before = await counts();
    expect((await post(key, '')).status).toBe(400);
    expect(await counts()).toEqual(before);
    expect((await post(key, 'valid')).status).toBe(200);
  });
  it('allocates gap-free workspace sequences under concurrent unrelated writes', async () => {
    const responses = await Promise.all(Array.from({ length: 12 }, () => post(randomUUID())));
    expect(responses.every((response) => response.status === 200)).toBe(true);
    const rows = await pool.query('SELECT seq::text FROM audit_events WHERE tenant_id=$1 ORDER BY audit_events.seq', [tenantId]);
    expect(rows.rows.map((row, i) => z.object({ seq: z.string() }).parse(row).seq === String(i + 1))).not.toContain(false);
  });
  it('rolls back the domain write and receipt when its audit insert fails', async () => {
    expect((await post(randomUUID())).status).toBe(200);
    const previous = await pool.query('SELECT seq::text FROM audit_counters WHERE tenant_id=$1', [tenantId]);
    await pool.query('UPDATE audit_counters SET seq=0 WHERE tenant_id=$1', [tenantId]);
    const before = await counts();
    const key = randomUUID();
    try {
      expect((await post(key)).status).toBe(500);
      expect(await counts()).toEqual(before);
    } finally {
      await pool.query('UPDATE audit_counters SET seq=$1 WHERE tenant_id=$2', [z.object({ seq: z.string() }).parse(previous.rows[0]).seq, tenantId]);
    }
    expect((await post(key)).status).toBe(200);
  });
  it('retains late-replay receipts for 31 days and purges without a scheduler', async () => {
    const key = randomUUID();
    expect((await post(key)).status).toBe(200);
    await pool.query("UPDATE idempotency_records SET created_at=now()-interval '25 hours' WHERE key=$1", [key]);
    const before = await counts();
    const expired = await post(key);
    expect(expired.status).toBe(409);
    expect(await expired.json()).toMatchObject({ code: 'conflict', details: { reason: 'idempotency_receipt_retained' }, retryable: false });
    await pool.query('SELECT purge_idempotency_records()');
    expect((await post(key)).status).toBe(409);
    expect(await counts()).toEqual(before);
    const receipt = await pool.query('SELECT response_body,resulting_ids FROM idempotency_records WHERE key=$1', [key]);
    expect(receipt.rows[0]).toMatchObject({ response_body: null, resulting_ids: [expect.stringMatching(/^tsk_/)] });
    await pool.query("UPDATE idempotency_records SET created_at=now()-interval '30 days' WHERE key=$1", [key]);
    await pool.query('SELECT purge_idempotency_records()');
    expect((await pool.query('SELECT id FROM idempotency_records WHERE key=$1', [key])).rows).toHaveLength(1);
    const retained = await post(key);
    expect(retained.status).toBe(409);
    expect(await retained.json()).toMatchObject({ code: 'conflict', details: { reason: 'idempotency_receipt_retained' } });
    expect(await counts()).toEqual(before);
    await pool.query("UPDATE idempotency_records SET created_at=now()-interval '32 days' WHERE key=$1", [key]);
    await pool.query('SELECT purge_idempotency_records()');
    expect((await pool.query('SELECT id FROM idempotency_records WHERE key=$1', [key])).rows).toEqual([]);
  });
  it('pages the authorized audit log on seq without leaking other tenants', async () => {
    for (let i = 0; i < 4; i++) expect((await post(randomUUID())).status).toBe(200);
    const first = await app.request(API_ROUTES.audit.path + '?limit=2', { headers });
    const firstBody = envelopeSchema(auditPageSchema).parse(await first.json());
    expect(firstBody.ok).toBe(true);
    if (!firstBody.ok) throw new Error('Expected audit page');
    expect(firstBody.data.items.map((event) => event.seq)).toEqual(['1', '2']);
    for (const event of firstBody.data.items) {
      expect(event.id).toMatch(/^aud_/);
      expect(decodePublicId('aud', event.id)).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    }
    const next = await app.request(API_ROUTES.audit.path + '?limit=2&cursor=' + firstBody.data.nextCursor, { headers });
    const nextBody = envelopeSchema(auditPageSchema).parse(await next.json());
    expect(nextBody.ok && nextBody.data.items.map((event) => event.seq)).toEqual(['3', '4']);
    await pool.query("INSERT INTO tenants (id,slug,name,created_at) VALUES ('other','other','Other',$1)", [new Date().toISOString()]);
    await pool.query("INSERT INTO tenant_admins (id,tenant_id,user_id,role) VALUES ('other-grant','other','writer','admin')");
    await pool.query("INSERT INTO actors(id,tenant_id,kind,display_name,user_id) VALUES ('019b0000-0000-7000-8000-000000000002','other','human','Writer','writer')");
    const other = await app.request(API_ROUTES.audit.path, { headers: { 'x-tenant': 'other' } });
    expect(await other.json()).toEqual({ ok: true, data: { items: [], nextCursor: null } });
  });
  it('rejects UPDATE and direct DELETE but allows owning-tenant offboarding cascade', async () => {
    expect((await post(randomUUID())).status).toBe(200);
    const before = await counts();
    await expect(pool.query('TRUNCATE audit_events')).rejects.toThrow('append-only');
    expect(await counts()).toEqual(before);
    await expect(pool.query("UPDATE audit_events SET host='forged' WHERE tenant_id=$1", [tenantId])).rejects.toThrow('append-only');
    await expect(pool.query('DELETE FROM audit_events WHERE tenant_id=$1', [tenantId])).rejects.toThrow('append-only');
    const result = await post(randomUUID());
    expect(envelopeSchema(taskCreateOutputSchema).parse(await result.json()).ok).toBe(true);
    await pool.query('DELETE FROM tenants WHERE id=$1', [tenantId]);
    expect(await counts()).toEqual([{ resources: 0, audit: 0, receipts: 0 }]);
  });
});
