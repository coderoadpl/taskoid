import { describe, expect, it, vi } from 'vitest';

import type { Identity, PageRequest, __SINGULAR_PASCAL__ } from '@taskoid/domain';

import type { __SINGULAR_PASCAL__Repository } from '../ports.js';
import { add__SINGULAR_PASCAL__, list__PLURAL_PASCAL__ } from './__PLURAL_KEBAB__.js';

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
  userId: 'u2',
  email: 'member@example.com',
  name: 'Member',
  emailVerified: true,
  tenantId: 't-acme',
  tenantSlug: 'acme',
  tenantName: 'Acme Inc',
  staffRole: null,
  memberId: 'm-1',
};

const fakeRepo = (initial: __SINGULAR_PASCAL__[] = []) => {
  const store = [...initial];
  const repo: __SINGULAR_PASCAL__Repository = {
    listPageByTenant: vi.fn(async (tenantId: string) => ({ items: store.filter((row) => row.tenantId === tenantId), next: null })),
    create: async (row) => {
      store.push(row);
    },
  };
  return { repo, store };
};

const deps = (repo: __SINGULAR_PASCAL__Repository) => ({
  __PLURAL_CAMEL__: repo,
  ids: { nextId: () => '3f0c2a52-7d1e-4c8b-9a10-5b6d7e8f9a01' },
  clock: { nowIso: () => '2026-07-03T00:00:00.000Z' },
});

const firstPage: PageRequest = { after: null, limit: 50 };

describe('__PLURAL_KEBAB__ use-cases', () => {
  it('stamps tenant + author on create and scopes listing to the tenant', async () => {
    const { repo, store } = fakeRepo();
    const created = await add__SINGULAR_PASCAL__(
      { tenantCreationMode: 'open', identity: staff('t-acme') },
      { title: 'First entry' },
      deps(repo),
    );
    expect(created).toMatchObject({
      ok: true,
      value: { tenantId: 't-acme', createdBy: 'u1', title: 'First entry' },
    });
    expect(store).toHaveLength(1);

    const listed = await list__PLURAL_PASCAL__({ tenantCreationMode: 'open', identity: staff('t-acme') }, firstPage, deps(repo));
    expect(listed.ok && listed.value.items.map((row) => row.title)).toEqual(['First entry']);
    expect(repo.listPageByTenant).toHaveBeenCalledWith('t-acme', firstPage);
  });

  it('denies a tenant-less caller with forbidden before any repository access', async () => {
    const { repo, store } = fakeRepo();
    const listed = await list__PLURAL_PASCAL__({ tenantCreationMode: 'open', identity: staff(null) }, firstPage, deps(repo));
    expect(listed).toMatchObject({ ok: false, error: { code: 'forbidden' } });
    expect(repo.listPageByTenant).not.toHaveBeenCalled();

    const added = await add__SINGULAR_PASCAL__({ tenantCreationMode: 'open', identity: staff(null) }, { title: 'x' }, deps(repo));
    expect(added).toMatchObject({ ok: false, error: { code: 'forbidden' } });
    expect(store).toHaveLength(0);
  });

  it('allows a tenant member to read and write (baseline collaborative policy — flip both expectations to a forbidden denial if you made this aggregate staff-only in authorization.ts)', async () => {
    const { repo, store } = fakeRepo([
      { id: '3f0c2a52-7d1e-4c8b-9a10-5b6d7e8f9a00', tenantId: 't-acme', title: 'seed', createdBy: 'u1', createdAt: '2026-07-02T00:00:00.000Z' },
    ]);
    const listed = await list__PLURAL_PASCAL__({ tenantCreationMode: 'open', identity: member }, firstPage, deps(repo));
    expect(listed.ok && listed.value.items.map((row) => row.id)).toEqual(['3f0c2a52-7d1e-4c8b-9a10-5b6d7e8f9a00']);

    const added = await add__SINGULAR_PASCAL__({ tenantCreationMode: 'open', identity: member }, { title: 'from member' }, deps(repo));
    expect(added).toMatchObject({ ok: true, value: { tenantId: 't-acme', title: 'from member' } });
    expect(store).toHaveLength(2);
  });

  it.todo("add__SINGULAR_PASCAL__ rejects blank/oversized input with 'validation'");
  it.todo("list__PLURAL_PASCAL__ never returns another tenant's rows");
});
