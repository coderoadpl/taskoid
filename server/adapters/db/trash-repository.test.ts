import { drizzle } from 'drizzle-orm/node-postgres';
import { PgDialect } from 'drizzle-orm/pg-core';
import pg from 'pg';
import { afterAll, afterEach, describe, expect, it, vi, type MockInstance } from 'vitest';
import { encodePublicId } from '@taskoid/domain';
import * as schema from './schema.js';
import { createMaintenanceRepository, createTrashRepository } from './trash-repository.js';

const pool = new pg.Pool({ connectionString: 'postgresql://probe:probe@127.0.0.1:1/probe' });
const db = drizzle(pool, { schema });
afterAll(async () => { await pool.end(); });
afterEach(() => { vi.restoreAllMocks(); });
const result = (rows: Record<string, unknown>[]) => ({ command: 'SELECT', rowCount: rows.length, oid: 0, fields: [], rows });
const sqlAt = (execute: MockInstance<typeof db.execute>, call: number) => {
  const statement = execute.mock.calls[call]?.[0];
  if (!statement || typeof statement === 'string') throw new Error('Expected SQL wrapper');
  return new PgDialect().sqlToQuery(statement.getSQL());
};

describe('trash repository statements', () => {
  it('lists trashed rows newest first and resolves the deleting actor from audit', async () => {
    const id = '019b0000-0000-7000-8000-000000000001';
    const actor = '019b0000-0000-7000-8000-000000000002';
    const execute = vi.spyOn(db, 'execute')
      .mockResolvedValueOnce(result([{ entity_type: 'label', id, name: 'Old', ref: 'stale', project_id: null, deleted_at: '2026-11-24T00:00:00.000Z', version: 2 }]))
      .mockResolvedValueOnce(result([{ entity_id: encodePublicId('lbl', id), actor_id: actor }]));
    expect(await createTrashRepository(db).list('tenant', { after: { deletedAt: '2026-11-25T00:00:00.000Z', id }, limit: 3, entityType: 'label' })).toEqual([
      { entityType: 'label', id, name: 'Old', ref: null, projectId: null, deletedAt: '2026-11-24T00:00:00.000Z', deletedByActorId: actor, version: 2 },
    ]);
    expect(sqlAt(execute, 0).sql).toContain('ORDER BY deleted DESC, id DESC');
    expect(sqlAt(execute, 1).sql).toContain("c->>'field' = 'deletedAt'");
  });

  it('skips the audit lookup for an empty page and purges in one statement', async () => {
    const execute = vi.spyOn(db, 'execute').mockResolvedValueOnce(result([]));
    expect(await createTrashRepository(db).list('tenant', { after: null, limit: 1, entityType: undefined })).toEqual([]);
    expect(execute).toHaveBeenCalledTimes(1);
    execute.mockResolvedValueOnce(result([{ held: 1, tasks: 2, projects: 1, labels: 0 }])).mockResolvedValueOnce(result([{ held: 0, tasks: 0, projects: 0, labels: 0 }]))
      .mockResolvedValueOnce(result([])).mockResolvedValueOnce(result([{}])).mockResolvedValueOnce(result([]));
    const maintenance = createMaintenanceRepository(db);
    const lease = { id: '019b0000-0000-7000-8000-000000000009', attempts: 3 };
    expect(await maintenance.purgeTrash('2026-10-25T00:00:00.000Z', lease)).toEqual({ tasks: 2, projects: 1, labels: 0 });
    const purge = sqlAt(execute, 1);
    expect(purge.sql).toContain('DELETE FROM tasks WHERE deleted_at <');
    expect(purge.sql).toMatch(/held_lease AS MATERIALIZED \([\s\S]*state = 'running' AND attempts = \$\d+ AND locked_until > clock_timestamp\(\) FOR UPDATE[\s\S]*locked_tenants AS MATERIALIZED \([\s\S]*EXISTS \(SELECT 1 FROM held_lease\)[\s\S]*FOR UPDATE[\s\S]*UPDATE tenants SET catalog_version = catalog_version \+ 1/);
    expect(purge.params).toEqual(expect.arrayContaining([lease.id, lease.attempts]));
    await expect(maintenance.purgeTrash('2026-10-25T00:00:00.000Z', lease)).rejects.toThrow(`Job ${lease.id} lost its lease`);
    await expect(maintenance.purgeTrash('2026-10-25T00:00:00.000Z', lease)).rejects.toThrow(`Job ${lease.id} lost its lease`);
    await maintenance.purgeIdempotencyRecords(lease);
    expect(sqlAt(execute, 4).sql).toMatch(/held_lease AS MATERIALIZED[\s\S]*SELECT purge_idempotency_records\(\) FROM held_lease/);
    await expect(maintenance.purgeIdempotencyRecords(lease)).rejects.toThrow(`Job ${lease.id} lost its lease`);
  });
});
