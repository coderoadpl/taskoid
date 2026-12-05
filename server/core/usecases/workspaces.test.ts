import { describe, expect, it, vi } from 'vitest';
import { type Actor, type Workspace, type Identity, ok, err, appError } from '@taskoid/domain';
import { currentMeSchema } from '@taskoid/contract';
import type { WorkspaceRepository } from '../ports.js';
import { serializeTestWrite, writeRequest } from '../testing/write.js';
import { getCurrentMe, getWorkspace, updateWorkspace } from './workspaces.js';
import { planHumanActor, ensureHumanActor } from '../actor-plan.js';
import { provisionWorkspace, planWorkspaceProvision } from './provision-workspace.js';

const uuid = '019b0000-0000-7000-8000-000000000001';
const workspace: Workspace = { id: uuid, tenantId: 'tenant', name: 'Home', slug: 'home', timezone: 'UTC', weekStart: 1, locale: 'en', createdAt: '2026-11-24T00:00:00.000Z' };
const actor: Actor = { id: uuid, tenantId: 'tenant', kind: 'human', displayName: 'Me', userId: 'user', agentKind: null, hostLabel: null, color: 'gray', disabledAt: null };
const identity: Identity = { actor, userId: 'user', name: 'Me', email: 'me@example.test', emailVerified: false, tenantId: 'tenant', tenantSlug: 'home', tenantName: 'Home', staffRole: 'owner', memberId: null };
const ctx = { identity, tenantCreationMode: 'closed' as const };
const makeDeps = () => {
  const workspaces: WorkspaceRepository = {
    applyHumanActor: async () => ok(actor),
    find: vi.fn(async () => workspace), findActor: vi.fn(async () => actor),
    findInbox: vi.fn(async () => ({ id: uuid, tenantId: 'tenant', key: 'INB' as const, name: 'Inbox' as const })),
    applyUpdate: vi.fn(async (plan) => ok({ response: plan.response, replayed: false })),
    applyProvision: vi.fn(async (plan) => ok({ response: plan.response, replayed: false })),
  };
  return { workspaces, ids: { nextId: () => uuid }, clock: { nowIso: () => workspace.createdAt } };
};

