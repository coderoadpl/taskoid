import { describe, expect, it, vi } from 'vitest';

import type { Identity, PageRequest, Task } from '@taskoid/domain';

import type { Ctx } from '../context.js';
import type { TaskRepository } from '../ports.js';
import { addTask, listTasks } from './tasks.js';

const staff = (tenantId: string | null): Identity => ({
  userId: 'u1',
  email: 'demo@example.com',
  name: 'Demo',
  emailVerified: true,
  tenantId,
  tenantSlug: tenantId ? 'acme' : null,
  tenantName: tenantId ? 'Acme Inc' : null,
  staffRole: tenantId ? 'owner' : null,
  memberId: null,
});

const member: Identity = {
  ...staff('t-acme'),
  userId: 'u2',
  staffRole: null,
  memberId: 'm-1',
};

const ctx = (identity: Identity): Ctx => ({ identity, tenantCreationMode: 'open' });

const fakeRepo = (initial: Task[] = []) => {
  const store = [...initial];
  const repo: TaskRepository = {
    listPageByTenant: vi.fn(async (tenantId: string) => ({
      items: store.filter((row) => row.tenantId === tenantId),
      next: null,
    })),
    create: vi.fn(async (row: Task) => { store.push(row); }),
  };
  return { repo, store };
};

const deps = (repo: TaskRepository) => ({
  tasks: repo,
  ids: { nextId: () => '3f0c2a52-7d1e-4c8b-9a10-5b6d7e8f9a01' },
  clock: { nowIso: () => '2026-07-03T00:00:00.000Z' },
});

const firstPage: PageRequest = { after: null, limit: 50 };

const task: Task = {
  id: '3f0c2a52-7d1e-4c8b-9a10-5b6d7e8f9a01',
  tenantId: 't-acme',
  title: 'First entry',
  createdBy: 'u1',
  createdAt: '2026-07-03T00:00:00.000Z',
};

describe('tasks use-cases', () => {
  it.each(['owner', 'admin'] as const)('allows staff %s, stamps tenant and author, and trims titles', async (role) => {
    const { repo, store } = fakeRepo();
    const identity = { ...staff('t-acme'), staffRole: role };
    expect(await addTask(ctx(identity), { title: '  First entry  ' }, deps(repo))).toEqual({ ok: true, value: task });
    expect(store).toEqual([task]);
    expect(await listTasks(ctx(identity), firstPage, deps(repo))).toEqual({ ok: true, value: { items: [task], next: null } });
    expect(repo.listPageByTenant).toHaveBeenCalledExactlyOnceWith('t-acme', firstPage);
  });

  it('denies a tenant-less caller before any repository access or validation', async () => {
    const { repo } = fakeRepo();
    expect(await listTasks(ctx(staff(null)), firstPage, deps(repo))).toMatchObject({ ok: false, error: { code: 'forbidden' } });
    expect(await addTask(ctx(staff(null)), { title: '' }, deps(repo))).toMatchObject({ ok: false, error: { code: 'forbidden' } });
    expect(repo.listPageByTenant).not.toHaveBeenCalled();
    expect(repo.create).not.toHaveBeenCalled();
  });

  it('denies an ungranted tenant visitor before repository access', async () => {
    const { repo } = fakeRepo();
    const visitor = ctx({ ...staff('t-acme'), staffRole: null });
    expect(await listTasks(visitor, firstPage, deps(repo))).toMatchObject({ ok: false, error: { code: 'forbidden' } });
    expect(await addTask(visitor, { title: 'Denied' }, deps(repo))).toMatchObject({ ok: false, error: { code: 'forbidden' } });
    expect(repo.listPageByTenant).not.toHaveBeenCalled();
    expect(repo.create).not.toHaveBeenCalled();
  });

  it('allows a tenant member to read and write under the collaborative policy', async () => {
    const { repo, store } = fakeRepo([task]);
    expect(await listTasks(ctx(member), firstPage, deps(repo))).toEqual({ ok: true, value: { items: [task], next: null } });
    expect(await addTask(ctx(member), { title: 'From member' }, deps(repo))).toEqual({
      ok: true,
      value: { ...task, title: 'From member', createdBy: 'u2' },
    });
    expect(store).toHaveLength(2);
  });

  it.each(['', '   ', 'x'.repeat(501)])('rejects invalid input without writing', async (title) => {
    const { repo, store } = fakeRepo();
    expect(await addTask(ctx(staff('t-acme')), { title }, deps(repo))).toMatchObject({ ok: false, error: { code: 'validation' } });
    expect(repo.create).not.toHaveBeenCalled();
    expect(store).toEqual([]);
  });

  it('never lists another tenant’s rows', async () => {
    const { repo } = fakeRepo([task, { ...task, id: '3f0c2a52-7d1e-4c8b-9a10-5b6d7e8f9a02', tenantId: 't-other' }]);
    expect(await listTasks(ctx(staff('t-acme')), firstPage, deps(repo))).toEqual({ ok: true, value: { items: [task], next: null } });
  });

  it('leaves infrastructure failures to the composition edge', async () => {
    const failure = new Error('database down');
    const repo: TaskRepository = {
      listPageByTenant: async () => { throw failure; },
      create: async () => { throw failure; },
    };
    await expect(listTasks(ctx(staff('t-acme')), firstPage, deps(repo))).rejects.toBe(failure);
    await expect(addTask(ctx(staff('t-acme')), { title: 'Valid' }, deps(repo))).rejects.toBe(failure);
  });
});
