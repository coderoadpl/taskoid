import { drizzle } from 'drizzle-orm/node-postgres';
import { PgDialect } from 'drizzle-orm/pg-core';
import pg from 'pg';
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import { catalogFixture } from '#core/testing/project-catalog.js';
import { serializeTestWrite, writeRequest } from '#core/testing/write.js';
import { writeProject } from '#core/index.js';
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
    expect(await repository.snapshot('absent')).toEqual({ revision: 0, projects: [], statuses: [], sections: [] });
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
  it('normalizes only known rank collisions, preserves other infrastructure failures and fences unwired task replacement', async () => {
    const { plan } = await setup();
    const execute = vi.spyOn(db, 'execute').mockRejectedValue({ cause: { code: '23505', constraint: 'statuses_project_rank_uidx' } });
    expect(await repository.apply(plan, 0)).toMatchObject({ ok: false, error: { details: { reason: 'rank_collision' } } });
    for (const error of [null, 'offline', new Error('offline'), { code: '23505', constraint: 'other' }]) {
      execute.mockRejectedValue(error);
      await expect(repository.apply(plan, 0)).rejects.toEqual(error);
    }
    execute.mockResolvedValue(result([{ count: 1 }]));
    expect(await repository.apply(plan, 0, { from: 'a', to: 'b' })).toMatchObject({ ok: false, error: { code: 'conflict' } });
    execute.mockResolvedValueOnce(result([{ count: 0 }])).mockResolvedValueOnce(result([{ outcome: 'applied', response: plan.response }]));
    expect(await repository.apply(plan, 0, { from: 'a', to: 'b' })).toMatchObject({ ok: true });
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