describe('workspace use cases', () => {
  it('reuses an existing actor without writing', async () => {
    const deps = makeDeps();
    const apply = vi.spyOn(deps.workspaces, 'applyHumanActor');
    expect(await ensureHumanActor('tenant', { userId: 'user', name: 'Changed' }, deps)).toEqual(ok(actor));
    expect(apply).not.toHaveBeenCalled();
  });
  it('plans additional workspaces with the real caller metadata and email fallback', () => {
    const deps = { ...makeDeps(), baseDomain: 'example.test' };
    const plan = planWorkspaceProvision({ id: 'user', name: '', email: 'real-name@example.test' }, deps, {
      tenant: { id: 'additional', slug: 'additional', name: 'Additional', createdAt: workspace.createdAt }, ownerGrant: { id: 'grant' },
    }, { requestId: 'request', sessionId: 'session', source: 'api', host: 'example.test' });
    expect(plan.managedDomain).toBe('additional.example.test');
    expect(plan.rows[1]).toMatchObject({ displayName: 'real-name', userId: 'user' });
    expect(plan.request).toMatchObject({ principal: 'user:user', sessionId: 'session', source: 'api', requestId: 'request', actorUserId: 'user' });
  });
  it('plans a human actor with a system-only idempotency scope and a bounded display name', () => {
    const plan = planHumanActor('tenant', { userId: 'user', name: ' ' }, { nextId: () => uuid });
    expect(plan.result).toEqual({ ...actor, displayName: 'user' });
    expect(plan.request.principal).toBe('system:human-actor:user');
    expect(plan.audit[0]).toMatchObject({ action: 'actor.create' });
    expect(planHumanActor('tenant', { userId: 'user', name: 'A'.repeat(200) }, { nextId: () => uuid }).result.displayName).toHaveLength(120);
  });
  it('authorizes before all repository reads and writes', async () => {
    const deps = makeDeps();
    const denied = { ...ctx, identity: { ...identity, staffRole: null, memberId: null } };
    expect((await getWorkspace(denied, deps)).ok).toBe(false);
    expect((await getCurrentMe(denied, deps)).ok).toBe(false);
    expect((await updateWorkspace(denied, { locale: 'pl' }, deps, writeRequest, serializeTestWrite)).ok).toBe(false);
    expect(deps.workspaces.find).not.toHaveBeenCalled();
    expect(deps.workspaces.findInbox).not.toHaveBeenCalled();
  });
  it('returns public workspace, actor, Inbox and uuid user ids while preserving opaque provider ids', async () => {
    const deps = makeDeps();
    const me = await getCurrentMe(ctx, deps);
    expect(me.ok).toBe(true);
    if (!me.ok) throw new Error('Expected current user');
    expect(currentMeSchema.parse(me.value).user.id).toBe('user');
    expect(me.value.workspace.id).toMatch(/^wsp_/);
    const uuidMe = await getCurrentMe({ ...ctx, identity: { ...identity, userId: uuid } }, deps);
    expect(uuidMe.ok && uuidMe.value.user.id.startsWith('usr_')).toBe(true);
    expect((await getWorkspace(ctx, deps)).ok).toBe(true);
  });
  it('requires a workspace and Inbox and accepts no actor but rejects a disabled actor', async () => {
    const deps = makeDeps();
    vi.mocked(deps.workspaces.find).mockResolvedValue(null);
    expect((await getWorkspace(ctx, deps)).ok).toBe(false);
    expect((await getCurrentMe(ctx, deps)).ok).toBe(false);
    expect((await updateWorkspace(ctx, { name: 'Renamed' }, deps, writeRequest, serializeTestWrite)).ok).toBe(false);
    vi.mocked(deps.workspaces.find).mockResolvedValue(workspace);
    vi.mocked(deps.workspaces.findInbox).mockResolvedValue(null);
    expect((await getCurrentMe(ctx, deps)).ok).toBe(false);
    vi.mocked(deps.workspaces.findInbox).mockResolvedValue({ id: uuid, tenantId: 'tenant', name: 'Inbox', key: 'INB' });
    const me = await getCurrentMe({ ...ctx, identity: { ...identity, actor: null } }, deps);
    expect(me.ok).toBe(true);
    if (!me.ok) throw new Error('Expected current user');
    expect(currentMeSchema.parse(me.value).actor).toBeNull();
    expect((await getCurrentMe({ ...ctx, identity: { ...identity, actor: { ...actor, disabledAt: workspace.createdAt } } }, deps)).ok).toBe(false);
  });
  it('denies agent principals, missing sessions and disabled actors', async () => {
    for (const actorValue of [null, { ...actor, kind: 'agent' as const }, { ...actor, disabledAt: workspace.createdAt }]) {
      const deps = makeDeps();
      expect((await updateWorkspace({ ...ctx, identity: { ...identity, actor: actorValue } }, { locale: 'pl' }, deps, writeRequest, serializeTestWrite)).ok).toBe(false);
      expect(deps.workspaces.find).not.toHaveBeenCalled();
    }
    const deps = makeDeps();
    expect((await updateWorkspace(ctx, { locale: 'pl' }, deps, { ...writeRequest, sessionId: null }, serializeTestWrite)).ok).toBe(false);
  });
  it('validates before reading and previews without applying', async () => {
    const deps = makeDeps();
    expect((await updateWorkspace(ctx, { timezone: 'wrong' }, deps, writeRequest, serializeTestWrite)).ok).toBe(false);
    expect(deps.workspaces.find).not.toHaveBeenCalled();
    const preview = await updateWorkspace(ctx, { locale: 'pl' }, deps, { ...writeRequest, dryRun: true }, serializeTestWrite);
    expect(preview).toMatchObject({ ok: true, value: { dryRun: true, result: { locale: 'pl' }, changes: [{ field: 'locale', before: 'en', after: 'pl' }] } });
    expect(deps.workspaces.applyUpdate).not.toHaveBeenCalled();
    expect((await updateWorkspace(ctx, { locale: 'pl' }, deps, writeRequest, serializeTestWrite)).ok).toBe(true);
    expect(deps.workspaces.applyUpdate).toHaveBeenCalledWith(expect.objectContaining({ rows: [{ ...workspace, locale: 'pl' }] }), { locale: 'pl' }, workspace);
  });
  it('replans stale snapshots but preserves expired replay errors and caps contention', async () => {
    const deps = makeDeps();
    vi.mocked(deps.workspaces.applyUpdate).mockResolvedValueOnce(err(appError('conflict', 'stale', { reason: 'workspace_changed' })));
    expect((await updateWorkspace(ctx, { locale: 'pl' }, deps, writeRequest, serializeTestWrite)).ok).toBe(true);
    expect(deps.workspaces.applyUpdate).toHaveBeenCalledTimes(2);
    vi.mocked(deps.workspaces.applyUpdate).mockResolvedValue(err(appError('conflict', 'expired')));
    expect(await updateWorkspace(ctx, { locale: 'pl' }, deps, writeRequest, serializeTestWrite)).toEqual(err(appError('conflict', 'expired')));
    vi.mocked(deps.workspaces.applyUpdate).mockResolvedValue(err(appError('conflict', 'stale', { reason: 'workspace_changed' })));
    expect(await updateWorkspace(ctx, { locale: 'pl' }, deps, writeRequest, serializeTestWrite)).toMatchObject({ ok: false, error: { code: 'conflict' } });
    const existing = makeDeps();
    expect((await provisionWorkspace({ id: 'user', name: '', email: '' }, existing)).ok).toBe(true);
    expect(existing.workspaces.applyProvision).not.toHaveBeenCalled();
  });
  it('plans personal workspace, Inbox and owner actor with a stable idempotency scope independent of TENANT_CREATION', async () => {
    const deps = makeDeps();
    vi.mocked(deps.workspaces.find).mockResolvedValue(null);
    for (const user of [{ id: 'user', name: 'Zażółć gęślą jaźń', email: 'me@example.test' }, { id: 'short', name: '', email: 'a@example.test' }, { id: 'empty', name: '', email: '@example.test' }, { id: 'symbols', name: '***', email: 'me@example.test' }]) {
      expect((await provisionWorkspace(user, deps)).ok).toBe(true);
    }
    expect(deps.workspaces.applyProvision).toHaveBeenCalledWith(expect.objectContaining({
      tenantId: 'personal-user', rows: expect.arrayContaining([expect.objectContaining({ slug: expect.stringMatching(/^zazolc-gesla-jazn-/) }), expect.objectContaining({ key: 'INB' }), expect.objectContaining({ kind: 'human', userId: 'user' })]),
      request: expect.objectContaining({ idempotencyKey: 'personal-workspace', source: 'system', actorId: uuid }),
      audit: expect.arrayContaining([expect.objectContaining({ action: 'workspace.create' }), expect.objectContaining({ action: 'actor.create' }), expect.objectContaining({ action: 'project.create' })]),
    }));
  });
});
