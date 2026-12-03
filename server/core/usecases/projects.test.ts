import { describe, expect, it, vi } from 'vitest';
import { appError, err, projectSchema } from '@taskoid/domain';
import { catalogFixture } from '../testing/project-catalog.js';
import { serializeTestWrite, writeRequest } from '../testing/write.js';
import { getProject, listProjects, projectProposalError, writeProject } from './projects.js';

const setup = async () => {
  const f = catalogFixture();
  const write = (command: Parameters<typeof writeProject>[1], id: string | null, input: unknown = {}, request = writeRequest) => writeProject(f.ctx, command, id, input, f.deps, request, serializeTestWrite);
  expect((await write('create', null, { key: 'ONE', name: 'One' })).ok).toBe(true);
  const id = f.publicId('prj', f.state.projects[0]?.id);
  return { ...f, write, id };
};
describe('projects', () => {
  it('creates a public-id project with six default statuses and one audit event per entity', async () => {
    const f = await setup();
    expect(f.state.statuses).toHaveLength(6);
    expect(f.state.statuses.filter((s) => s.isDefault).map((s) => s.name)).toEqual(['Todo']);
    expect(f.writes[0]?.audit).toHaveLength(7);
    expect(new Set(f.writes[0]?.audit.map((e) => e.entityId)).size).toBe(7);
    expect(await getProject(f.ctx, f.id, f.deps)).toMatchObject({ ok: true, value: { id: f.id, name: 'One', version: 1 } });
  });
  it('depth 4 project is rejected with validation', async () => {
    const f = await setup();
    expect((await f.write('create', null, { key: 'TWO', name: 'Two', parentId: f.id })).ok).toBe(true);
    expect((await f.write('create', null, { key: 'THR', name: 'Three', parentId: f.publicId('prj', f.state.projects[1]?.id) })).ok).toBe(true);
    expect(await f.write('create', null, { key: 'FOUR', name: 'Four', parentId: f.publicId('prj', f.state.projects[2]?.id) })).toMatchObject({ ok: false, error: { code: 'validation' } });
  });
  it('rejects cycles, subtree depth overflow, missing parents and duplicate live keys', async () => {
    const f = await setup();
    await f.write('create', null, { key: 'TWO', name: 'Two', parentId: f.id });
    const second = f.publicId('prj', f.state.projects[1]?.id);
    expect(await f.write('update', f.id, { parentId: second })).toMatchObject({ ok: false, error: { code: 'validation' } });
    expect(await f.write('create', null, { key: 'ONE', name: 'Duplicate' })).toMatchObject({ ok: false, error: { code: 'conflict' } });
    expect(await f.write('create', null, { key: 'NEW', name: 'New', parentId: f.publicId('prj', f.deps.ids.nextId()) })).toMatchObject({ ok: false, error: { code: 'conflict' } });
    await f.write('create', null, { key: 'THREE', name: 'Three', parentId: second });
    await f.write('create', null, { key: 'ROOT', name: 'Root' });
    const root = f.publicId('prj', f.state.projects.at(-1)?.id);
    expect(await f.write('update', f.id, { parentId: root })).toMatchObject({ ok: false, error: { code: 'validation' } });
    expect(await f.write('delete', f.id)).toMatchObject({ ok: false, error: { code: 'conflict' } });
  });
  it('agent token creating a project gets proposal_required', async () => {
    const f = await setup();
    const actor = f.ctx.identity.actor;
    if (!actor) throw new Error('Actor required');
    f.ctx.identity.actor = { ...actor, kind: 'agent', userId: null, agentKind: 'other', hostLabel: 'test' };
    const read = vi.spyOn(f.deps.catalog, 'snapshot');
    for (const command of ['create', 'archive'] as const) expect(await f.write(command, command === 'create' ? null : f.id, { key: 'AG', name: 'Agent' })).toMatchObject({ ok: false, error: { code: 'proposal_required', details: { hint: expect.any(String) } } });
    expect(read).not.toHaveBeenCalled();
    expect(await f.write('delete', f.id)).toMatchObject({ ok: false, error: { code: 'forbidden' } });
    expect(await f.write('update', f.id, { sensitivity: 'sensitive' })).toMatchObject({ ok: false, error: { code: 'forbidden' } });
  });
  it('requires a proposal when an agent action transitions a project into archival', () => {
    const { ctx } = catalogFixture();
    const human = ctx.identity.actor;
    if (!human) throw new Error('Actor required');
    const archive = { fromArchivedAt: null, toArchivedAt: '2026-11-25T10:00:00Z' };
    expect(projectProposalError(ctx, archive)).toBeNull();
    ctx.identity.actor = { ...human, kind: 'agent', userId: null, agentKind: 'other', hostLabel: 'test' };
    expect(projectProposalError(ctx, archive)).toEqual(projectProposalError(ctx, 'archive'));
    expect(projectProposalError(ctx, archive)).toMatchObject({ code: 'proposal_required' });
    expect(projectProposalError(ctx, { fromArchivedAt: archive.toArchivedAt, toArchivedAt: null })).toBeNull();
    expect(projectProposalError(ctx, { fromArchivedAt: archive.toArchivedAt, toArchivedAt: archive.toArchivedAt })).toBeNull();
  });
  it('protects Inbox archive, delete, re-parent and reserved key', async () => {
    const f = await setup();
    f.state.projects[0] = projectSchema.parse({ ...f.state.projects[0], isInbox: true, key: 'INB' });
    for (const command of ['archive', 'delete'] as const) expect(await f.write(command, f.id)).toMatchObject({ ok: false, error: { code: 'conflict' } });
    expect(await f.write('update', f.id, { parentId: f.id })).toMatchObject({ ok: false, error: { code: 'conflict' } });
    expect(await f.write('update', f.id, { key: 'NEW' })).toMatchObject({ ok: false, error: { code: 'conflict' } });
    expect((await f.write('update', f.id, { name: 'My Inbox' })).ok).toBe(true);
  });
  it('lists cursor pages, archives, restores, soft deletes and reuses a deleted key', async () => {
    const f = await setup();
    await f.write('create', null, { key: 'TWO', name: 'Two' });
    const first = await listProjects(f.ctx, { limit: 1 }, f.deps);
    if (!first.ok || !first.value.nextCursor) throw new Error('Expected cursor');
    expect((await listProjects(f.ctx, { cursor: first.value.nextCursor }, f.deps))).toMatchObject({ ok: true, value: { items: [{ key: 'TWO' }], nextCursor: null } });
    await f.write('archive', f.id);
    expect(await listProjects(f.ctx, {}, f.deps)).toMatchObject({ ok: true, value: { items: [{ key: 'TWO' }] } });
    const archived = await listProjects(f.ctx, { includeArchived: 'true' }, f.deps);
    expect(archived.ok && archived.value.items.length).toBe(2);
    expect((await f.write('unarchive', f.id)).ok).toBe(true);
    expect(await getProject(f.ctx, f.id, f.deps)).toMatchObject({ ok: true, value: { archivedAt: null } });
    const restored = await listProjects(f.ctx, {}, f.deps);
    expect(restored.ok && restored.value.items.map((p) => p.id)).toContain(f.id);
    expect((await f.write('update', f.id, { description: '# Markdown', parentId: null, sensitivity: 'sensitive' })).ok).toBe(true);
    await f.write('delete', f.id);
    expect(f.state.projects.find((p) => p.key === 'ONE')?.deletedAt).not.toBeNull();
    expect(await getProject(f.ctx, f.id, f.deps)).toMatchObject({ ok: false, error: { code: 'not_found' } });
    expect((await f.write('create', null, { key: 'ONE', name: 'Again' })).ok).toBe(true);
  });
  it('dryRun writes nothing and receipts replay after delete without new audit', async () => {
    const f = await setup();
    expect(await f.write('create', null, { key: 'PRE', name: 'Preview' }, { ...writeRequest, dryRun: true })).toMatchObject({ ok: true, value: { dryRun: true } });
    expect(f.writes).toHaveLength(1);
    const request = { ...writeRequest, idempotencyKey: 'delete-project' };
    const first = await f.write('delete', f.id, {}, request);
    expect(await f.write('delete', f.id, {}, request)).toMatchObject({ ok: true, value: { replayed: true } });
    expect(f.writes).toHaveLength(2); expect(first.ok).toBe(true);
    expect(await f.write('delete', f.id, {}, { ...request, requestHash: 'other' })).toMatchObject({ ok: false, error: { code: 'idempotency_key_reused' } });
  });
  it('authorizes first and rejects invalid ids, queries, fields and sessionless destructive writes', async () => {
    const f = await setup();
    expect(await f.write('delete', f.id, {}, { ...writeRequest, sessionId: null })).toMatchObject({ ok: false, error: { code: 'forbidden' } });
    for (const input of [{ key: 'a', name: 'bad' }, { key: 'NEW', name: 'x'.repeat(121) }, { key: 'NEW', name: 'New', description: '😀'.repeat(8193) }, { key: 'NEW', name: 'New', isInbox: true }]) expect(await f.write('create', null, input)).toMatchObject({ ok: false, error: { code: 'validation' } });
    expect((await f.write('update', 'bad', { name: 'No' })).ok).toBe(false);
    expect((await getProject(f.ctx, 'bad', f.deps)).ok).toBe(false);
    expect((await listProjects(f.ctx, { cursor: 'bad' }, f.deps)).ok).toBe(false);
    expect((await f.write('archive', f.publicId('prj', f.deps.ids.nextId()))).ok).toBe(false);
    f.ctx.identity.staffRole = null;
    const read = vi.spyOn(f.deps.catalog, 'snapshot');
    expect((await f.write('create', null, {})).ok).toBe(false);
    expect((await listProjects(f.ctx, {}, f.deps)).ok).toBe(false);
    expect((await getProject(f.ctx, f.id, f.deps)).ok).toBe(false);
    expect(read).not.toHaveBeenCalled();
  });
  it('retries revision conflicts but propagates infra failures and bounded exhaustion', async () => {
    const f = await setup();
    const apply = vi.spyOn(f.deps.catalog, 'apply');
    apply.mockResolvedValueOnce(err(appError('conflict', 'Stale', { reason: 'workspace_changed' })));
    expect((await f.write('update', f.id, { name: 'Retried' })).ok).toBe(true);
    apply.mockResolvedValue(err(appError('conflict', 'Stale', { reason: 'workspace_changed' })));
    expect((await f.write('update', f.id, { name: 'Exhaust' })).ok).toBe(false);
    apply.mockRejectedValue(new Error('offline'));
    await expect(f.write('update', f.id, { name: 'Fails' })).rejects.toThrow('offline');
  });
});

