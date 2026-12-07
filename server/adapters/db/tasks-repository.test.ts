import { taskFixture } from '@taskoid/domain/task-fixture.js';
import type { Task } from '@taskoid/domain';
import { getTableColumns } from 'drizzle-orm';
import { drizzle, type RemoteCallback } from 'drizzle-orm/pg-proxy';
import { describe, expect, it, vi } from 'vitest';

import * as schema from './schema.js';
import { tasks } from './task-schema.js';
import { createTaskRepository } from './tasks-repository.js';

const row = (task: Task) => Object.keys(getTableColumns(tasks)).map((key) => Object.entries(task).find(([field]) => field === key)?.[1]);
const task = (n: number, patch: Partial<Task>) => taskFixture({
  id: `018f1234-5678-7000-8000-${String(n).padStart(12, '0')}`,
  ref: `INB-${n}`,
  ...patch,
});
const instant = (at: string, tz: string) => ({ kind: 'instant', at, tz } as const);

const setup = (read: RemoteCallback) => {
  const query = vi.fn(read);
  return { query, repo: createTaskRepository(drizzle(query, { schema })) };
};

const page = { after: null, limit: 10 };

describe('task day filters', () => {
  it('includes both occurrences of Nov 1 but not the Oct 31 interval between them after the midnight rollback', async () => {
    const zone = 'America/St_Johns';
    const firstNov = task(1, { due: instant('2009-11-01T02:30:30Z', zone) });
    const backToOct = task(2, { due: instant('2009-11-01T03:00:00Z', zone) });
    const secondNov = task(3, { due: instant('2009-11-01T03:30:00Z', zone) });
    const rows = [firstNov, backToOct, secondNov].map(row);
    const { repo } = setup(async () => ({ rows }));

    expect((await repo.listPageByTenant('t1', { ...page, dueFrom: '2009-11-01', dueTo: '2009-11-01' })).items).toEqual([firstNov, secondNov]);
    expect((await repo.listPageByTenant('t1', { ...page, dueTo: '2009-10-31' })).items).toEqual([backToOct]);
  });

  it('classifies a previously unseen zone from the row itself without a preliminary read or PostgreSQL zone conversion', async () => {
    const newZone = task(1, { deadline: instant('2027-04-01T03:30:00Z', 'SystemV/AST4ADT') });
    const { query, repo } = setup(async (_sql, _params, method) => ({ rows: method === 'all' ? [row(newZone)] : [] }));

    expect(await repo.listPageByTenant('t1', { ...page, deadlineFrom: '2027-03-31', deadlineTo: '2027-03-31' }))
      .toEqual({ items: [newZone], next: null });
    expect(query).toHaveBeenCalledTimes(1);
    expect(query.mock.calls[0]?.[0]).toContain("AT TIME ZONE 'UTC'");
    expect(query.mock.calls[0]?.[0]).not.toContain("->>'tz'");
  });

  it('advances past rejected candidates internally but exposes the last matching task as its cursor', async () => {
    const skipped = Array.from({ length: 100 }, (_, i) => task(i + 1, { due: instant('2027-04-01T03:30:00Z', 'UTC') }));
    const chosen = [101, 102].map((n) => task(n, { due: { kind: 'date', date: '2027-03-31' } }));
    const { query, repo } = setup(async () => ({ rows: [] }));
    query.mockResolvedValueOnce({ rows: skipped.map(row) }).mockResolvedValueOnce({ rows: chosen.map(row) });
    const lastScanned = skipped.at(-1);
    const [first, second] = chosen;
    if (!lastScanned || !first || !second) throw new Error('Missing fixture tasks');
    const filter = { ...page, limit: 1, dueTo: '2027-03-31' };

    const result = await repo.listPageByTenant('t1', filter);
    expect(result).toEqual({ items: [first], next: { createdAt: first.createdAt, id: first.id } });
    expect(query.mock.calls[1]?.[1]).toEqual(expect.arrayContaining([lastScanned.createdAt, lastScanned.id]));
    query.mockResolvedValueOnce({ rows: [row(second)] });
    expect(await repo.listPageByTenant('t1', { ...filter, after: result.next })).toEqual({ items: [second], next: null });
    expect(query.mock.calls[2]?.[1]).toEqual(expect.arrayContaining([first.createdAt, first.id]));
  });

  it('compares legacy ISO year zero instants as 1 BC', async () => {
    const legacy = task(1, { deadline: instant('0000-12-31T23:30:00Z', 'UTC') });
    const { repo } = setup(async () => ({ rows: [row(legacy)] }));

    expect((await repo.listPageByTenant('t1', { ...page, deadlineFrom: '0001-01-01' })).items).toEqual([]);
    expect((await repo.listPageByTenant('t1', { ...page, deadlineTo: '0001-01-01' })).items).toEqual([legacy]);
  });
});
