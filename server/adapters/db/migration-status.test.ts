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
    ['current', 'the exact journal set', [100, 200, 300]],
    ['current', 'the exact journal set in another order', [300, 100, 200]],
    ['pending', 'a missing latest entry', [100, 200]],
    ['pending', 'a gap below the latest entry', [100, 300]],
    ['pending', 'a single row carrying the latest timestamp', [300]],
    ['pending', 'an empty migrations table', []],
    ['pending', 'a gap hidden behind an unknown row', [100, 300, 400]],
    ['ahead', 'an unknown newer row', [100, 200, 300, 400]],
    ['ahead', 'a duplicate row with the same max timestamp', [100, 200, 300, 300]],
  ] as const)('reports %s for %s', (state, _label, applied) => {
    expect(compareMigrations(journal, applied)).toEqual({ state, applied: applied.length, expected: 3 });
  });

  it('treats an empty journal against an empty database as current', () => {
    expect(compareMigrations([], [])).toEqual({ state: 'current', applied: 0, expected: 0 });
  });
});

describe('createMigrationStatusReader', () => {
  it('compares every applied row with the journal', async () => {
    const rows = [{ created_at: '100' }, { created_at: '200' }, { created_at: '300' }];
    vi.spyOn(db, 'execute').mockResolvedValueOnce(result([{ present: true }])).mockResolvedValueOnce(result(rows));
    expect(await createMigrationStatusReader(db, 'drizzle', compiled)()).toEqual({ state: 'current', applied: 3, expected: 3 });
  });

  it('reports pending when a single applied row carries the latest timestamp', async () => {
    vi.spyOn(db, 'execute').mockResolvedValueOnce(result([{ present: true }])).mockResolvedValueOnce(result([{ created_at: '300' }]));
    expect(await createMigrationStatusReader(db, 'drizzle', compiled)()).toEqual({ state: 'pending', applied: 1, expected: 3 });
  });

  it('reports ahead when a duplicate row repeats the latest timestamp', async () => {
    const rows = [{ created_at: '100' }, { created_at: '200' }, { created_at: '300' }, { created_at: '300' }];
    vi.spyOn(db, 'execute').mockResolvedValueOnce(result([{ present: true }])).mockResolvedValueOnce(result(rows));
    expect(await createMigrationStatusReader(db, 'drizzle', compiled)()).toEqual({ state: 'ahead', applied: 4, expected: 3 });
  });

  it('reports pending when the migrations table exists but is empty', async () => {
    vi.spyOn(db, 'execute').mockResolvedValueOnce(result([{ present: true }])).mockResolvedValueOnce(result([]));
    expect(await createMigrationStatusReader(db, 'drizzle', compiled)()).toEqual({ state: 'pending', applied: 0, expected: 3 });
  });

  it('reports every migration pending when the migrations table does not exist yet', async () => {
    const execute = vi.spyOn(db, 'execute').mockResolvedValueOnce(result([{ present: false }]));
    expect(await createMigrationStatusReader(db, 'drizzle', compiled)()).toEqual({ state: 'pending', applied: 0, expected: 3 });
    expect(execute).toHaveBeenCalledTimes(1);
  });

  it('reports unknown when the database read fails or the journal is unreadable', async () => {
    vi.spyOn(db, 'execute')
      .mockRejectedValueOnce(new Error('connection refused'))
      .mockResolvedValueOnce(result([]))
      .mockResolvedValueOnce(result([{ present: true }]))
      .mockRejectedValueOnce(new Error('permission denied for schema drizzle'))
      .mockResolvedValueOnce(result([{ present: true }]))
      .mockResolvedValueOnce(result([{ created_at: 'not-a-number' }]));
    expect(await createMigrationStatusReader(db, 'drizzle', compiled)()).toEqual({ state: 'unknown', applied: 0, expected: 3 });
    expect(await createMigrationStatusReader(db, 'drizzle', compiled)()).toEqual({ state: 'unknown', applied: 0, expected: 3 });
    expect(await createMigrationStatusReader(db, 'drizzle', compiled)()).toEqual({ state: 'unknown', applied: 0, expected: 3 });
    expect(await createMigrationStatusReader(db, 'drizzle', compiled)()).toEqual({ state: 'unknown', applied: 0, expected: 3 });
    expect(await createMigrationStatusReader(db, 'drizzle', { entries: 'broken' })()).toEqual({ state: 'unknown', applied: 0, expected: 0 });
  });

  it('reports unknown instead of ahead when an applied row carries a NULL timestamp', async () => {
    const rows = [{ created_at: '100' }, { created_at: '200' }, { created_at: '300' }, { created_at: null }];
    vi.spyOn(db, 'execute').mockResolvedValueOnce(result([{ present: true }])).mockResolvedValueOnce(result(rows));
    expect(await createMigrationStatusReader(db, 'drizzle', compiled)()).toEqual({ state: 'unknown', applied: 0, expected: 3 });
  });

  it.each(['57014', '55P03', '08006', 'ECONNRESET', 'EPIPE', 'ETIMEDOUT'] as const)('strict probes propagate wrapped %s rather than unknown readiness', async (code) => {
    const failure = new Error('fixture wrapped failure', { cause: Object.assign(new Error('fixture driver failure'), { code }) });
    vi.spyOn(db, 'execute').mockRejectedValue(failure);
    await expect(createMigrationStatusReader(db, 'drizzle', compiled, true)()).rejects.toBe(failure);
    expect(await createMigrationStatusReader(db, 'drizzle', compiled)()).toEqual({ state: 'unknown', applied: 0, expected: 3 });
  });

  it('strict probes propagate client read timeouts but retain ordinary unknown classification', async () => {
    const failure = new Error('Query read timeout');
    vi.spyOn(db, 'execute').mockRejectedValueOnce(failure).mockRejectedValueOnce(new Error('unsupported ledger'));
    await expect(createMigrationStatusReader(db, 'drizzle', compiled, true)()).rejects.toBe(failure);
    expect(await createMigrationStatusReader(db, 'drizzle', compiled, true)()).toEqual({ state: 'unknown', applied: 0, expected: 3 });
  });

  it('reads the compiled journal by default', async () => {
    vi.spyOn(db, 'execute').mockResolvedValueOnce(result([{ present: false }]));
    const status = await createMigrationStatusReader(db, 'drizzle')();
    expect(status.state).toBe('pending');
    expect(status.expected).toBeGreaterThan(30);
  });
});
