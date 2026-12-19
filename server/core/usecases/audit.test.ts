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
    expect(list).toHaveBeenCalledExactlyOnceWith('t1', '123', 51, {
      projectIds: undefined, taskProjectIds: undefined, commentProjectIds: undefined, workLogs: { projectIds: null, includeSensitive: true }, includeSensitive: true,
    });
  });
  it.each([
    [['audit:read', 'tasks:read', 'comments:read'], ['p1'], ['p1']],
    [['audit:read', 'tasks:read'], ['p1'], []],
    [['audit:read', 'comments:read'], [], []],
  ] as const)('passes only the task and comment projects allowed by token scopes %j', async (scopes, taskProjectIds, commentProjectIds) => {
    const list = vi.fn(async () => []);
    const identity = { ...context.identity, scopes, projectAccess: { mode: 'listed', projectIds: ['p1'] } as const };
    await listAudit({ ...context, identity }, '123', 51, { audit: { list } });
    expect(list).toHaveBeenCalledExactlyOnceWith('t1', '123', 51, {
      projectIds: ['p1'], taskProjectIds, commentProjectIds, workLogs: null, includeSensitive: false,
    });
  });
  it.each([null, 'member'])('denies member or visitor %s before accessing the repository', async (memberId) => {
    const list = vi.fn(async () => []);
    expect(await listAudit({ ...context, identity: { ...context.identity, staffRole: null, memberId } }, '0', 51, { audit: { list } })).toMatchObject({ ok: false, error: { code: 'forbidden' } });
    expect(list).not.toHaveBeenCalled();
  });
});

it('requires audit:read from a token even when it has task and comment read access', async () => {
  const list = vi.fn(async () => []);
  const identity = { ...context.identity, staffRole: 'admin' as const, scopes: ['tasks:read', 'comments:read'] };
  expect(await listAudit({ ...context, identity }, '0', 1, { audit: { list } })).toMatchObject({ ok: false, error: { code: 'forbidden' } });
  expect(list).not.toHaveBeenCalled();
  expect(await listAudit({ ...context, identity: { ...identity, scopes: [...identity.scopes, 'audit:read'] } }, '0', 1, { audit: { list } })).toEqual({ ok: true, value: [] });
  expect(list).toHaveBeenCalledExactlyOnceWith('t1', '0', 1, {
    projectIds: undefined, taskProjectIds: undefined, commentProjectIds: undefined, workLogs: null, includeSensitive: false,
  });
});

it.each([
  [['audit:read', 'worklogs:read'], { projectIds: ['p1'], includeSensitive: false }, false],
  [['audit:read', 'worklogs:read', 'sensitive:read'], { projectIds: ['p1'], includeSensitive: true }, true],
  [['audit:read'], null, false],
] as const)('passes the work log projects and sensitivity allowed by token scopes %j', async (scopes, expected, includeSensitive) => {
  const list = vi.fn(async () => []);
  const identity = { ...context.identity, scopes, projectAccess: { mode: 'listed', projectIds: ['p1'] } as const };
  await listAudit({ ...context, identity }, '0', 1, { audit: { list } });
  expect(list).toHaveBeenCalledExactlyOnceWith('t1', '0', 1, {
    projectIds: ['p1'], taskProjectIds: [], commentProjectIds: [], workLogs: expected, includeSensitive,
  });
});

it.each([
  [{ mode: 'listed', projectIds: ['p1', 'p2'] } as const, ['p1', 'p2']],
  [{ mode: 'all_including_future' } as const, undefined],
  [undefined, undefined],
])('restricts project events only for a token limited to listed projects %j', async (projectAccess, expected) => {
  const list = vi.fn(async () => []);
  const identity = { ...context.identity, scopes: ['audit:read'], ...(projectAccess === undefined ? {} : { projectAccess }) };
  await listAudit({ ...context, identity }, '0', 1, { audit: { list } });
  expect(list).toHaveBeenCalledExactlyOnceWith('t1', '0', 1, expect.objectContaining({ projectIds: expected }));
});
