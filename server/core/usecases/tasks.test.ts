import { describe, expect, it, vi } from 'vitest';
import { ok, type Identity, type PageRequest, type Task } from '@taskoid/domain';
import type { Ctx } from '../context.js';
import type { TaskRepository } from '../ports.js';
import { serializeTestWrite, writeRequest } from '../testing/write.js';
import { addTask, listTasks, planTask } from './tasks.js';

const staff = (tenantId: string | null): Identity => ({
  userId: 'u1', email: 'demo@example.com', name: 'Demo', emailVerified: true, tenantId,
  tenantSlug: tenantId ? 'acme' : null, tenantName: tenantId ? 'Acme' : null,
  staffRole: tenantId ? 'owner' : null, memberId: null,
});
const ctx = (identity: Identity): Ctx => ({ identity, tenantCreationMode: 'open' });
const task: Task = {
  id: '3f0c2a52-7d1e-4c8b-9a10-5b6d7e8f9a01', tenantId: 't-acme', title: 'First entry',
  createdBy: 'u1', createdAt: '2026-07-03T00:00:00.000Z',
};
const fakeRepo = (initial: Task[] = []) => {
  const store = [...initial];
  const repo: TaskRepository = {
    listPageByTenant: vi.fn(async (tenantId) => ({ items: store.filter((row) => row.tenantId === tenantId), next: null })),
    apply: vi.fn(async (plan) => { store.push(...plan.rows); return ok({ response: plan.response, replayed: false }); }),
  };
  return { repo, store };
};
const deps = (tasks: TaskRepository) => ({ tasks, ids: { nextId: () => task.id }, clock: { nowIso: () => task.createdAt } });
const firstPage: PageRequest = { after: null, limit: 50 };

describe('tasks plan/apply', () => {
  it('plans a pure ChangeSet with rows and public-id field-level audit entries', () => {
    const result = planTask(ctx(staff('t-acme')), { title: ' First entry ' }, { id: task.id, auditId: task.id, at: task.createdAt });
    expect(result).toMatchObject({ ok: true, value: { rows: [task], result: task, audit: [{
      entityType: 'task', entityId: expect.stringMatching(/^tsk_/), action: 'task.create',
      changes: expect.arrayContaining([{ field: 'title', before: null, after: task.title }]),
    }] } });
    expect(planTask(ctx(staff('t-acme')), { title: ' First entry ' }, { id: task.id, auditId: task.id, at: task.createdAt })).toEqual(result);
  });
  it.each(['owner', 'admin', null] as const)('applies once for authorized role %s', async (role) => {
    const { repo, store } = fakeRepo();
    const identity = { ...staff('t-acme'), staffRole: role, memberId: role ? null : 'member-1' };
    const result = await addTask(ctx(identity), { title: ' First entry ' }, deps(repo), writeRequest, serializeTestWrite);
    expect(result).toMatchObject({ ok: true, value: { replayed: false, response: { status: 200 } } });
    expect(store).toEqual([task]);
    expect(repo.apply).toHaveBeenCalledTimes(1);
    expect(await listTasks(ctx(identity), firstPage, deps(repo))).toEqual(ok({ items: [task], next: null }));
  });
  it('allocates a distinct audit id and preserves the route serializer output', async () => {
    const { repo } = fakeRepo();
    const auditId = '019ab712-5678-7000-8000-000000000002';
    const ids = { nextId: vi.fn().mockReturnValueOnce(task.id).mockReturnValueOnce(auditId) };
    const response = { status: 201, headers: { 'content-type': 'application/custom+json' }, body: 'route-owned bytes' };
    const serialize = vi.fn(() => response);
    expect(await addTask(ctx(staff('t-acme')), { title: task.title }, { ...deps(repo), ids }, writeRequest, serialize))
      .toEqual(ok({ response, replayed: false }));
    expect(ids.nextId).toHaveBeenCalledTimes(2);
    expect(repo.apply).toHaveBeenCalledWith(expect.objectContaining({ audit: [expect.objectContaining({ id: auditId })], response }));
    expect(serialize).toHaveBeenCalledWith({ task: expect.objectContaining({ id: expect.stringMatching(/^tsk_/) }) });
  });
  it('dry-run returns the plan without applying or consuming a key', async () => {
    const { repo, store } = fakeRepo();
    const result = await addTask(ctx(staff('t-acme')), { title: task.title }, deps(repo), { ...writeRequest, dryRun: true, idempotencyKey: 'unused' }, serializeTestWrite);
    expect(result).toMatchObject({ ok: true, value: { dryRun: true, result: { task: { title: task.title } }, warnings: [], changes: expect.arrayContaining([{ entity: 'task', id: expect.stringMatching(/^tsk_/), field: 'title', before: null, after: task.title }]) } });
    expect(repo.apply).not.toHaveBeenCalled();
    expect(store).toEqual([]);
  });
  it.each([staff(null), { ...staff('t-acme'), staffRole: null }])('authorizes before validation, planning or repository access', async (identity) => {
    const { repo } = fakeRepo();
    const denied = { ok: false, error: { code: 'forbidden' } };
    expect(await addTask(ctx(identity), { title: '' }, deps(repo), writeRequest, serializeTestWrite)).toMatchObject(denied);
    expect(planTask(ctx(identity), { title: '' }, { id: 'invalid', auditId: 'invalid', at: '' })).toMatchObject(denied);
    expect(await listTasks(ctx(identity), firstPage, deps(repo))).toMatchObject(denied);
    expect(repo.apply).not.toHaveBeenCalled();
    expect(repo.listPageByTenant).not.toHaveBeenCalled();
  });
  it.each(['', ' ', 'x'.repeat(501)])('rejects invalid input without applying', async (title) => {
    const { repo } = fakeRepo();
    expect(await addTask(ctx(staff('t-acme')), { title }, deps(repo), writeRequest, serializeTestWrite)).toMatchObject({ ok: false, error: { code: 'validation' } });
    expect(repo.apply).not.toHaveBeenCalled();
  });
  it('isolates list reads by tenant', async () => {
    const { repo } = fakeRepo([task, { ...task, tenantId: 'other' }]);
    expect(await listTasks(ctx(staff('t-acme')), firstPage, deps(repo))).toEqual(ok({ items: [task], next: null }));
  });
  it('leaves infrastructure rejections for the composition edge', async () => {
    const failure = new Error('database down');
    const repo: TaskRepository = { apply: async () => { throw failure; }, listPageByTenant: async () => { throw failure; } };
    await expect(addTask(ctx(staff('t-acme')), { title: task.title }, deps(repo), writeRequest, serializeTestWrite)).rejects.toBe(failure);
    await expect(listTasks(ctx(staff('t-acme')), firstPage, deps(repo))).rejects.toBe(failure);
  });
});