it('isolates project ids and key uniqueness by workspace', async () => {
  const f = await setup();
  f.ctx.identity.tenantId = 'other';
  expect((await getProject(f.ctx, f.id, f.deps)).ok).toBe(false);
  expect((await f.write('update', f.id, { name: 'Cross-workspace' })).ok).toBe(false);
  expect((await f.write('create', null, { key: 'ONE', name: 'Other workspace' })).ok).toBe(true);
  const result = await listProjects(f.ctx, {}, f.deps);
  expect(result.ok && result.value.items.map((p) => p.name)).toEqual(['Other workspace']);
});

it('invalid parent UUID bits are validation errors while missing valid parents remain conflicts', async () => {
  for (const command of ['create', 'update'] as const) {
    const f = await setup();
    const id = command === 'create' ? null : f.id;
    expect(await f.write(command, id, { key: 'PARENT', name: 'Parent', parentId: 'prj_11111111111111111111111111' })).toMatchObject({ ok: false, error: { code: 'validation' } });
    expect(await f.write(command, id, { key: 'PARENT', name: 'Parent', parentId: f.publicId('prj', f.deps.ids.nextId()) })).toMatchObject({ ok: false, error: { code: 'conflict' } });
    expect((await f.write(command, id, { key: 'PARENT', name: 'Parent', parentId: null })).ok).toBe(true);
  }
});

