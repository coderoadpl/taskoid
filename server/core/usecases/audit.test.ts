import { describe, expect, it, vi } from 'vitest';
import { listAudit } from './audit.js';
import type { Ctx } from '../context.js';

const context: Ctx = { tenantCreationMode: 'open', identity: {
  userId: 'u1', email: 'u@example.test', name: 'User', emailVerified: true,
  tenantId: 't1', tenantSlug: 't1', tenantName: 'Tenant', staffRole: 'owner', memberId: null,
} };
describe('audit authorization', () => {
  it.each(['owner', 'admin'] as const)('allows %s and scopes the cursor read to the workspace', async (staffRole) => {
    const list = vi.fn(async () => []);
    expect(await listAudit({ ...context, identity: { ...context.identity, staffRole } }, '123', 51, { audit: { list } })).toEqual({ ok: true, value: [] });
    expect(list).toHaveBeenCalledExactlyOnceWith('t1', '123', 51);
  });
  it.each([null, 'member'])('denies member or visitor %s before accessing the repository', async (memberId) => {
    const list = vi.fn(async () => []);
    expect(await listAudit({ ...context, identity: { ...context.identity, staffRole: null, memberId } }, '0', 51, { audit: { list } })).toMatchObject({ ok: false, error: { code: 'forbidden' } });
    expect(list).not.toHaveBeenCalled();
  });
});
