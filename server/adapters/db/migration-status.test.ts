import { drizzle } from 'drizzle-orm/node-postgres';
import pg from 'pg';
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';

import { compareMigrations, createMigrationStatusReader } from './migration-status.js';
import * as schema from './schema.js';

const pool = new pg.Pool({ connectionString: 'postgresql://probe:probe@127.0.0.1:1/probe' });
const db = drizzle(pool, { schema });
afterAll(async () => { await pool.end(); });
afterEach(() => { vi.restoreAllMocks(); });
const result = (rows: Record<string, unknown>[]) => ({ command: 'SELECT', rowCount: rows.length, oid: 0, fields: [], rows });

const journal = [{ when: 100 }, { when: 200 }, { when: 300 }];
const compiled = { version: '7', dialect: 'postgresql', entries: journal.map((entry, idx) => ({ idx, tag: `000${String(idx)}`, ...entry })) };

describe('compareMigrations', () => {
  it.each([
    ['current', { applied: 3, latest: 300 }],
    ['pending', { applied: 2, latest: 200 }],
    ['pending', { applied: 0, latest: null }],
    ['ahead', { applied: 4, latest: 400 }],
  ] as const)('reports %s for %o', (state, applied) => {
    expect(compareMigrations(journal, applied)).toEqual({ state, applied: applied.applied, expected: 3 });
  });

  it('treats an empty journal against an empty database as current', () => {
    expect(compareMigrations([], { applied: 0, latest: null })).toEqual({ state: 'current', applied: 0, expected: 0 });
  });
});

describe('createMigrationStatusReader', () => {
  it('compares the migrations table with the journal', async () => {
    vi.spyOn(db, 'execute').mockResolvedValueOnce(result([{ present: true }])).mockResolvedValueOnce(result([{ applied: '2', latest: '200' }]));
    expect(await createMigrationStatusReader(db, compiled)()).toEqual({ state: 'pending', applied: 2, expected: 3 });
  });

  it('reports every migration pending when the migrations table does not exist yet', async () => {
    const execute = vi.spyOn(db, 'execute').mockResolvedValueOnce(result([{ present: false }]));
    expect(await createMigrationStatusReader(db, compiled)()).toEqual({ state: 'pending', applied: 0, expected: 3 });
    expect(execute).toHaveBeenCalledTimes(1);
  });

  it('reports unknown when the database read fails or the journal is unreadable', async () => {
    vi.spyOn(db, 'execute').mockRejectedValueOnce(new Error('connection refused')).mockResolvedValueOnce(result([]));
    expect(await createMigrationStatusReader(db, compiled)()).toEqual({ state: 'unknown', applied: 0, expected: 3 });
    expect(await createMigrationStatusReader(db, compiled)()).toEqual({ state: 'unknown', applied: 0, expected: 3 });
    expect(await createMigrationStatusReader(db, { entries: 'broken' })()).toEqual({ state: 'unknown', applied: 0, expected: 0 });
  });

  it('reads the compiled journal by default', async () => {
    vi.spyOn(db, 'execute').mockResolvedValueOnce(result([{ present: false }]));
    const status = await createMigrationStatusReader(db)();
    expect(status.state).toBe('pending');
    expect(status.expected).toBeGreaterThan(30);
  });
});
