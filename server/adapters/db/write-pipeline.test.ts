import { drizzle } from 'drizzle-orm/node-postgres';
import { PgDialect } from 'drizzle-orm/pg-core';
import pg from 'pg';
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import { taskWrite } from '#core/testing/write.js';
import * as schema from './schema.js';
import { createTaskRepository } from './tasks-repository.js';

const pool = new pg.Pool({ connectionString: 'postgresql://probe:probe@127.0.0.1:1/probe' });
const db = drizzle(pool, { schema });
const plan = taskWrite({ id: '018f1234-5678-7000-8000-000000000001', tenantId: 'tenant', title: 'Task', createdBy: 'user', createdAt: '2026-11-24T00:00:00.000Z' });
afterAll(async () => { await pool.end(); });
afterEach(() => { vi.restoreAllMocks(); });
const driverResult = (outcome: string, response: unknown = null) => ({ command: 'SELECT', rowCount: 1, oid: 0, fields: [], rows: [{ outcome, response }] });

describe('atomic write driver boundary', () => {
  it('applies domain rows audit counters events and completed receipts in exactly one parameterized execute', async () => {
    const execute = vi.spyOn(db, 'execute').mockResolvedValue(driverResult('applied', plan.response));
    expect(await createTaskRepository(db).apply(plan)).toEqual({ ok: true, value: { response: plan.response, replayed: false } });
    expect(execute).toHaveBeenCalledTimes(1);
    const statement = execute.mock.calls[0]?.[0];
    if (!statement || typeof statement === 'string') throw new Error('Expected SQL wrapper');
    const query = new PgDialect().sqlToQuery(statement.getSQL());
    for (const table of ['tasks', 'audit_events', 'audit_counters', 'idempotency_records']) expect(query.sql).toContain('INSERT INTO ' + table);
    expect(query.sql).toContain('pg_try_advisory_xact_lock');
    expect(query.sql).toContain('ON CONFLICT (tenant_id, principal, key) DO NOTHING');
    expect(query.sql).not.toContain(plan.tenantId + "'");
  });
  it('returns the stored replay response unchanged', async () => {
    vi.spyOn(db, 'execute').mockResolvedValue(driverResult('replay', plan.response));
    expect(await createTaskRepository(db).apply(plan)).toEqual({ ok: true, value: { response: plan.response, replayed: true } });
  });
  it.each([['reused', 'idempotency_key_reused'], ['busy', 'idempotency_in_progress'], ['expired', 'conflict']])('maps %s to %s', async (outcome, code) => {
    vi.spyOn(db, 'execute').mockResolvedValue(driverResult(outcome ?? 'busy'));
    expect(await createTaskRepository(db).apply(plan)).toMatchObject({ ok: false, error: { code } });
  });
  it('rejects a plan without one audit entry per row before driver access', async () => {
    const execute = vi.spyOn(db, 'execute');
    await expect(createTaskRepository(db).apply({ ...plan, audit: [] })).rejects.toThrow('Every planned row');
    await expect(createTaskRepository(db).apply({ ...plan, rows: [] })).rejects.toThrow('Every planned row');
    expect(execute).not.toHaveBeenCalled();
  });
  it('refuses absent driver outcomes and missing completed responses', async () => {
    const execute = vi.spyOn(db, 'execute').mockResolvedValue({ command: 'SELECT', rowCount: 0, oid: 0, fields: [], rows: [] });
    await expect(createTaskRepository(db).apply(plan)).rejects.toThrow('no outcome');
    execute.mockResolvedValue(driverResult('applied'));
    await expect(createTaskRepository(db).apply(plan)).rejects.toThrow('no response');
  });
});
