import { planWorkspaceProvision, type TenantRepository } from '#core/index.js';
import { createUuidV7Generator } from './uuid-v7.js';
import { drizzle as drizzleNodePg } from 'drizzle-orm/node-postgres';
import pg from 'pg';
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';

import { createTenantRepository } from './repositories.js';
import * as schema from './schema.js';

/**
 * C1 atomicity proof (§Transactions): `createTenantWithOwner` must reach the
 * driver in exactly ONE round-trip so tenant + owner are inserted atomically.
 * We wrap a real drizzle db, stub `execute` (never connecting) and assert it is
 * called exactly once — a regression that splits the CTE into two statements, or
 * reverts to two `insert()` calls, makes this count wrong and fails the gate.
 */

const pool = new pg.Pool({ connectionString: 'postgresql://probe:probe@127.0.0.1:1/probe' });
const db = drizzleNodePg(pool, { schema });

afterAll(async () => {
  await pool.end();
});

afterEach(() => { vi.restoreAllMocks(); });

const input = () => plannedTenant({
  tenant: { id: 't-1', slug: 'acme', name: 'Acme', createdAt: '2026-07-21T00:00:00.000Z' },
  ownerGrant: { id: 'g-1', userId: 'u-1' },
});

describe('createTenantWithOwner atomicity', () => {
  it.each(['tenant_domains_domain_uidx', 'tenants_slug_unique', 'tenants_slug_uidx'])('returns a conflict for wrapped %s violations', async (constraint) => {
    vi.spyOn(db, 'execute').mockRejectedValue(new Error('Query failed', { cause: { code: '23505', constraint } }));
    expect(await createTenantRepository(db).createTenantWithOwner(input())).toMatchObject({ ok: false, error: { code: 'conflict' } });
  });

  it('also normalizes unwrapped driver conflicts', async () => {
    vi.spyOn(db, 'execute').mockRejectedValue({ code: '23505', constraint: 'tenant_domains_domain_uidx' });
    expect(await createTenantRepository(db).createTenantWithOwner(input())).toMatchObject({ ok: false, error: { code: 'conflict' } });
  });

  it('propagates unrelated infrastructure errors', async () => {
    const failure = new Error('Database unavailable');
    vi.spyOn(db, 'execute').mockRejectedValue(failure);
    await expect(createTenantRepository(db).createTenantWithOwner(input())).rejects.toBe(failure);
  });

  it('preserves errors returned by the write pipeline', async () => {
    vi.spyOn(db, 'execute').mockResolvedValue({ command: 'SELECT', rowCount: 1, oid: 0, rows: [{ outcome: 'busy', response: null }], fields: [] });
    expect(await createTenantRepository(db).createTenantWithOwner(input())).toMatchObject({ ok: false, error: { code: 'idempotency_in_progress' } });
  });
  it('reaches the driver in a single execute() round-trip', async () => {
    const execute = vi
      .spyOn(db, 'execute')
      .mockResolvedValue({ command: 'INSERT', rowCount: 1, oid: 0, rows: [{ outcome: 'applied', response: { status: 200, headers: {}, body: '{}' } }], fields: [] });

    const repo = createTenantRepository(db);
    const tenant = await repo.createTenantWithOwner(plannedTenant({
      tenant: { id: 't-1', slug: 'acme', name: 'Acme', createdAt: '2026-07-21T00:00:00.000Z' },
      ownerGrant: { id: 'g-1', userId: 'u-1' },
    }));

    expect(execute).toHaveBeenCalledTimes(1);
    expect(tenant).toEqual({ ok: true, value: { id: 't-1', slug: 'acme', name: 'Acme' } });
  });
});

const plannedTenant = (input: Omit<Parameters<TenantRepository['createTenantWithOwner']>[0], 'plan'>) => ({
  ...input, plan: planWorkspaceProvision({ id: input.ownerGrant.userId, name: input.tenant.name, email: 'fixture@example.test' }, {
    ids: createUuidV7Generator(), clock: { nowIso: () => input.tenant.createdAt },
  }, input),
});
