import { drizzle } from 'drizzle-orm/node-postgres';
import { PgDialect } from 'drizzle-orm/pg-core';
import pg from 'pg';
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import { catalogFixture } from '#core/testing/project-catalog.js';
import { serializeTestWrite, writeRequest } from '#core/testing/write.js';
import { catalogSnapshotSchema, writeProject } from '#core/index.js';
import * as schema from './schema.js';
import { createProjectCatalog } from './projects-repository.js';

const pool = new pg.Pool({ connectionString: 'postgresql://probe:probe@127.0.0.1:1/probe' });
const db = drizzle(pool, { schema });
const repository = createProjectCatalog(db);
const result = (rows: Record<string, unknown>[]) => ({ command: 'SELECT', rowCount: rows.length, oid: 0, fields: [], rows });
afterAll(async () => { await pool.end(); });
afterEach(() => { vi.restoreAllMocks(); });
const setup = async () => {
  const f = catalogFixture();
  await writeProject(f.ctx, 'create', null, { key: 'ONE', name: 'One' }, f.deps, writeRequest, serializeTestWrite);
  const plan = f.writes[0]; if (!plan) throw new Error('No plan');
  return { ...f, plan };
};
describe('catalog driver boundary', () => {
  it('reads one consistent snapshot and checks status references', async () => {
    const f = await setup();
    const execute = vi.spyOn(db, 'execute').mockResolvedValue(result([f.state]));
    expect(await repository.snapshot('tenant')).toEqual(f.state);
    execute.mockResolvedValue(result([]));
    expect(await repository.snapshot('absent')).toEqual(catalogSnapshotSchema.parse({ revision: 0, projects: [], statuses: [], sections: [] }));
    expect(await repository.statusReferences('tenant', 'status')).toBe(0);
    execute.mockResolvedValue(result([{ count: 3 }]));
    expect(await repository.statusReferences('tenant', 'status')).toBe(3);
  });
  it('binds all entity writes, revision fence, audit and receipts in one execute', async () => {
    const { plan } = await setup();
    const execute = vi.spyOn(db, 'execute').mockResolvedValue(result([{ outcome: 'applied', response: plan.response }]));
    expect(await repository.apply(plan, 0)).toMatchObject({ ok: true });
    expect(execute).toHaveBeenCalledTimes(1);
    const statement = execute.mock.calls[0]?.[0]; if (!statement || typeof statement === 'string') throw new Error('No SQL');
    const query = new PgDialect().sqlToQuery(statement.getSQL());
    for (const table of ['projects', 'statuses', 'sections', 'audit_events', 'idempotency_records']) expect(query.sql).toContain('INSERT INTO ' + table);
    expect(query.sql).toContain('catalog_version ='); expect(query.sql).toContain('FOR UPDATE');
    expect(query.sql).toContain('taskoid_assert_write_count');
  });
  it('normalizes only known rank collisions, preserves other infrastructure failures and binds task replacement into the same statement', async () => {
    const { plan } = await setup();
    const execute = vi.spyOn(db, 'execute').mockRejectedValue({ cause: { code: '23505', constraint: 'statuses_project_rank_uidx' } });
    expect(await repository.apply(plan, 0)).toMatchObject({ ok: false, error: { details: { reason: 'rank_collision' } } });
    for (const error of [null, 'offline', new Error('offline'), { code: '23505', constraint: 'other' }]) {
      execute.mockRejectedValue(error);
      await expect(repository.apply(plan, 0)).rejects.toEqual(error);
    }
    execute.mockResolvedValue(result([{ outcome: 'applied', response: plan.response }]));
    expect(await repository.apply(plan, 0)).toMatchObject({ ok: true });
  });
  it('replays live receipts and never consumes preview keys or repeats expired writes', async () => {
    const { plan } = await setup();
    const execute = vi.spyOn(db, 'execute');
    expect(await repository.replay('tenant', writeRequest)).toEqual({ ok: true, value: null });
    const request = { ...writeRequest, idempotencyKey: 'key' };
    expect(await repository.replay('tenant', { ...request, dryRun: true })).toEqual({ ok: true, value: null });
    expect(execute).not.toHaveBeenCalled();
    execute.mockResolvedValue(result([]));
    expect(await repository.replay('tenant', request)).toEqual({ ok: true, value: null });
    const row = { request_hash: request.requestHash, state: 'completed', fresh: true, response: plan.response };
    execute.mockResolvedValue(result([row]));
    expect(await repository.replay('tenant', request)).toEqual({ ok: true, value: { response: plan.response, replayed: true } });
    for (const [patch, code] of [[{ request_hash: 'different' }, 'idempotency_key_reused'], [{ state: 'in_progress' }, 'idempotency_in_progress'], [{ fresh: false }, 'conflict']] as const) {
      execute.mockResolvedValue(result([{ ...row, ...patch }]));
      expect(await repository.replay('tenant', request)).toMatchObject({ ok: false, error: { code } });
    }
  });
});

