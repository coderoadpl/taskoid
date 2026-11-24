import { describe, expect, it, vi } from 'vitest';
import { decodePublicId, ok, type Identity, type PageRequest, type __SINGULAR_PASCAL__ } from '@taskoid/domain';
import type { Ctx } from '../context.js';
import type { __SINGULAR_PASCAL__Repository } from '../ports.js';
import { serializeTestWrite, writeRequest } from '../testing/write.js';
import { add__SINGULAR_PASCAL__, list__PLURAL_PASCAL__, plan__SINGULAR_PASCAL__ } from './__PLURAL_KEBAB__.js';

const staff = (tenantId: string | null): Identity => ({
  userId: 'u1', email: 'demo@example.com', name: 'Demo', emailVerified: true, tenantId,
  tenantSlug: tenantId ? 'acme' : null, tenantName: tenantId ? 'Acme' : null,
  staffRole: tenantId ? 'owner' : null, memberId: null,
});
const ctx = (identity: Identity): Ctx => ({ identity, tenantCreationMode: 'open' });
const __SINGULAR_CAMEL__: __SINGULAR_PASCAL__ = {
  id: '3f0c2a52-7d1e-4c8b-9a10-5b6d7e8f9a01', tenantId: 't-acme', title: 'First entry',
  createdBy: 'u1', createdAt: '2026-07-03T00:00:00.000Z',
};
const fakeRepo = (initial: __SINGULAR_PASCAL__[] = []) => {
  const store = [...initial];
  const repo: __SINGULAR_PASCAL__Repository = {
    listPageByTenant: vi.fn(async (tenantId) => ({ items: store.filter((row) => row.tenantId === tenantId), next: null })),
    apply: vi.fn(async (plan) => { store.push(...plan.rows); return ok({ response: plan.response, replayed: false }); }),
  };
  return { repo, store };
};
const deps = (__PLURAL_CAMEL__: __SINGULAR_PASCAL__Repository) => ({ __PLURAL_CAMEL__, ids: { nextId: () => __SINGULAR_CAMEL__.id }, clock: { nowIso: () => __SINGULAR_CAMEL__.createdAt } });
const firstPage: PageRequest = { after: null, limit: 50 };

describe('__PLURAL_CAMEL__ plan/apply', () => {
  it('plans a pure ChangeSet with rows and public-id field-level audit entries', () => {
    const result = plan__SINGULAR_PASCAL__(ctx(staff('t-acme')), { title: ' First entry ' }, { id: __SINGULAR_CAMEL__.id, auditId: __SINGULAR_CAMEL__.id, at: __SINGULAR_CAMEL__.createdAt });
    expect(result).toMatchObject({ ok: true, value: { rows: [__SINGULAR_CAMEL__], result: __SINGULAR_CAMEL__, audit: [{
      entityType: '__SINGULAR_CAMEL__', entityId: expect.stringMatching(/^__PUBLIC_ID_PREFIX___/), action: '__SINGULAR_CAMEL__.create',
      changes: expect.arrayContaining([{ field: 'title', before: null, after: __SINGULAR_CAMEL__.title }]),
    }] } });
    if (!result.ok) throw new Error('Expected a plan');
    expect(decodePublicId('__PUBLIC_ID_PREFIX__', result.value.audit[0]?.entityId)).toBe(__SINGULAR_CAMEL__.id);
    expect(plan__SINGULAR_PASCAL__(ctx(staff('t-acme')), { title: ' First entry ' }, { id: __SINGULAR_CAMEL__.id, auditId: __SINGULAR_CAMEL__.id, at: __SINGULAR_CAMEL__.createdAt })).toEqual(result);
  });
  it.each(['owner', 'admin', null] as const)('applies once for authorized role %s', async (role) => {
    const { repo, store } = fakeRepo();
    const identity = { ...staff('t-acme'), staffRole: role, memberId: role ? null : 'member-1' };
    const result = await add__SINGULAR_PASCAL__(ctx(identity), { title: ' First entry ' }, deps(repo), writeRequest, serializeTestWrite);
    expect(result).toMatchObject({ ok: true, value: { replayed: false, response: { status: 200 } } });
    expect(store).toEqual([__SINGULAR_CAMEL__]);
    expect(repo.apply).toHaveBeenCalledTimes(1);
    expect(await list__PLURAL_PASCAL__(ctx(identity), firstPage, deps(repo))).toEqual(ok({ items: [__SINGULAR_CAMEL__], next: null }));
  });
  it('dry-run returns the plan without applying or consuming a key', async () => {
    const { repo, store } = fakeRepo();
    const result = await add__SINGULAR_PASCAL__(ctx(staff('t-acme')), { title: __SINGULAR_CAMEL__.title }, deps(repo), { ...writeRequest, dryRun: true, idempotencyKey: 'unused' }, serializeTestWrite);
    expect(result).toMatchObject({ ok: true, value: { dryRun: true, result: { __SINGULAR_CAMEL__: { title: __SINGULAR_CAMEL__.title } }, warnings: [], changes: expect.arrayContaining([{ entity: '__SINGULAR_CAMEL__', id: expect.stringMatching(/^__PUBLIC_ID_PREFIX___/), field: 'title', before: null, after: __SINGULAR_CAMEL__.title }]) } });
    expect(repo.apply).not.toHaveBeenCalled();
    expect(store).toEqual([]);
  });
  it.each([staff(null), { ...staff('t-acme'), staffRole: null }])('authorizes before validation, planning or repository access', async (identity) => {
    const { repo } = fakeRepo();
    const denied = { ok: false, error: { code: 'forbidden' } };
    expect(await add__SINGULAR_PASCAL__(ctx(identity), { title: '' }, deps(repo), writeRequest, serializeTestWrite)).toMatchObject(denied);
    expect(plan__SINGULAR_PASCAL__(ctx(identity), { title: '' }, { id: 'invalid', auditId: 'invalid', at: '' })).toMatchObject(denied);
    expect(await list__PLURAL_PASCAL__(ctx(identity), firstPage, deps(repo))).toMatchObject(denied);
    expect(repo.apply).not.toHaveBeenCalled();
    expect(repo.listPageByTenant).not.toHaveBeenCalled();
  });
  it.each(['', ' ', 'x'.repeat(501)])('rejects invalid input without applying', async (title) => {
    const { repo } = fakeRepo();
    expect(await add__SINGULAR_PASCAL__(ctx(staff('t-acme')), { title }, deps(repo), writeRequest, serializeTestWrite)).toMatchObject({ ok: false, error: { code: 'validation' } });
    expect(repo.apply).not.toHaveBeenCalled();
  });
  it('isolates list reads by tenant', async () => {
    const { repo } = fakeRepo([__SINGULAR_CAMEL__, { ...__SINGULAR_CAMEL__, tenantId: 'other' }]);
    expect(await list__PLURAL_PASCAL__(ctx(staff('t-acme')), firstPage, deps(repo))).toEqual(ok({ items: [__SINGULAR_CAMEL__], next: null }));
  });
  it('leaves infrastructure rejections for the composition edge', async () => {
    const failure = new Error('database down');
    const repo: __SINGULAR_PASCAL__Repository = { apply: async () => { throw failure; }, listPageByTenant: async () => { throw failure; } };
    await expect(add__SINGULAR_PASCAL__(ctx(staff('t-acme')), { title: __SINGULAR_CAMEL__.title }, deps(repo), writeRequest, serializeTestWrite)).rejects.toBe(failure);
    await expect(list__PLURAL_PASCAL__(ctx(staff('t-acme')), firstPage, deps(repo))).rejects.toBe(failure);
  });
});
