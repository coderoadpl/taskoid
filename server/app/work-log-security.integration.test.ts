import { randomUUID } from 'node:crypto';
import { and, eq, sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { encodePublicId, type Identity } from '@taskoid/domain';
import type { Ctx } from '#core/context.js';
import { serializeTestWrite, writeRequest } from '#core/testing/write.js';
import { listAudit } from '#core/usecases/audit.js';
import { listChanges } from '#core/usecases/changes.js';
import { listT3HostMappings, putT3HostMapping } from '#core/usecases/t3-host-mappings.js';
import { linkWorkLogThread, listWorkLogs, routeWorkLog, updateWorkLog, upsertWorkLog } from '#core/usecases/work-logs.js';
import type { WorkLogWrite } from '#core/work-log-port.js';
import type { WriteRequest } from '#core/write.js';
import * as schema from '#adapters/db/schema.js';
import { actors, epics, idempotencyRecords, projects, statuses, tasks, tenantAdmins, tenants, workLogs, workLogTasks } from '#adapters/db/schema.js';
import { createDeps } from './composition.js';
import { parseEnv } from './env.js';

const database = `taskoid_worklog_security_itest_${process.pid}`;
const base = process.env['DATABASE_URL'] ?? 'postgresql://taskoid:taskoid@localhost:46354/taskoid';
const url = new URL(base);
url.pathname = `/${database}`;
const admin = new pg.Client({ connectionString: base });
const pool = new pg.Pool({ connectionString: url.toString() });
const db = drizzle(pool, { schema });
const origin = 'http://localhost:46317';
const tenantId = 'worklog-security';
const uuid = (n: number) => `019b0000-0000-7000-8000-${String(n).padStart(12, '0')}`;
const projectA = uuid(100);
const projectB = uuid(101);
const sensitiveProject = uuid(102);
const actorId = uuid(1);
const createdAt = new Date('2026-12-01T10:00:00Z');
const prj = (id: string) => encodePublicId('prj', id) ?? id;
const wl = (id: string) => encodePublicId('wl', id) ?? id;
let deps: ReturnType<typeof createDeps>;
let databaseCreated = false;
let closing = false;
pool.on('error', (error: unknown) => {
  if (!closing || !(typeof error === 'object' && error !== null && 'code' in error && error.code === '57P01')) throw error;
});

const identity: Identity = {
  userId: 'security-owner', email: 'owner@example.test', name: 'Owner', emailVerified: true,
  tenantId, tenantSlug: tenantId, tenantName: 'Security', staffRole: 'owner', memberId: null,
  actor: { id: actorId, tenantId, kind: 'human', displayName: 'Owner', userId: 'security-owner', agentKind: null, hostLabel: null, color: 'blue', disabledAt: null },
};
const owner: Ctx = { tenantCreationMode: 'closed', identity };
const token = (projectIds: string[] | null, sensitive: boolean): Ctx => ({ tenantCreationMode: 'closed', identity: {
  ...identity,
  ...(projectIds === null ? {} : { projectAccess: { mode: 'listed', projectIds } }),
  scopes: ['worklogs:read', 'worklogs:write', 'tasks:read', 'changes:read', 'audit:read', ...(sensitive ? ['sensitive:read'] : [])],
} });
const listedA = token([projectA], false);
const unlistedNormal = token(null, false);
const request = (idempotencyKey: string | null = null): WriteRequest => ({ ...writeRequest, requestId: randomUUID(), requestHash: idempotencyKey ?? randomUUID(), idempotencyKey });

const created = async (session: string, body: Record<string, unknown> = {}, req = request()) => {
  const result = await upsertWorkLog(owner, 'codex', session, { host: 'mbp', ...body }, deps, req, serializeTestWrite);
  if (!result.ok) throw new Error(result.error.message);
  const row = await db.select().from(workLogs).where(and(eq(workLogs.tenantId, tenantId), eq(workLogs.nativeSessionId, session)));
  const id = row[0]?.id;
  if (id === undefined) throw new Error(`missing work log for ${session}`);
  return id;
};
const route = async (id: string, projectId: string | null) => {
  const result = await routeWorkLog(owner, wl(id), { projectId: projectId === null ? null : prj(projectId) }, deps, request(), serializeTestWrite);
  expect(result).toMatchObject({ ok: true });
};
const setParent = (id: string, parent: string) => updateWorkLog(owner, wl(id), { parentWorkLogId: wl(parent) }, deps, request(), serializeTestWrite);
const auditFor = async (ctx: Ctx, id: string) => {
  const result = await listAudit(ctx, '0', 1000, deps);
  if (!result.ok) throw new Error(result.error.message);
  return result.value.filter((event) => event.entityId === wl(id)).map((event) => event.action);
};
const parents = async () => new Map((await db.select({ id: workLogs.id, parent: workLogs.parentWorkLogId }).from(workLogs)
  .where(eq(workLogs.tenantId, tenantId))).map((row) => [row.id, row.parent]));
const cycleFrom = (graph: Map<string, string | null>, start: string) => {
  const seen = new Set<string>();
  for (let node: string | null | undefined = start; node !== null && node !== undefined; node = graph.get(node)) {
    if (seen.has(node)) return true;
    seen.add(node);
  }
  return false;
};
const settledOrRejected = (result: { ok: boolean; error?: { code: string } }) =>
  result.ok || result.error?.code === 'conflict' || result.error?.code === 'validation';

beforeAll(async () => {
  await admin.connect();
  await admin.query(`CREATE DATABASE ${database}`);
  databaseCreated = true;
  await migrate(db, { migrationsFolder: 'server/drizzle' });
  const env = parseEnv({ DATABASE_URL: url.toString(), DB_DRIVER: 'node-postgres', APP_BASE_URL: origin });
  if (!env.success) throw new Error(env.error.message);
  deps = createDeps({ ...env.data, APP_BASE_URL: origin }, { db, email: { sendMail: async () => {} } });
  await db.insert(tenants).values({ id: tenantId, slug: tenantId, publicId: uuid(10), name: 'Security', createdAt: createdAt.toISOString() });
  await db.insert(tenantAdmins).values({ id: 'grant-security-owner', role: 'owner', userId: 'security-owner', tenantId });
  await db.insert(actors).values({ id: actorId, tenantId, kind: 'human', displayName: 'Owner', userId: 'security-owner' });
  await db.insert(projects).values([
    { id: projectA, tenantId, key: 'SA', name: 'Alpha', createdAt, updatedAt: createdAt },
    { id: projectB, tenantId, key: 'SB', name: 'Beta', createdAt, updatedAt: createdAt },
    { id: sensitiveProject, tenantId, key: 'SS', name: 'Secret', sensitivity: 'sensitive', createdAt, updatedAt: createdAt },
  ]);
}, 60_000);

afterAll(async () => {
  try {
    closing = true;
    await pool.end();
    if (databaseCreated) await admin.query(`DROP DATABASE ${database} WITH (FORCE)`);
  } finally {
    await admin.end();
  }
});

describe('work log history across moves', () => {
  it('checks replay and audit listing against the project each write happened in', async () => {
    const keyed = request('security-replay-1');
    const body = { title: 'Secret start', summary: 'Quiet work', projectId: prj(sensitiveProject) };
    const id = await created('s-history', body, keyed);
    await route(id, projectA);
    expect(await updateWorkLog(owner, wl(id), { title: 'In alpha' }, deps, request(), serializeTestWrite)).toMatchObject({ ok: true });

    const replay = (ctx: Ctx) => upsertWorkLog(ctx, 'codex', 's-history', { host: 'mbp', ...body }, deps, keyed, serializeTestWrite);
    expect(await replay(listedA)).toMatchObject({ ok: false, error: { code: 'not_found' } });
    const redacted = await replay(unlistedNormal);
    expect(redacted).toMatchObject({ ok: true, value: { replayed: true } });
    expect(redacted.ok && 'response' in redacted.value ? JSON.parse(redacted.value.response.body) : null)
      .toMatchObject({ data: { workLog: { summary: '[sensitive]', artifacts: [] } } });
    expect(await replay(owner)).toMatchObject({ ok: true, value: { replayed: true } });

    expect(await auditFor(owner, id)).toEqual(['work_log.create', 'work_log.route', 'work_log.update']);
    expect(await auditFor(listedA, id)).toEqual([]);
    expect(await auditFor(unlistedNormal, id)).toEqual([]);

    await route(id, projectB);
    await route(id, null);
    expect(await auditFor(listedA, id)).toEqual([]);
    expect(await auditFor(token([projectA, projectB], true), id)).toEqual([]);
    expect(await auditFor(unlistedNormal, id)).toEqual([]);
    expect(await auditFor(token(null, true), id)).toEqual(['work_log.create', 'work_log.route', 'work_log.update', 'work_log.route', 'work_log.route']);
  });

  it('hides earlier events from a listed token once the log moved into its project', async () => {
    const id = await created('s-moved-in', { title: 'Beta work', projectId: prj(projectB) });
    await route(id, projectA);
    expect(await updateWorkLog(owner, wl(id), { title: 'Alpha work' }, deps, request(), serializeTestWrite)).toMatchObject({ ok: true });
    expect(await auditFor(listedA, id)).toEqual(['work_log.update']);
    expect(await auditFor(token([projectA, projectB], false), id)).toEqual(['work_log.create', 'work_log.route', 'work_log.update']);
  });

  it('stops serving non-route change-feed events of a log to a listed token after it is unrouted', async () => {
    const id = await created('s-feed', { title: 'Feed', projectId: prj(projectA) });
    expect(await updateWorkLog(owner, wl(id), { title: 'Feed edit' }, deps, request(), serializeTestWrite)).toMatchObject({ ok: true });
    const visible = async () => {
      const page = await listChanges(listedA, '0', 1000, deps);
      if (!page.ok) throw new Error(page.error.message);
      return page.value.items.filter((item) => item.entityId === wl(id)).map((item) => item.action);
    };
    expect(await visible()).toEqual(['work_log.create', 'work_log.update']);
    await route(id, null);
    expect((await visible()).filter((action) => action !== 'work_log.route')).toEqual([]);
  });

  it('keeps pre-move sensitive audit events hidden after the source sensitive project is purged', async () => {
    const purgedSensitive = uuid(103);
    await db.insert(projects).values({ id: purgedSensitive, tenantId, key: 'SP', name: 'Purged', sensitivity: 'sensitive', createdAt, updatedAt: createdAt });
    const id = await created('s-purged-sensitive', { title: 'Confidential start', summary: 'Secret draft', projectId: prj(purgedSensitive) });
    await route(id, projectA);
    expect(await updateWorkLog(owner, wl(id), { title: 'Safe in alpha' }, deps, request(), serializeTestWrite)).toMatchObject({ ok: true });
    await db.delete(projects).where(and(eq(projects.tenantId, tenantId), eq(projects.id, purgedSensitive)));
    expect(await auditFor(unlistedNormal, id)).toEqual([]);
    expect(await auditFor(token(null, true), id)).toEqual(['work_log.create', 'work_log.route', 'work_log.update']);
  });

  it('hides an unrouted-to-project upsert event from listed tokens', async () => {
    const id = await created('s-unrouted-assign', { title: 'Draft', summary: 'Unrouted draft' });
    expect(await upsertWorkLog(owner, 'codex', 's-unrouted-assign', { host: 'mbp', projectId: prj(projectA), summary: 'Assigned summary' }, deps, request(), serializeTestWrite))
      .toMatchObject({ ok: true });
    expect(await updateWorkLog(owner, wl(id), { title: 'Alpha follow-up' }, deps, request(), serializeTestWrite)).toMatchObject({ ok: true });
    const listedEvents = await listAudit(listedA, '0', 1000, deps);
    if (!listedEvents.ok) throw new Error(listedEvents.error.message);
    const alphaEvents = listedEvents.value.filter((event) => event.entityId === wl(id));
    expect(alphaEvents.map((event) => event.action)).toEqual(['work_log.update']);
    expect(JSON.stringify(alphaEvents)).not.toContain('Unrouted draft');
    expect(await auditFor(owner, id)).toEqual(['work_log.create', 'work_log.update', 'work_log.update']);
  });

  it('notifies the source project change feed when an upsert moves a work log away', async () => {
    const id = await created('s-upsert-move', { title: 'Alpha start', projectId: prj(projectA) });
    expect(await upsertWorkLog(owner, 'codex', 's-upsert-move', { host: 'mbp', projectId: prj(projectB) }, deps, request(), serializeTestWrite))
      .toMatchObject({ ok: true });
    expect(await updateWorkLog(owner, wl(id), { title: 'Beta follow-up' }, deps, request(), serializeTestWrite)).toMatchObject({ ok: true });
    const page = await listChanges(listedA, '0', 1000, deps);
    if (!page.ok) throw new Error(page.error.message);
    expect(page.value.items.filter((item) => item.entityId === wl(id)).map((item) => item.action)).toEqual(['work_log.update']);
  });
});

describe('work log repository sensitivity guards', () => {
  const secretStatus = uuid(300);
  const secretTask = uuid(301);
  const versionOf = async (id: string) => {
    const [row] = await db.select({ version: workLogs.version }).from(workLogs).where(eq(workLogs.id, id));
    if (row === undefined) throw new Error(`missing work log ${id}`);
    return row.version;
  };
  const receipt = async (id: string, write: Omit<WorkLogWrite, 'expectedVersion'>, req = request()) => {
    const version = await versionOf(id);
    return deps.workLogs.recordReceipt(tenantId, { id, version }, { ...write, expectedVersion: version }, req, { status: 200, headers: {}, body: '{}' });
  };
  const receiptRows = (key: string) => db.select({ state: idempotencyRecords.state, resultingIds: idempotencyRecords.resultingIds })
    .from(idempotencyRecords).where(and(eq(idempotencyRecords.tenantId, tenantId), eq(idempotencyRecords.key, key)));
  const stale = { ok: false, error: { code: 'conflict', details: { reason: 'workspace_changed' } } };

  beforeAll(async () => {
    await db.insert(statuses).values({ id: secretStatus, tenantId, projectId: sensitiveProject, name: 'Doing', rank: 'a1', category: 'started' });
    await db.insert(tasks).values({
      id: secretTask, tenantId, workspaceId: uuid(10), projectId: sensitiveProject, statusId: secretStatus, statusCategory: 'started', ref: 'SS-1',
      title: 'Secret task', rank: 'a00001x', createdAt, updatedAt: createdAt, createdBy: 'security-owner', createdByActorId: actorId, updatedByActorId: actorId,
    });
  });

  it('rejects a stale unredacted expectation on a log that turned read-sensitive', async () => {
    const clean = await created('s-guard-clean', { projectId: prj(projectA) });
    expect(await receipt(clean, { expectedReadSensitive: false })).toMatchObject({ ok: true });

    const latched = await created('s-guard-latched', { projectId: prj(sensitiveProject) });
    await route(latched, projectA);
    expect(await receipt(latched, { expectedReadSensitive: false })).toMatchObject(stale);
    expect(await receipt(latched, {})).toMatchObject({ ok: true });

    const linked = await created('s-guard-linked', { projectId: prj(projectA) });
    await db.insert(workLogTasks).values({ tenantId, workLogId: linked, taskId: secretTask, relation: 'primary' });
    await db.transaction(async (tx) => {
      await tx.execute(sql`SET LOCAL session_replication_role = 'replica'`);
      await tx.update(workLogs).set({ sensitiveTainted: false }).where(eq(workLogs.id, linked));
    });
    const [latch] = await db.select({ tainted: workLogs.sensitiveTainted }).from(workLogs).where(eq(workLogs.id, linked));
    expect(latch?.tainted).toBe(false);
    expect(await receipt(linked, { expectedReadSensitive: false })).toMatchObject(stale);
  });

  it('stores no idempotency record for a stale sensitivity expectation and keeps the one an allowed receipt writes', async () => {
    const latched = await created('s-guard-keyed', { projectId: prj(sensitiveProject) });
    await route(latched, projectA);
    const keyed = request('security-receipt-1');
    expect(await receipt(latched, { expectedReadSensitive: false }, keyed)).toMatchObject(stale);
    expect(await receiptRows('security-receipt-1')).toEqual([]);
    expect(await receipt(latched, {}, keyed)).toMatchObject({ ok: true, value: { replayed: false } });
    expect(await receiptRows('security-receipt-1')).toEqual([{ state: 'completed', resultingIds: [wl(latched)] }]);
  });

  it('rejects a task link whose project sensitivity no longer matches the expectation', async () => {
    const id = await created('s-guard-link', { projectId: prj(projectA) });
    const link = { taskId: secretTask, relation: 'primary' as const, expectedProjectId: sensitiveProject };
    expect(await receipt(id, { link: { ...link, expectedSensitivity: 'normal' } })).toMatchObject(stale);
    expect(await receipt(id, { link: { ...link, expectedSensitivity: 'sensitive' } })).toMatchObject({ ok: true });
  });
});

describe('work log epic filter behind project-scoped tokens', () => {
  const epicId = uuid(400);
  const epc = encodePublicId('epc', epicId) ?? epicId;
  const statusA = uuid(401);
  const statusB = uuid(402);
  const visibleTask = uuid(403);
  const hiddenTask = uuid(404);
  const trashedTask = uuid(405);
  const epicTask = (id: string, projectId: string, statusId: string, ref: string, deletedAt: Date | null = null) => ({
    id, tenantId, workspaceId: uuid(10), projectId, statusId, statusCategory: 'started', ref, title: ref, rank: `a${ref.replace('-', '')}`, epicId, deletedAt,
    createdAt, updatedAt: createdAt, createdBy: 'security-owner', createdByActorId: actorId, updatedByActorId: actorId,
  });
  const listed = async (ctx: Ctx, query: Record<string, unknown>) => {
    const page = await listWorkLogs(ctx, { epicId: epc, ...query }, deps);
    if (!page.ok) throw new Error(page.error.message);
    return { ids: page.value.items.map((item) => item.id), nextCursor: page.value.nextCursor };
  };

  beforeAll(async () => {
    await db.insert(epics).values({
      id: epicId, tenantId, workspaceId: uuid(10), refNumber: 1, name: 'Epic filter', rank: 'a1', state: 'active', color: 'gray',
      createdAt, updatedAt: createdAt, createdByActorId: actorId, updatedByActorId: actorId,
    });
    await db.insert(statuses).values([
      { id: statusA, tenantId, projectId: projectA, name: 'Doing', rank: 'a1', category: 'started' },
      { id: statusB, tenantId, projectId: projectB, name: 'Doing', rank: 'a1', category: 'started' },
    ]);
    await db.insert(tasks).values([
      epicTask(visibleTask, projectA, statusA, 'SA-1'),
      epicTask(hiddenTask, projectB, statusB, 'SB-1'),
      epicTask(trashedTask, projectA, statusA, 'SA-2', createdAt),
    ]);
  });

  it('matches only live epic tasks the token can see, page by page', async () => {
    const viaVisible = await created('s-epic-visible', { projectId: prj(projectA) });
    const viaHidden = await created('s-epic-hidden', { projectId: prj(projectA) });
    const viaTrashed = await created('s-epic-trashed', { projectId: prj(projectA) });
    await db.insert(workLogTasks).values([
      { tenantId, workLogId: viaVisible, taskId: visibleTask, relation: 'primary' },
      { tenantId, workLogId: viaHidden, taskId: hiddenTask, relation: 'primary' },
      { tenantId, workLogId: viaTrashed, taskId: trashedTask, relation: 'primary' },
    ]);

    expect((await listed(listedA, {})).ids).toEqual([wl(viaVisible)]);
    expect((await listed(owner, {})).ids).toEqual([wl(viaVisible), wl(viaHidden)]);

    const first = await listed(owner, { limit: '1' });
    expect(first.ids).toEqual([wl(viaVisible)]);
    if (first.nextCursor === null) throw new Error('expected a second page');
    expect(await listed(owner, { limit: '1', cursor: first.nextCursor })).toEqual({ ids: [wl(viaHidden)], nextCursor: null });
  });
});

describe('T3 links behind project-scoped tokens', () => {
  it('hides logs outside the token from link-thread and keeps host mappings tenant-wide', async () => {
    const id = await created('s-thread-hidden', { projectId: prj(projectB) });
    const url = 'https://app.t3.codes/threads/env-h/thread-h';
    expect(await linkWorkLogThread(listedA, wl(id), { url }, deps, request(), serializeTestWrite)).toMatchObject({ ok: false, error: { code: 'not_found' } });
    const sensitive = await created('s-thread-sensitive', { projectId: prj(sensitiveProject) });
    expect(await linkWorkLogThread(listedA, wl(sensitive), { url }, deps, request(), serializeTestWrite)).toMatchObject({ ok: false, error: { code: 'not_found' } });
    expect(await linkWorkLogThread(owner, wl(id), { url }, deps, request(), serializeTestWrite)).toMatchObject({ ok: true });
    expect(await putT3HostMapping(listedA, 'mbp', { environmentId: 'env-h' }, deps, request(), serializeTestWrite)).toMatchObject({ ok: false, error: { code: 'forbidden' } });
    expect(await putT3HostMapping(owner, 'mbp', { environmentId: 'env-h' }, deps, request(), serializeTestWrite)).toMatchObject({ ok: true });
    expect(await listT3HostMappings(listedA, deps)).toMatchObject({ ok: true, value: { items: [{ host: 'mbp', environmentId: 'env-h' }] } });
  });
});

describe('work log parent graph under concurrency', () => {
  it('never commits both halves of a two-node cycle', async () => {
    for (let round = 0; round < 6; round++) {
      const a = await created(`s-pair-a-${round}`);
      const b = await created(`s-pair-b-${round}`);
      const results = await Promise.all([setParent(a, b), setParent(b, a)]);
      expect(results.every(settledOrRejected), JSON.stringify(results)).toBe(true);
      expect(results.some((result) => result.ok)).toBe(true);
      const graph = await parents();
      expect(cycleFrom(graph, a) || cycleFrom(graph, b)).toBe(false);
    }
  });

  it('never closes a four-node cycle from two disjoint edges', async () => {
    for (let round = 0; round < 6; round++) {
      const [a, b, c, d] = await Promise.all(['a', 'b', 'c', 'd'].map((name) => created(`s-ring-${name}-${round}`)));
      if (a === undefined || b === undefined || c === undefined || d === undefined) throw new Error('missing ring node');
      expect(await setParent(b, c)).toMatchObject({ ok: true });
      expect(await setParent(d, a)).toMatchObject({ ok: true });
      const results = await Promise.all([setParent(a, b), setParent(c, d)]);
      expect(results.every(settledOrRejected), JSON.stringify(results)).toBe(true);
      expect(results.some((result) => result.ok)).toBe(true);
      const graph = await parents();
      expect([a, b, c, d].some((node) => cycleFrom(graph, node))).toBe(false);
    }
  });
});