it('maps precisely the live label-name unique constraint to conflict', async () => {
  const { plan } = await setup();
  vi.spyOn(db, 'execute').mockRejectedValue({ cause: { code: '23505', constraint: 'labels_live_name_uidx' } });
  expect(await repository.apply(plan, 0)).toMatchObject({ ok: false, error: { code: 'conflict', message: 'Label name is already in use' } });
});
it('uses an empty domain plan for receipt-only writes with a revision fence and resulting ID', async () => {
  const { plan } = await setup();
  const execute = vi.spyOn(db, 'execute').mockResolvedValue(result([{ outcome: 'applied', response: plan.response }]));
  expect(await repository.recordReceipt('tenant', 3, ['tsk-existing'], { ...writeRequest, idempotencyKey: 'receipt' }, plan.response)).toMatchObject({ ok: true, value: { replayed: false } });
  expect(execute).toHaveBeenCalledTimes(1);
  const statement = execute.mock.calls[0]?.[0];
  if (!statement || typeof statement === 'string') throw new Error('Missing SQL');
  const query = new PgDialect().sqlToQuery(statement.getSQL());
  expect(query.sql).toContain('FOR UPDATE');
  expect(query.sql).not.toContain('INSERT INTO tasks');
  expect(query.params).toContain(JSON.stringify(['tsk-existing']));
  expect(query.sql).toContain('FROM eligible WHERE');
});
it.each([
  {}, { taskProjectId: 'project' }, { taskStatusId: 'status' }, { taskSectionId: 'section' }, { taskLabelId: 'label' },
  { taskCreate: { projectId: 'project', labelIds: ['label'], assigneeActorId: 'actor', externalRefs: [{ source: 'source', id: 'external' }] } },
  { taskCreate: { labelIds: [], assigneeActorId: null, externalRefs: [] } }, { reservedTaskKeys: true },
])('binds scoped snapshot reads into one statement: %j', async (selection) => {
  const execute = vi.spyOn(db, 'execute').mockResolvedValue(result([]));
  await repository.snapshot('tenant', selection);
  expect(execute).toHaveBeenCalledTimes(1);
  const statement = execute.mock.calls[0]?.[0];
  if (!statement || typeof statement === 'string') throw new Error('Missing SQL');
  const query = new PgDialect().sqlToQuery(statement.getSQL());
  expect(query.params).toContain('tenant');
  expect(query.sql).toContain('catalog_version AS revision');
  if (!('taskProjectId' in selection || 'taskStatusId' in selection || 'taskSectionId' in selection || 'taskLabelId' in selection) && !('taskCreate' in selection && selection.taskCreate.externalRefs.length)) {
    expect(query.sql).toContain('AND deleted_at IS NULL AND false');
  }
});

it('checks name collisions and catalog revision in one database snapshot', async () => {
  const execute = vi.spyOn(db, 'execute').mockResolvedValue(result([{ collision: true }]));
  expect(await repository.labelNameExists('tenant', 'Urgent', 'label', 3)).toBe(true);
  execute.mockResolvedValue(result([{ collision: false }]));
  expect(await repository.labelNameExists('tenant', 'Urgent', 'label', 3)).toBe(false);
  execute.mockResolvedValue(result([]));
  expect(await repository.labelNameExists('tenant', 'Urgent', 'label', 3)).toBeNull();
  const statement = execute.mock.calls[0]?.[0];
  if (!statement || typeof statement === 'string') throw new Error('Missing SQL');
  const query = new PgDialect().sqlToQuery(statement.getSQL());
  expect(query.sql).toContain('catalog_version =');
  expect(query.sql).toContain('lower(name) = lower(');
  expect(query.params).toContain(3);
});

it('aggregates only bounded fields for cascades and updates them without rewriting task bodies', async () => {
  const execute = vi.spyOn(db, 'execute').mockResolvedValue(result([]));
  await repository.snapshot('tenant', { taskLabelId: 'label' });
  const statement = execute.mock.calls[0]?.[0];
  if (!statement || typeof statement === 'string') throw new Error('Missing SQL');
  const query = new PgDialect().sqlToQuery(statement.getSQL());
  const taskProjection = query.sql.split('AS tasks,')[0];
  expect(taskProjection).toContain('AND deleted_at IS NULL AND false');
  const cascadeProjection = query.sql.split('AS tasks,')[1]?.split('AS "cascadeTasks"')[0];
  expect(cascadeProjection).toContain('label_ids @>');
  expect(cascadeProjection).not.toContain('description');
  expect(cascadeProjection).not.toContain('external_refs');
  const { plan } = await setup();
  execute.mockResolvedValue(result([{ outcome: 'applied', response: plan.response }]));
  await repository.apply(plan, 0);
  const write = execute.mock.calls[1]?.[0];
  if (!write || typeof write === 'string') throw new Error('Missing SQL');
  const writeQuery = new PgDialect().sqlToQuery(write.getSQL());
  const update = writeQuery.sql.split('updated_task AS (')[1]?.split('written_task AS (')[0];
  expect(update).toContain('UPDATE tasks t SET');
  expect(update).not.toContain('description');
  expect(update).not.toContain('external_refs');
  expect(writeQuery.sql).toContain('UNION ALL SELECT id FROM updated_task');
});
