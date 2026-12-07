import { drizzle } from 'drizzle-orm/node-postgres';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { decodePublicId } from '@taskoid/domain';
import { envelopeSchema, labelWireSchema, projectWireSchema, quickAddOutputSchema, tasksListOutputSchema } from '@taskoid/contract';
import { createProjectCatalog } from '#adapters/db/projects-repository.js';
import { createWorkspaceRepository } from '#adapters/db/workspace-repository.js';
import { createTaskRepository } from '#adapters/db/tasks-repository.js';
import { createTenantAccessReader, createTenantRepository } from '#adapters/db/repositories.js';
import { createUuidV7Generator } from '#adapters/db/uuid-v7.js';
import * as schema from '#adapters/db/schema.js';
import { baseDeps } from './testing.js';
import { buildApp } from './app.js';

const base = process.env['DATABASE_URL'] ?? 'postgresql://taskoid:taskoid@localhost:46354/taskoid';
const url = new URL(base); url.pathname = '/taskoid_quick_itest';
const admin = new pg.Client({ connectionString: base });
const pool = new pg.Pool({ connectionString: url.toString() });
const db = drizzle(pool, { schema });
const deps = baseDeps();
deps.ids = createUuidV7Generator();
deps.catalog = createProjectCatalog(db); deps.tasks = createTaskRepository(db); deps.workspaces = createWorkspaceRepository(db);
deps.tenants = createTenantRepository(db); deps.tenantAccess = createTenantAccessReader(db);
deps.authPort = { getAuthenticatedUser: async () => ({ userId: 'writer', email: 'writer@example.test', name: 'Writer', emailVerified: true, sessionId: 'test-session' }) };
const app = buildApp(deps);
const tenantId = 'quick-tests';
const REFERENCE = '2026-11-29T18:30:00+01:00';
const send = (path: string, method = 'GET', body?: unknown, extra: Record<string, string> = {}) =>
  app.request(path, { method, headers: { 'x-tenant': tenantId, 'content-type': 'application/json', ...extra }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
const quick = async (body: Record<string, unknown>, query = '', extra: Record<string, string> = {}) => {
  const response = await send('/api/v1/tasks/quick' + query, 'POST', { referenceInstant: REFERENCE, ...body }, extra);
  return { response, body: envelopeSchema(quickAddOutputSchema).parse(await response.json()) };
};
let kamperId = '';

beforeAll(async () => {
  await admin.connect();
  await admin.query('DROP DATABASE IF EXISTS taskoid_quick_itest WITH (FORCE)');
  await admin.query('CREATE DATABASE taskoid_quick_itest');
  await migrate(db, { migrationsFolder: 'server/drizzle' });
}, 30_000);
beforeEach(async () => {
  await pool.query('DELETE FROM tenants WHERE id=$1', [tenantId]);
  await pool.query("INSERT INTO tenants(id,slug,name,created_at,timezone,locale) VALUES($1,$1,'Quick tests','2026-01-01T00:00:00.000Z','Europe/Warsaw','pl')", [tenantId]);
  await pool.query("INSERT INTO actors(id,tenant_id,kind,display_name,user_id) VALUES('019b0000-0000-7000-8000-000000000001',$1,'human','Writer','writer')", [tenantId]);
  await pool.query("INSERT INTO tenant_admins(id,tenant_id,user_id,role) VALUES('quick-grant',$1,'writer','owner')", [tenantId]);
  const project = envelopeSchema(projectWireSchema).parse(await (await send('/api/v1/projects', 'POST', { key: 'KMP', name: 'Kamper' })).json());
  if (!project.ok) throw new Error(JSON.stringify(project));
  kamperId = project.data.id;
  expect(envelopeSchema(labelWireSchema).parse(await (await send('/api/v1/labels', 'POST', { name: 'Pilne' })).json()).ok).toBe(true);
});
afterAll(async () => { await pool.end(); await admin.query('DROP DATABASE IF EXISTS taskoid_quick_itest'); await admin.end(); });

describe('US-025 quick add over POST /api/v1/tasks/quick', () => {
  it('previews "Kupić uszczelkę jutro o 10 #Kamper p2" as due tomorrow 10:00 Europe/Warsaw, project Kamper, p2 and writes nothing', async () => {
    const { response, body } = await quick({ text: 'Kupić uszczelkę jutro o 10 #Kamper p2' });
    expect(response.status).toBe(200);
    expect(body).toMatchObject({ ok: true, data: { mode: 'preview', preview: {
      task: { title: 'Kupić uszczelkę', projectId: kamperId, priority: 2, due: { kind: 'instant', at: '2026-11-30T09:00:00.000Z', tz: 'Europe/Warsaw' } },
      tokens: [{ kind: 'date', text: 'jutro o 10' }, { kind: 'project', text: '#Kamper' }, { kind: 'priority', text: 'p2' }],
      resolutions: [{ kind: 'project', status: 'resolved', id: kamperId, name: 'Kamper' }], blockers: [],
    } } });
    expect((await pool.query('SELECT count(*)::int AS n FROM tasks WHERE tenant_id=$1', [tenantId])).rows).toEqual([{ n: 0 }]);
  });

  it('keeps an unrecognized recurrence in the title with a not-recognized chip and never creates a silent one-off', async () => {
    const preview = await quick({ text: 'Spotkanie co drugi czwartek miesiąca' });
    expect(preview.body).toMatchObject({ ok: true, data: { mode: 'preview', preview: {
      task: { title: 'Spotkanie co drugi czwartek miesiąca', due: null },
      tokens: [{ kind: 'recurrence', recognized: false, rule: null, text: 'co drugi czwartek miesiąca' }],
      blockers: [{ code: 'recurrence_not_recognized', text: 'co drugi czwartek miesiąca' }],
    } } });
    const refused = await quick({ text: 'Spotkanie co drugi czwartek miesiąca', mode: 'create' });
    expect(refused.response.status).toBe(400);
    expect(refused.body).toMatchObject({ ok: false, code: 'validation', details: { reason: 'quick_add_unresolved', blockers: [{ code: 'recurrence_not_recognized' }] } });
    expect((await pool.query('SELECT count(*)::int AS n FROM tasks WHERE tenant_id=$1', [tenantId])).rows).toEqual([{ n: 0 }]);
    const confirmed = await quick({ text: 'Spotkanie co drugi czwartek miesiąca', mode: 'create', acceptOneOff: true });
    expect(confirmed.body).toMatchObject({ ok: true, data: { mode: 'create', task: { title: 'Spotkanie co drugi czwartek miesiąca', due: null } } });
  });

  it('creates with resolved names, stores the parse metadata and writes one audit event', async () => {
    const { body } = await quick({ text: 'Kupić uszczelkę jutro o 10 #kamper @pilne p2 na 45 min', mode: 'create' });
    if (!body.ok || 'dryRun' in body.data || body.data.mode !== 'create') throw new Error(JSON.stringify(body));
    expect(body.data.task).toMatchObject({ ref: 'KMP-1', title: 'Kupić uszczelkę', priority: 2, durationMinutes: 45, projectId: kamperId, due: { kind: 'instant', at: '2026-11-30T09:00:00.000Z', tz: 'Europe/Warsaw' } });
    const taskId = decodePublicId('tsk', body.data.task.id);
    const stored = await pool.query('SELECT original_text, parser_version, locale, reference_instant, timezone, tokens FROM task_quick_adds WHERE task_id=$1', [taskId]);
    expect(stored.rows).toEqual([{ original_text: 'Kupić uszczelkę jutro o 10 #kamper @pilne p2 na 45 min', parser_version: '1', locale: 'pl', reference_instant: new Date('2026-11-29T17:30:00.000Z'), timezone: 'Europe/Warsaw', tokens: body.data.preview.metadata.tokens }]);
    expect((await pool.query("SELECT action FROM audit_events WHERE tenant_id=$1 AND entity_type='task'", [tenantId])).rows).toEqual([{ action: 'task.create' }]);
  });

  it('replays an Idempotency-Key, rejects a reused key with another body and honours dryRun', async () => {
    const key = { 'Idempotency-Key': 'quick-replay' };
    const first = await quick({ text: 'Raz #Kamper', mode: 'create' }, '', key);
    const second = await quick({ text: 'Raz #Kamper', mode: 'create' }, '', key);
    expect(second.response.headers.get('Idempotent-Replayed')).toBe('true');
    expect(second.body).toEqual(first.body);
    expect((await quick({ text: 'Dwa #Kamper', mode: 'create' }, '', key)).response.status).toBe(422);
    const dry = await quick({ text: 'Podgląd #Kamper', mode: 'create' }, '?dryRun=true');
    expect(dry.body).toMatchObject({ ok: true, data: { dryRun: true, result: { mode: 'create', task: { title: 'Podgląd', ref: 'KMP-2' } }, changes: expect.arrayContaining([expect.objectContaining({ entity: 'task', field: 'title', after: 'Podgląd' })]) } });
    expect((await pool.query('SELECT title FROM tasks WHERE tenant_id=$1 ORDER BY created_at', [tenantId])).rows).toEqual([{ title: 'Raz' }]);
    expect((await pool.query('SELECT count(*)::int AS n FROM task_quick_adds WHERE tenant_id=$1', [tenantId])).rows).toEqual([{ n: 1 }]);
  });

  it('reports unknown names in the preview and refuses to create them', async () => {
    const preview = await quick({ text: 'Olej #Garaż @nowa' });
    expect(preview.body).toMatchObject({ ok: true, data: { preview: { blockers: [{ code: 'unknown_name', text: '#Garaż' }, { code: 'unknown_name', text: '@nowa' }] } } });
    expect((await quick({ text: 'Olej #Garaż @nowa', mode: 'create' })).response.status).toBe(400);
    expect((await pool.query("SELECT count(*)::int AS n FROM projects WHERE tenant_id=$1 AND name='Garaż'", [tenantId])).rows).toEqual([{ n: 0 }]);
  });

  it('lists the Today and Upcoming building blocks through GET /tasks day filters', async () => {
    for (const text of ['Dzisiejsze dziś o 23:30', 'Jutrzejsze jutro', 'Z terminem {jutro}', 'Zaległe 2026-11-20']) expect((await quick({ text, mode: 'create' })).body.ok).toBe(true);
    const titles = async (query: string) => {
      const parsed = envelopeSchema(tasksListOutputSchema).parse(await (await send('/api/v1/tasks?' + query)).json());
      return parsed.ok ? parsed.data.items.map((task) => task.title) : parsed;
    };
    expect(await titles('dueFrom=2026-11-29&dueTo=2026-11-29&open=true')).toEqual(['Dzisiejsze']);
    expect(await titles('dueTo=2026-11-28&open=true')).toEqual(['Zaległe']);
    expect(await titles('deadlineFrom=2026-11-30&deadlineTo=2026-11-30')).toEqual(['Z terminem']);
    expect(await titles('dueFrom=2026-11-29&dueTo=2026-12-05')).toEqual(['Dzisiejsze', 'Jutrzejsze']);
    expect(await titles('hasDue=false')).toEqual(['Z terminem']);
    expect((await send('/api/v1/tasks?dueFrom=jutro')).status).toBe(400);
    expect((await send('/api/v1/tasks?dueFrom=0000-01-01')).status).toBe(400);
    expect(await titles('open=false')).toEqual([]);
  });

  it('stores a zone alias as its canonical id so Postgres reads the same local day as the server', async () => {
    const created = await quick({ text: 'Lot jutro o 23:30', mode: 'create', timezone: 'US/Pacific-New' });
    expect(created.body).toMatchObject({ ok: true, data: { task: { due: { kind: 'instant', at: '2026-12-01T07:30:00.000Z', tz: 'America/Los_Angeles' } } } });
    expect((await send('/api/v1/tasks', 'POST', { title: 'Lato', due: { kind: 'instant', at: '2027-07-01T07:30:00.000Z', tz: 'PST' } })).status).toBe(200);
    const titles = async (query: string) => {
      const response = await send('/api/v1/tasks?' + query);
      const parsed = envelopeSchema(tasksListOutputSchema).parse(await response.json());
      return parsed.ok ? parsed.data.items.map((task) => task.title) : response.status;
    };
    expect(await titles('dueFrom=2026-11-30&dueTo=2026-11-30')).toEqual(['Lot']);
    expect(await titles('dueFrom=2027-07-01&dueTo=2027-07-01')).toEqual(['Lato']);
    expect((await pool.query("SELECT DISTINCT due->>'tz' AS tz FROM tasks WHERE tenant_id=$1", [tenantId])).rows).toEqual([{ tz: 'America/Los_Angeles' }]);
  });

  it('filters rows stored before the year and zone rules by the same local day the API reads back', async () => {
    for (const title of ['Stary rok', 'Stara strefa', 'Stary termin']) expect((await send('/api/v1/tasks', 'POST', { title })).status).toBe(200);
    const legacy = async (title: string, column: 'due' | 'deadline', spec: unknown) =>
      pool.query(`UPDATE tasks SET ${column}=$3::jsonb WHERE tenant_id=$1 AND title=$2`, [tenantId, title, JSON.stringify(spec)]);
    await legacy('Stary rok', 'due', { kind: 'date', date: '0000-01-01' });
    await legacy('Stara strefa', 'due', { kind: 'instant', at: '2027-07-01T07:30:00Z', tz: 'PST' });
    await legacy('Stary termin', 'deadline', { kind: 'instant', at: '0000-12-31T23:30:00Z', tz: 'UTC' });
    const titles = async (query: string) => {
      const response = await send('/api/v1/tasks?' + query);
      const parsed = envelopeSchema(tasksListOutputSchema).parse(await response.json());
      return parsed.ok ? parsed.data.items.map((task) => task.title) : response.status;
    };
    expect(await titles('dueFrom=2027-07-01&dueTo=2027-07-01')).toEqual(['Stara strefa']);
    expect(await titles('dueFrom=2027-06-30&dueTo=2027-06-30')).toEqual([]);
    expect(await titles('dueTo=0001-01-01')).toEqual(['Stary rok']);
    expect(await titles('deadlineFrom=0001-01-01')).toEqual([]);
    expect(await titles('deadlineTo=2026-01-01')).toEqual(['Stary termin']);
    const read = envelopeSchema(tasksListOutputSchema).parse(await (await send('/api/v1/tasks?dueFrom=2027-07-01')).json());
    expect(read.ok ? read.data.items[0]?.due : null).toEqual({ kind: 'instant', at: '2027-07-01T07:30:00Z', tz: 'America/Los_Angeles' });
  });

  it('places an instant on the local day the runtime zone rules give, even where PostgreSQL reads the zone differently', async () => {
    const due = { kind: 'instant', at: '2027-04-01T03:30:00Z', tz: 'SystemV/AST4ADT' };
    expect((await pool.query(`SELECT ($1::timestamptz AT TIME ZONE 'SystemV/AST4ADT')::date::text AS day`, [due.at])).rows).toEqual([{ day: '2027-04-01' }]);
    const created = await send('/api/v1/tasks', 'POST', { title: 'Strefa SystemV', due });
    expect(created.status).toBe(200);
    const listed = async (query: string) => {
      const parsed = envelopeSchema(tasksListOutputSchema).parse(await (await send('/api/v1/tasks?' + query)).json());
      return parsed.ok ? parsed.data.items.filter((task) => task.title === 'Strefa SystemV').map((task) => task.due) : null;
    };
    expect(await listed('dueFrom=2027-03-31&dueTo=2027-03-31')).toEqual([due]);
    expect(await listed('dueFrom=2027-04-01&dueTo=2027-04-01')).toEqual([]);
    expect(await listed('dueFrom=0001-01-01&dueTo=9999-12-31')).toHaveLength(1);
  });

  it('matches extreme +14 and -11 IANA offsets on the expected local day in PostgreSQL', async () => {
    const eastDue = { kind: 'instant', at: '2027-03-31T10:00:00Z', tz: 'Pacific/Kiritimati' };
    const westDue = { kind: 'instant', at: '2027-04-01T10:30:00Z', tz: 'Pacific/Pago_Pago' };
    expect((await send('/api/v1/tasks', 'POST', { title: 'Kiritimati', due: eastDue })).status).toBe(200);
    expect((await send('/api/v1/tasks', 'POST', { title: 'Pago Pago', due: westDue })).status).toBe(200);
    const titles = async (query: string) => {
      const parsed = envelopeSchema(tasksListOutputSchema).parse(await (await send('/api/v1/tasks?' + query)).json());
      return parsed.ok ? parsed.data.items.map((task) => task.title) : [];
    };
    expect(await titles('dueFrom=2027-04-01&dueTo=2027-04-01')).toEqual(['Kiritimati']);
    expect(await titles('dueTo=2027-03-31')).toEqual(['Pago Pago']);
    expect(await titles('dueFrom=2027-03-31&dueTo=2027-03-31')).toEqual(['Pago Pago']);
    expect(await titles('dueFrom=2027-04-01')).toEqual(['Kiritimati']);
  });

});