it.each(['create', 'update', 'archive', 'unarchive', 'delete'] as const)('%s reports exact unknown fields', async (command) => {
  const f = await setup();
  expect(await f.write(command, command === 'create' ? null : f.id, { ...(command === 'create' ? { key: 'NEW', name: 'New' } : {}), surprise: true, secret: 'no' })).toMatchObject({ ok: false, error: { code: 'validation', details: { unknownFields: ['surprise', 'secret'] } } });
});

it('project reads request bounded repository pages without materializing write snapshots', async () => {
  const f = await setup();
  const snapshot = vi.spyOn(f.deps.catalog, 'snapshot').mockRejectedValue(new Error('Read must not snapshot'));
  const find = vi.spyOn(f.deps.catalog, 'findProject');
  const list = vi.spyOn(f.deps.catalog, 'listProjects');
  expect((await getProject(f.ctx, f.id, f.deps)).ok).toBe(true);
  expect((await listProjects(f.ctx, { limit: 1, includeArchived: 'true' }, f.deps)).ok).toBe(true);
  expect(find).toHaveBeenCalledWith('tenant', f.state.projects[0]?.id);
  expect(list).toHaveBeenCalledWith('tenant', { limit: 1, after: null, includeArchived: true, includeOpenTaskCount: false });
  expect(snapshot).not.toHaveBeenCalled();
});

describe('project restore', () => {
  it('restores a trashed project unless its key or parent is unavailable', async () => {
    const f = await setup();
    expect((await f.write('create', null, { key: 'KID', name: 'Kid', parentId: f.id })).ok).toBe(true);
    const kid = f.publicId('prj', f.state.projects.at(-1)?.id);
    expect(await f.write('restore', f.id)).toMatchObject({ ok: false, error: { code: 'not_found' } });
    expect((await f.write('delete', kid)).ok).toBe(true);
    expect((await f.write('delete', f.id)).ok).toBe(true);
    expect(await f.write('restore', kid)).toMatchObject({ ok: false, error: { code: 'conflict', details: { reason: 'parent_trashed' } } });
    expect((await f.write('create', null, { key: 'ONE', name: 'Usurper' })).ok).toBe(true);
    expect(await f.write('restore', f.id)).toMatchObject({ ok: false, error: { code: 'conflict', details: { reason: 'key_taken' } } });
    expect((await f.write('delete', f.publicId('prj', f.state.projects.at(-1)?.id))).ok).toBe(true);
    expect(await f.write('restore', f.id, {}, { ...writeRequest, sessionId: null })).toMatchObject({ ok: false, error: { code: 'forbidden' } });
    expect(await f.write('restore', f.id)).toMatchObject({ ok: true });
    expect(f.writes.at(-1)?.audit.map((event) => event.action)).toEqual(['project.restore']);
    expect(await f.write('restore', kid)).toMatchObject({ ok: true });
  });
});
