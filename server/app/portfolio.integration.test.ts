import { drizzle } from 'drizzle-orm/node-postgres';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { Hono } from 'hono';
import pg from 'pg';
import { z } from 'zod';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { API_ROUTES } from '@taskoid/contract';
import { encodePublicId, type Identity } from '@taskoid/domain';
import { createPortfolioRepository } from '#adapters/db/portfolio-repository.js';
import * as schema from '#adapters/db/schema.js';
import { epics, projects, statuses, tasks, taskRelations, tenants, workLogs, workLogTasks } from '#adapters/db/schema.js';
import { baseDeps } from './testing.js';
import { registerPortfolioRoute } from './portfolio-route.js';

const database = 'taskoid_portfolio_itest';
const base = process.env['DATABASE_URL'] ?? 'postgresql://taskoid:taskoid@localhost:46354/taskoid';
const url = new URL(base);
url.pathname = `/${database}`;
const admin = new pg.Client({ connectionString: base });
const pool = new pg.Pool({ connectionString: url.toString() });
const db = drizzle(pool, { schema });
const tenantId = 'portfolio-tests';
const uuid = (n: number) => `019b0000-0000-7000-8000-${String(n).padStart(12, '0')}`;
const workspaceId = uuid(1);
const actorId = uuid(2);
const createdAt = new Date('2026-11-25T10:00:00Z');
const regionBoundary = new Date('2026-12-01T23:15:00Z');
const key = (n: number) => `P${String.fromCharCode(65 + Math.floor(n / 26))}${String.fromCharCode(65 + n % 26)}`;
const projectId = (n: number) => uuid(100 + n);
const statusId = (n: number) => uuid(200 + n);
const epicId = (n: number) => uuid(1000 + n);
const taskId = (n: number) => uuid(2000 + n);
const workLogId = (n: number) => uuid(4000 + n);
const rank = (n: number) => `a${String(n).padStart(3, '0')}x`;
const sequence = (n: number) => Array.from({ length: n }, (_, i) => i);
const identity: Identity = {
  userId: 'owner', email: 'owner@example.test', name: 'Owner', emailVerified: true, tenantId, tenantSlug: tenantId, tenantName: 'Portfolio', staffRole: 'owner', memberId: null, actor: null,
};

const route = API_ROUTES.portfolio;
const envelope = z.object({ ok: z.literal(true), data: route.contract.output });
const read = (grant: Partial<Identity> = {}, from = '2026-11-01', to = '2026-12-31') => {
  const app = new Hono<{ Variables: { identity: Identity; sessionId: string | null } }>();
  app.use('*', async (c, next) => { c.set('identity', { ...identity, ...grant }); await next(); });
  registerPortfolioRoute(app, { ...baseDeps(), clock: { nowIso: () => '2026-12-03T11:00:00Z' }, portfolio: createPortfolioRepository(db) });
  return app.request(`${route.path}?from=${from}&to=${to}`);
};

