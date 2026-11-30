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
    execute.mockResolvedValueOnce(result([{ tasks: 2, projects: 1, labels: 0, epics: 0, comments: 0 }])).mockResolvedValueOnce(result([])).mockResolvedValueOnce(result([]));
    const maintenance = createMaintenanceRepository(db);
    expect(await maintenance.purgeTrash('2026-10-25T00:00:00.000Z')).toEqual({ tasks: 2, projects: 1, labels: 0, epics: 0, comments: 0 });
    const purge = sqlAt(execute, 1);
    expect(purge.sql).toContain('DELETE FROM tasks WHERE deleted_at <');
    expect(purge.sql).toMatch(/locked_tenants AS MATERIALIZED \([\s\S]*ORDER BY id FOR UPDATE[\s\S]*UPDATE tenants SET catalog_version = catalog_version \+ 1/);
    expect(purge.sql).not.toContain('jobs');
    expect(await maintenance.purgeTrash('2026-10-25T00:00:00.000Z')).toEqual({ tasks: 0, projects: 0, labels: 0, epics: 0, comments: 0 });
    await maintenance.purgeIdempotencyRecords();
    expect(sqlAt(execute, 3).sql).toBe('SELECT purge_idempotency_records()');
  });
});