beforeAll(async () => {
  await admin.connect();
  await admin.query('DROP DATABASE IF EXISTS taskoid_portfolio_itest WITH (FORCE)');
  await admin.query('CREATE DATABASE taskoid_portfolio_itest');
  await migrate(db, { migrationsFolder: 'server/drizzle' });
  const projectRows = sequence(30);
  const epicRows = sequence(600);
  const logRows = sequence(2000);
  await db.insert(tenants).values([
    { id: tenantId, slug: tenantId, publicId: workspaceId, name: 'Portfolio', createdAt: createdAt.toISOString(), timezone: 'Europe/Warsaw' },
    { id: 'foreign-tenant', slug: 'foreign-tenant', name: 'Foreign', createdAt: createdAt.toISOString() },
  ]);
  await db.insert(projects).values([
    ...projectRows.map((n) => ({ id: projectId(n), tenantId, key: key(n), name: `Project ${n}`, createdAt, updatedAt: createdAt })),
    { id: projectId(30), tenantId, key: 'ARC', name: 'Archived', archivedAt: createdAt },
    { id: projectId(31), tenantId: 'foreign-tenant', key: 'FOR', name: 'Foreign' },
  ]);
  await db.insert(statuses).values(projectRows.map((n): typeof statuses.$inferInsert => ({ id: statusId(n), tenantId, projectId: projectId(n), name: 'Started', rank: 'a1', category: 'started' })));
  await db.insert(epics).values(epicRows.map((n) => ({
    id: epicId(n), tenantId, workspaceId, refNumber: n + 1, name: `Epic ${n + 1}`, color: 'gray', rank: rank(n),
    state: 'active', startOn: '2026-11-25', targetOn: '2026-12-15', createdAt, updatedAt: createdAt, createdByActorId: actorId, updatedByActorId: actorId,
  })));
  const taskRows = epicRows.map((n): typeof tasks.$inferInsert => {
    const p = Math.floor(n / 20);
    return {
      id: taskId(n), tenantId, workspaceId, projectId: projectId(p), statusId: statusId(p), statusCategory: 'started',
      ref: `${key(p)}-${n + 1}`, title: `Task ${n}`, rank: rank(n), createdAt, updatedAt: createdAt, createdBy: 'owner',
      createdByActorId: actorId, updatedByActorId: actorId, epicId: epicId(n), epicLinkSeq: BigInt(n + 1),
    };
  });
  const firstRoot = taskRows[0];
  if (!firstRoot) throw new Error('Missing fixture root task');
  await db.insert(tasks).values(taskRows);
  await db.insert(tasks).values({ ...firstRoot, id: taskId(600), parentId: taskId(0), ref: `${key(0)}-601`, title: 'Linked subtask', rank: rank(600) });
  await db.insert(taskRelations).values({
    id: uuid(7000), tenantId, workspaceId, kind: 'blocks', fromTaskId: taskId(20), toTaskId: taskId(0), createdByActorId: actorId, createdAt,
  });
  for (const offset of [0, 1000]) {
    const batch = logRows.slice(offset, offset + 1000);
    await db.insert(workLogs).values(batch.map((n): typeof workLogs.$inferInsert => ({
      id: workLogId(n), tenantId, projectId: projectId(Math.floor((n % 600) / 20)), agentKind: 't3-code',
      state: n === 0 ? 'active' : 'ended', startedAt: n === 0 ? regionBoundary : createdAt, lastActivityAt: n === 0 ? regionBoundary : createdAt,
      host: 'dev-host', nativeSessionId: `native-${n}`, t3ThreadId: `thread-${n}`, t3EnvironmentId: 'environment',
    })));
    await db.insert(workLogTasks).values(batch.map((n) => ({ tenantId, workLogId: workLogId(n), taskId: taskId(n % 600) })));
  }
  await db.insert(workLogTasks).values({ tenantId, workLogId: workLogId(0), taskId: taskId(600) });
}, 30_000);

afterAll(async () => { await pool.end(); await admin.query('DROP DATABASE IF EXISTS taskoid_portfolio_itest'); await admin.end(); });

it('serves 30 projects, 20 epics per project and all 2,000 WorkLog ticks within one second', async () => {
  const start = performance.now();
  const response = await read();
  expect(response.status).toBe(200);
  const json: unknown = await response.json();
  const elapsed = performance.now() - start;
  const { data } = envelope.parse(json);
  expect(data.projects).toHaveLength(31);
  expect(data.projects.find((p) => p.key === 'INB')?.epics).toEqual([]);
  expect(data.projects.filter((p) => p.key !== 'INB').every((p) => p.epics.length === 20)).toBe(true);
  expect(data.projects.flatMap((p) => p.epics.flatMap((e) => e.ticks))).toHaveLength(2000);
  expect(data.projects.find((p) => p.key === key(0))?.epics.find((e) => e.ref === 'E-1')?.blocked).toBe(true);
  expect(elapsed, `Portfolio read took ${elapsed.toFixed(1)} ms`).toBeLessThan(1000);
});

it('filters dates in the workspace timezone and suppresses rows and blockers from inaccessible projects', async () => {
  const response = await read({ projectAccess: { mode: 'listed', projectIds: [projectId(0)] } }, '2026-12-02', '2026-12-02');
  const { data } = envelope.parse(await response.json());
  expect(data.projects.map((p) => p.id)).toEqual([encodePublicId('prj', projectId(0))]);
  expect(data.unassignedEpics).toEqual([]);
  expect(data.projects[0]?.epics[0]?.blocked).toBe(false);
  expect(data.projects[0]?.epics.flatMap((e) => e.ticks)).toMatchObject([
    { workLogId: encodePublicId('wl', workLogId(0)), state: 'active', t3ThreadId: 'thread-0', t3EnvironmentId: 'environment' },
  ]);
});
