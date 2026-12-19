import { describe, expect, it, vi } from 'vitest';
import { appError, err, ok, taskSchema } from '@taskoid/domain';
import { taskCatalogFixture } from '../testing/task-catalog.js';
import { serializeTestWrite, writeRequest } from '../testing/write.js';
import { addTask, getTask, listTasks, planTask } from './tasks.js';
import { writeLabel } from './labels.js';
import { writeProject } from './projects.js';
import { writeSection } from './sections.js';
import { writeTask } from './task-update.js';
import { trashTask } from './task-trash.js';

const create = (f: ReturnType<typeof taskCatalogFixture>, input: unknown = { title: 'Task' }) => addTask(f.ctx, input, f.deps, writeRequest, serializeTestWrite);

describe('tasks plan/apply', () => {
  it('title-only create lands in Inbox with default status and ref INB-1', async () => {
    const f = taskCatalogFixture();
    expect(await create(f, { title: ' First task ' })).toMatchObject({ ok: true });
    const task = f.state.tasks[0];
    expect(task).toMatchObject({ title: 'First task', projectId: f.project.id, ref: 'INB-1', priority: 4, statusCategory: 'unstarted', version: 1, createdByActorId: f.ctx.identity.actor?.id, updatedByActorId: f.ctx.identity.actor?.id });
    expect(f.writes[0]?.audit).toHaveLength(1);
    expect(f.writes[0]?.audit[0]).toMatchObject({ entityType: 'task', action: 'task.create' });
    expect(await getTask(f.ctx, 'inb-1', f.deps)).toMatchObject({ ok: true, value: { task: { ref: 'INB-1' } } });
  });
  it('plans deterministically and previews without writes or counter allocation', async () => {
    const f = taskCatalogFixture();
    const reads = { id: f.project.id, auditId: f.project.id, at: f.deps.clock.nowIso() };
    expect(planTask(f.ctx, { title: 'Plan' }, f.state, reads)).toEqual(planTask(f.ctx, { title: 'Plan' }, f.state, reads));
    const apply = vi.spyOn(f.deps.catalog, 'apply');
    expect(await addTask(f.ctx, { title: 'Preview' }, f.deps, { ...writeRequest, dryRun: true }, serializeTestWrite)).toMatchObject({ ok: true, value: { dryRun: true, result: { task: { ref: 'INB-1' } } } });
    expect(apply).not.toHaveBeenCalled();
    expect(f.state.tasks).toEqual([]);
    expect(f.state.refNumbers[f.project.id]).toBe(1);
  });
  it('date-only due round-trips without timezone shift', async () => {
    const f = taskCatalogFixture();
    const due = { kind: 'date', date: '2026-03-29' };
    expect(await create(f, { title: 'DST', due })).toMatchObject({ ok: true });
    expect(f.state.tasks[0]?.due).toEqual(due);
    expect(await getTask(f.ctx, 'INB-1', f.deps)).toMatchObject({ ok: true, value: { task: { due } } });
  });
  it('round-trips task fields, derives status and appends ranks', async () => {
    const f = taskCatalogFixture();
    await writeLabel(f.ctx, 'create', null, { name: 'Label', color: 'red' }, f.deps, writeRequest, serializeTestWrite);
    await writeSection(f.ctx, 'create', null, { name: 'Section', projectId: f.publicId('prj', f.project.id) }, f.deps, writeRequest, serializeTestWrite);
    const labelId = f.publicId('lbl', f.state.labels[0]?.id);
    const input = { title: '<b>Plain text</b>', description: '# Markdown', projectId: f.publicId('prj', f.project.id), sectionId: f.publicId('sec', f.state.sections[0]?.id),
      labelIds: [labelId], priority: 1, deadline: { kind: 'instant', at: '2026-11-24T10:00:00Z', tz: 'Europe/Warsaw' }, start: { kind: 'date', date: '2026-11-20' },
      durationMinutes: 100000, estimate: 2.5, blocked: true, blockedReason: 'Waiting', assigneeActorId: f.publicId('act', f.ctx.identity.actor?.id), externalRefs: [{ source: 'import', id: 'one', url: 'https://example.test/task' }] };
    expect(await create(f, input)).toMatchObject({ ok: true });
    expect(await getTask(f.ctx, 'INB-1', f.deps)).toMatchObject({ ok: true, value: { task: input } });
    expect(await create(f)).toMatchObject({ ok: true });
    expect(f.state.tasks[1]?.ref).toBe('INB-2');
    expect((f.state.tasks[1]?.rank ?? '') > (f.state.tasks[0]?.rank ?? '')).toBe(true);
    const list = await listTasks(f.ctx, { projectId: input.projectId, labelId }, f.deps);
    expect(list).toMatchObject({ ok: true, value: { items: [{ title: input.title }] } });
    if (!list.ok) throw new Error('Expected list');
    expect(list.value.items).toHaveLength(1);
    expect(list.value.items[0]).not.toHaveProperty('description');
  });
  it.each(['completed', 'cancelled'])('requires allowTerminal for %s and sets server timestamp', async (category) => {
    const f = taskCatalogFixture();
    const statusId = f.publicId('sts', f.state.statuses.find((s) => s.category === category)?.id);
    expect(await create(f, { title: 'Terminal', statusId })).toMatchObject({ ok: false, error: { code: 'validation' } });
    expect(await create(f, { title: 'Terminal', statusId, allowTerminal: true })).toMatchObject({ ok: true });
    expect(f.state.tasks[0]).toMatchObject({ statusCategory: category, [category === 'completed' ? 'completedAt' : 'cancelledAt']: f.deps.clock.nowIso() });
  });
  it('keeps an imported completion time only for a completed status in the past', async () => {
    const f = taskCatalogFixture();
    const statusId = (category: string) => f.publicId('sts', f.state.statuses.find((s) => s.category === category)?.id);
    const completed = { title: 'Done long ago', statusId: statusId('completed'), allowTerminal: true };
    expect(await create(f, { ...completed, completedAt: '2099-01-01T00:00:00Z' })).toMatchObject({ ok: false, error: { code: 'validation' } });
    expect(await create(f, { title: 'Open', statusId: statusId('cancelled'), allowTerminal: true, completedAt: '2020-01-01T00:00:00Z' })).toMatchObject({ ok: false, error: { code: 'validation' } });
    expect(await create(f, { ...completed, completedAt: '2020-01-01T01:00:00+01:00' })).toMatchObject({ ok: true });
    expect(f.state.tasks[0]).toMatchObject({ statusCategory: 'completed', completedAt: '2020-01-01T00:00:00.000Z' });
  });
  it.each([
    { title: '' }, { title: ' ' }, { title: 'x'.repeat(501) }, { title: 'X', description: 'ą'.repeat(16385) },
    { title: 'X', statusCategory: 'completed' }, { title: 'X', createdByActorId: 'fake' }, { title: 'X', priority: 0 }, { title: 'X', priority: 5 },
    { title: 'X', durationMinutes: 0 }, { title: 'X', durationMinutes: 100001 }, { title: 'X', blockedReason: 'x'.repeat(281) },
    { title: 'X', due: { kind: 'date', date: '2026-02-30' } }, { title: 'X', due: { kind: 'instant', at: '2026-01-01T00:00:00+01:00', tz: 'UTC' } },
    { title: 'X', due: { kind: 'instant', at: '2026-01-01T00:00:00Z', tz: 'Invalid/Zone' } },
    { title: 'X', externalRefs: [{ source: 'one', id: '1' }, { source: 'one', id: '1' }] },
  ])('rejects invalid or read-only fields %#', async (input) => {
    const f = taskCatalogFixture();
    expect(await create(f, input)).toMatchObject({ ok: false, error: { code: 'validation' } });
    expect(f.writes).toEqual([]);
  });
  it.each(['projectId', 'statusId', 'sectionId', 'assigneeActorId', 'labelIds'])('rejects another workspace %s as not found', async (field) => {
    const f = taskCatalogFixture();
    const prefix = field === 'projectId' ? 'prj' : field === 'statusId' ? 'sts' : field === 'sectionId' ? 'sec' : field === 'labelIds' ? 'lbl' : 'act';
    const id = f.publicId(prefix, f.deps.ids.nextId());
    expect(await create(f, { title: 'Cross-tenant', [field]: field === 'labelIds' ? [id] : id })).toMatchObject({ ok: false, error: { code: 'not_found' } });
  });
  it('rejects statuses and sections from another project', async () => {
    const f = taskCatalogFixture();
    await writeProject(f.ctx, 'create', null, { key: 'OTHER', name: 'Other' }, f.deps, writeRequest, serializeTestWrite);
    const other = f.state.projects.find((p) => p.key === 'OTHER');
    const statusId = f.publicId('sts', f.state.statuses.find((s) => s.projectId === other?.id)?.id);
    expect(await create(f, { title: 'Wrong status', statusId })).toMatchObject({ ok: false, error: { code: 'not_found' } });
    await writeSection(f.ctx, 'create', null, { name: 'Other section', projectId: f.publicId('prj', other?.id) }, f.deps, writeRequest, serializeTestWrite);
    const before = structuredClone(f.writes);
    const sectionId = f.publicId('sec', f.state.sections[0]?.id);
    expect(await create(f, { title: 'Wrong section', sectionId, statusId: f.publicId('sts', f.state.statuses.find((s) => s.projectId === f.project.id && s.isDefault)?.id) })).toMatchObject({ ok: false, error: { code: 'not_found' } });
    expect(f.state.tasks).toEqual([]);
    expect(f.writes).toEqual(before);
  });
  it('keeps refs aligned with a project key change and reserves keys held by live tasks', async () => {
    const f = taskCatalogFixture();
    await writeProject(f.ctx, 'create', null, { key: 'OLD', name: 'Old' }, f.deps, writeRequest, serializeTestWrite);
    const project = f.state.projects.find((p) => p.key === 'OLD');
    const projectId = f.publicId('prj', project?.id);
    await create(f, { title: 'Stable id', projectId });
    expect(await writeProject(f.ctx, 'update', projectId, { key: 'NEW' }, f.deps, writeRequest, serializeTestWrite)).toMatchObject({ ok: true });
    expect(f.state.tasks[0]).toMatchObject({ ref: 'NEW-1', version: 2 });
    expect(f.writes.at(-1)?.audit.map((e) => e.entityType)).toEqual(['project', 'task']);
    await writeProject(f.ctx, 'delete', projectId, {}, f.deps, writeRequest, serializeTestWrite);
    expect(await writeProject(f.ctx, 'create', null, { key: 'NEW', name: 'Duplicate' }, f.deps, writeRequest, serializeTestWrite)).toMatchObject({ ok: false, error: { code: 'conflict' } });
  });
  it('upserts external refs without another write and rejects ambiguous matches', async () => {
    const f = taskCatalogFixture();
    const input = { title: 'External', externalRefs: [{ source: 'test', id: 'one' }] };
    await create(f, input);
    expect(await create(f, input)).toMatchObject({ ok: true, value: { response: { status: 200 } } });
    expect(f.writes).toHaveLength(1);
    await create(f, { title: 'Second', externalRefs: [{ source: 'test', id: 'two' }] });
    expect(await create(f, { title: 'Ambiguous', externalRefs: [{ source: 'test', id: 'one' }, { source: 'test', id: 'two' }] })).toMatchObject({ ok: false, error: { code: 'conflict' } });
    expect(await addTask(f.ctx, input, f.deps, { ...writeRequest, dryRun: true }, serializeTestWrite)).toMatchObject({ ok: true, value: { dryRun: true, changes: [] } });
  });
  it('answers an external-ref match only inside the token projects and with its body only for tasks:read', async () => {
    const f = taskCatalogFixture();
    const input = { title: 'External', description: 'Private body', externalRefs: [{ source: 'test', id: 'one' }] };
    await create(f, input);
    const owner = f.publicId('tsk', f.state.tasks[0]?.id);
    expect(await writeProject(f.ctx, 'create', null, { key: 'AWAY', name: 'Away' }, f.deps, writeRequest, serializeTestWrite)).toMatchObject({ ok: true });
    const away = f.state.projects.at(-1)?.id ?? '';
    const token = (scopes: string[], projectId: string) => ({ ...f.ctx, identity: { ...f.ctx.identity, scopes, projectAccess: { mode: 'listed' as const, projectIds: [projectId] } } });
    const writes = f.writes.length;
    for (const dryRun of [false, true]) {
      const outside = await addTask(token(['tasks:create', 'tasks:read'], away), { ...input, projectId: f.publicId('prj', away) }, f.deps, { ...writeRequest, dryRun }, serializeTestWrite);
      expect(outside).toMatchObject({ ok: false, error: { code: 'not_found' } });
      expect(JSON.stringify(outside)).not.toContain(owner);
      const capture = await addTask(token(['tasks:create'], f.project.id), input, f.deps, { ...writeRequest, dryRun }, serializeTestWrite);
      expect(capture).toMatchObject({ ok: false, error: { code: 'conflict', details: { reason: 'external_ref_exists' } } });
      expect(JSON.stringify(capture)).not.toContain('Private body');
    }
    expect(await addTask(token(['tasks:create', 'tasks:read'], f.project.id), input, f.deps, writeRequest, serializeTestWrite)).toMatchObject({ ok: true, value: { response: { status: 200 } } });
    expect(f.writes).toHaveLength(writes);
  });
  it('answers not found before a conflict when one named external ref belongs to an unlisted project', async () => {
    const f = taskCatalogFixture();
    await create(f, { title: 'Visible', externalRefs: [{ source: 'test', id: 'one' }] });
    expect(await writeProject(f.ctx, 'create', null, { key: 'AWAY', name: 'Away' }, f.deps, writeRequest, serializeTestWrite)).toMatchObject({ ok: true });
    const away = f.publicId('prj', f.state.projects.at(-1)?.id);
    await create(f, { title: 'Hidden', projectId: away, externalRefs: [{ source: 'test', id: 'two' }] });
    const hidden = f.publicId('tsk', f.state.tasks.at(-1)?.id);
    const listed = { ...f.ctx, identity: { ...f.ctx.identity, scopes: ['tasks:create', 'tasks:read'], projectAccess: { mode: 'listed' as const, projectIds: [f.project.id] } } };
    const input = { title: 'Probe', externalRefs: [{ source: 'test', id: 'one' }, { source: 'test', id: 'two' }] };
    const writes = f.writes.length;
    for (const dryRun of [false, true]) {
      const probe = await addTask(listed, input, f.deps, { ...writeRequest, dryRun }, serializeTestWrite);
      expect(probe).toMatchObject({ ok: false, error: { code: 'not_found' } });
      expect(JSON.stringify(probe)).not.toContain(hidden);
    }
    expect(await create(f, input)).toMatchObject({ ok: false, error: { code: 'conflict' } });
    expect(f.writes).toHaveLength(writes);
  });
  it('redacts sensitive project tasks for a token without sensitive:read', async () => {
    const f = taskCatalogFixture();
    await create(f, { title: 'Secret', description: 'Private body', externalRefs: [{ source: 'test', id: 'inv-1' }] });
    f.project.sensitivity = 'sensitive';
    const token = (scopes: string[]) => ({ ...f.ctx, identity: { ...f.ctx.identity, scopes, projectAccess: { mode: 'all_including_future' as const } } });
    const blind = token(['tasks:read']);
    expect(await getTask(blind, 'INB-1', f.deps)).toMatchObject({ ok: true, value: { task: { title: 'Secret', description: '[sensitive]', externalRefs: [] } } });
    const listed = await listTasks(blind, {}, f.deps);
    expect(listed).toMatchObject({ ok: true, value: { items: [{ title: 'Secret', externalRefs: [] }] } });
    expect(JSON.stringify(listed)).not.toContain('inv-1');
    expect(await getTask(token(['tasks:read', 'sensitive:read']), 'INB-1', f.deps)).toMatchObject({ ok: true, value: { task: { description: 'Private body' } } });
    expect(await getTask(f.ctx, 'INB-1', f.deps)).toMatchObject({ ok: true, value: { task: { description: 'Private body' } } });
  });
  it('redacts a sensitive create preview for a token without sensitive:read', async () => {
    const f = taskCatalogFixture();
    f.project.sensitivity = 'sensitive';
    const token = (scopes: string[]) => ({ ...f.ctx, identity: { ...f.ctx.identity, scopes, projectAccess: { mode: 'all_including_future' as const } } });
    const input = { title: 'Secret', description: 'Private body', blocked: true, blockedReason: 'Private reason', externalRefs: [{ source: 'test', id: 'inv-1' }] };
    const preview = (ctx: typeof f.ctx) => addTask(ctx, input, f.deps, { ...writeRequest, dryRun: true }, serializeTestWrite);
    const blind = await preview(token(['tasks:create']));
    expect(blind).toMatchObject({ ok: true, value: { dryRun: true, changes: expect.arrayContaining([
      expect.objectContaining({ field: 'title', after: 'Secret' }), expect.objectContaining({ field: 'description', before: null, after: '[sensitive]' }),
      expect.objectContaining({ field: 'blockedReason', after: '[sensitive]' }), expect.objectContaining({ field: 'externalRefs', after: [] })]) } });
    for (const secret of ['Private body', 'Private reason', 'inv-1']) expect(JSON.stringify(blind)).not.toContain(secret);
    for (const ctx of [token(['tasks:create', 'sensitive:read']), f.ctx]) {
      const seen = JSON.stringify(await preview(ctx));
      for (const secret of ['Private body', 'Private reason', 'inv-1']) expect(seen).toContain(secret);
    }
    expect(f.writes).toHaveLength(0);
  });
  it('replays a stored create only inside the token projects and redacts it once the project is sensitive', async () => {
    const f = taskCatalogFixture();
    expect(await writeProject(f.ctx, 'create', null, { key: 'AWAY', name: 'Away' }, f.deps, writeRequest, serializeTestWrite)).toMatchObject({ ok: true });
    const away = f.state.projects.at(-1)?.id ?? '';
    const token = { ...f.ctx, identity: { ...f.ctx.identity, scopes: ['tasks:create', 'tasks:read'], projectAccess: { mode: 'listed' as const, projectIds: [f.project.id] } } };
    const input = { title: 'Secret', description: 'Private body', externalRefs: [{ source: 'test', id: 'inv-1' }] };
    const request = { ...writeRequest, principal: 'token:t1', idempotencyKey: 'create-key' };
    const replay = () => addTask(token, input, f.deps, request, serializeTestWrite);
    expect(await replay()).toMatchObject({ ok: true, value: { replayed: false } });
    expect(JSON.stringify(await replay())).toContain('Private body');
    f.project.sensitivity = 'sensitive';
    const redacted = await replay();
    if (!redacted.ok || 'dryRun' in redacted.value) throw new Error('Expected a replay');
    expect(redacted.value.replayed).toBe(true);
    expect(JSON.parse(redacted.value.response.body).data.task).toMatchObject({ title: 'Secret', description: '[sensitive]', externalRefs: [] });
    expect(redacted.value.response.body).not.toMatch(/Private body|inv-1/);
    const id = f.publicId('tsk', f.state.tasks[0]?.id);
    expect(await writeTask(f.ctx, 'update', id, { projectId: f.publicId('prj', away) }, f.deps, writeRequest, serializeTestWrite)).toMatchObject({ ok: true });
    const writes = f.writes.length;
    expect(await replay()).toEqual({ ok: false, error: { code: 'not_found', message: 'Task not found' } });
    expect(f.state.tasks).toHaveLength(1);
    expect(f.writes).toHaveLength(writes);
  });
  it('refuses a stored task replay to a mutation-only token without applying the write again', async () => {
    const f = taskCatalogFixture();
    const token = (scopes: string[]) => ({ ...f.ctx, identity: { ...f.ctx.identity, scopes, projectAccess: { mode: 'all_including_future' as const } } });
    const refused = { ok: false, error: { code: 'conflict', message: 'This request was already applied; the token cannot read the stored task', details: { reason: 'already_applied' } } };
    const input = { title: 'Captured', description: 'Private body' };
    const createRequest = { ...writeRequest, principal: 'token:capture', idempotencyKey: 'capture-key' };
    const capture = () => addTask(token(['tasks:create']), input, f.deps, createRequest, serializeTestWrite);
    const created = await capture();
    if (!created.ok || 'dryRun' in created.value) throw new Error('Expected a stored create');
    expect(created.value.replayed).toBe(false);
    expect(await capture()).toEqual(refused);
    const id = f.publicId('tsk', f.state.tasks[0]?.id);
    const updateRequest = { ...writeRequest, principal: 'token:update', idempotencyKey: 'update-key' };
    const rename = (scopes: string[]) => writeTask(token(scopes), 'update', id, { description: 'Renamed body' }, f.deps, updateRequest, serializeTestWrite);
    const renamed = await rename(['tasks:update']);
    if (!renamed.ok || 'dryRun' in renamed.value) throw new Error('Expected a stored update');
    expect(renamed.value.replayed).toBe(false);
    expect(await rename(['tasks:update'])).toEqual(refused);
    vi.spyOn(f.deps.catalog, 'replay').mockResolvedValueOnce(ok(null));
    vi.spyOn(f.deps.catalog, 'apply').mockResolvedValueOnce(ok({ response: renamed.value.response, replayed: true }));
    expect(await rename(['tasks:update'])).toEqual(refused);
    const writes = f.writes.length;
    expect(await rename(['tasks:update', 'tasks:read'])).toMatchObject({ ok: true, value: { replayed: true, response: { body: expect.stringContaining('Renamed body') } } });
    expect(await addTask(token(['tasks:create', 'tasks:read']), input, f.deps, createRequest, serializeTestWrite)).toMatchObject({ ok: true, value: { replayed: true } });
    expect(f.state.tasks).toHaveLength(1);
    expect(f.writes).toHaveLength(writes);
  });
  it('answers not_found for a trashed external-ref owner outside the token projects', async () => {
    const f = taskCatalogFixture();
    expect(await writeProject(f.ctx, 'create', null, { key: 'AWAY', name: 'Away' }, f.deps, writeRequest, serializeTestWrite)).toMatchObject({ ok: true });
    const away = f.state.projects.at(-1)?.id ?? '';
    expect(await create(f, { title: 'Owner', externalRefs: [{ source: 'gh', id: '9' }] })).toMatchObject({ ok: true });
    expect(await trashTask(f.ctx, 'delete', 'INB-1', {}, f.deps, writeRequest, serializeTestWrite)).toMatchObject({ ok: true });
    const token = (projectId: string) => ({ ...f.ctx, identity: { ...f.ctx.identity, scopes: ['tasks:create', 'tasks:read'], projectAccess: { mode: 'listed' as const, projectIds: [projectId] } } });
    const again = (projectId: string) => addTask(token(projectId), { title: 'Again', projectId: f.publicId('prj', projectId), externalRefs: [{ source: 'gh', id: '9' }] }, f.deps, writeRequest, serializeTestWrite);
    const outside = await again(away);
    expect(outside).toEqual({ ok: false, error: { code: 'not_found', message: 'Task not found' } });
    expect(await again(f.project.id)).toMatchObject({ ok: false, error: { code: 'conflict', details: { reason: 'external_ref_trashed' } } });
    expect(f.state.tasks).toHaveLength(1);
  });
  it('replays idempotent writes and retries a revision conflict', async () => {
    const f = taskCatalogFixture();
    const request = { ...writeRequest, idempotencyKey: 'key' };
    const first = await addTask(f.ctx, { title: 'First' }, f.deps, request, serializeTestWrite);
    expect(first.ok).toBe(true);
    expect(await addTask(f.ctx, { title: 'First' }, f.deps, request, serializeTestWrite)).toMatchObject({ ok: true, value: { replayed: true } });
    expect(await addTask(f.ctx, { title: 'Different' }, f.deps, { ...request, requestHash: 'different' }, serializeTestWrite)).toMatchObject({ ok: false, error: { code: 'idempotency_key_reused' } });
    vi.spyOn(f.deps.catalog, 'apply').mockResolvedValueOnce(err(appError('conflict', 'Changed', { reason: 'workspace_changed' })));
    expect(await create(f)).toMatchObject({ ok: true });
    expect(f.state.tasks).toHaveLength(2);
  });
  it('authorizes before validation and reads, and rejects missing or disabled actors', async () => {
    const f = taskCatalogFixture();
    const snapshot = vi.spyOn(f.deps.catalog, 'snapshot');
    const denied = { ...f.ctx, identity: { ...f.ctx.identity, staffRole: null, memberId: null } };
    expect(await addTask(denied, {}, f.deps, writeRequest, serializeTestWrite)).toMatchObject({ ok: false, error: { code: 'forbidden' } });
    expect(await getTask(denied, 'INB-1', f.deps)).toMatchObject({ ok: false });
    expect(await listTasks(denied, {}, f.deps)).toMatchObject({ ok: false });
    expect(planTask(denied, {}, f.state, { id: '', auditId: '', at: '' })).toMatchObject({ ok: false });
    expect(snapshot).not.toHaveBeenCalled();
    f.ctx.identity.actor = null;
    expect(await create(f)).toMatchObject({ ok: false, error: { code: 'forbidden' } });
  });
  it('validates read keys, omits deleted rows and propagates infrastructure failures', async () => {
    const f = taskCatalogFixture();
    expect(await getTask(f.ctx, 'invalid', f.deps)).toMatchObject({ ok: false, error: { code: 'validation' } });
    expect(await getTask(f.ctx, 'INB-99', f.deps)).toMatchObject({ ok: false, error: { code: 'not_found' } });
    expect(await listTasks(f.ctx, { limit: '0' }, f.deps)).toMatchObject({ ok: false, error: { code: 'validation' } });
    await create(f);
    const task = taskSchema.parse(f.state.tasks[0]);
    expect(await getTask(f.ctx, f.publicId('tsk', task.id), f.deps)).toMatchObject({ ok: true });
    task.deletedAt = f.deps.clock.nowIso(); f.state.tasks = [task];
    expect(await getTask(f.ctx, task.ref, f.deps)).toMatchObject({ ok: false, error: { code: 'not_found' } });
    vi.spyOn(f.deps.catalog, 'snapshot').mockRejectedValue(new Error('offline'));
    await expect(create(f)).rejects.toThrow('offline');
  });
});

it.each(['\u0000', '\ud800'])('rejects invalid URL Unicode before any port for both preview and write: %j', async (text) => {
  for (const dryRun of [false, true]) {
    const f = taskCatalogFixture();
    const snapshot = vi.spyOn(f.deps.catalog, 'snapshot');
    const apply = vi.spyOn(f.deps.catalog, 'apply');
    expect(await addTask(f.ctx, { title: 'Invalid URL', externalRefs: [{ source: 'x', id: '1', url: 'https://example.test/' + text }] }, f.deps, { ...writeRequest, dryRun }, serializeTestWrite)).toMatchObject({ ok: false, error: { code: 'validation' } });
    expect(snapshot).not.toHaveBeenCalled();
    expect(apply).not.toHaveBeenCalled();
  }
});

it('returns the imported task when an expired receipt would mask its external ref', async () => {
  const error = appError('conflict', 'Expired', { reason: 'idempotency_receipt_retained' });
  const f = taskCatalogFixture();
  const input = { title: 'External', externalRefs: [{ source: 'todoist', id: '42' }] };
  await create(f, input);
  vi.spyOn(f.deps.catalog, 'replay').mockResolvedValueOnce(err(error));
  const result = await addTask(f.ctx, input, f.deps, { ...writeRequest, idempotencyKey: 'stale' }, serializeTestWrite);
  expect(result).toMatchObject({ ok: true, value: { replayed: false } });
  expect(f.writes).toHaveLength(1);
  vi.spyOn(f.deps.catalog, 'replay').mockResolvedValueOnce(err(error));
  expect(await addTask(f.ctx, { title: 'New', externalRefs: [{ source: 'todoist', id: '43' }] }, f.deps, writeRequest, serializeTestWrite))
    .toEqual({ ok: false, error });
});

it('stores only a receipt for an existing external ref and preserves serializer ownership', async () => {
  const f = taskCatalogFixture();
  const input = { title: 'External', externalRefs: [{ source: 'test', id: 'one' }] };
  await create(f, input);
  const request = { ...writeRequest, idempotencyKey: 'receipt' };
  const record = vi.spyOn(f.deps.catalog, 'recordReceipt').mockResolvedValueOnce(err(appError('conflict', 'Changed', { reason: 'workspace_changed' })));
  const response = { status: 202, headers: { test: 'header' }, body: 'exact bytes' };
  expect(await addTask(f.ctx, input, f.deps, request, () => response)).toEqual({ ok: true, value: { response, replayed: false } });
  expect(record).toHaveBeenCalledTimes(2);
  expect(await addTask(f.ctx, input, f.deps, request, serializeTestWrite)).toEqual({ ok: true, value: { response, replayed: true } });
  expect(await addTask(f.ctx, input, f.deps, { ...request, requestHash: 'different' }, serializeTestWrite)).toMatchObject({ ok: false, error: { code: 'idempotency_key_reused' } });
  expect(f.writes).toHaveLength(1);
  expect(f.state.tasks[0]?.version).toBe(1);
});

it('requires a live workspace actor before external-ref lookup, receipt writes or replay', async () => {
  const f = taskCatalogFixture();
  const input = { title: 'Imported', externalRefs: [{ source: 'import', id: 'existing' }] };
  await create(f, input);
  const actor = f.ctx.identity.actor;
  if (!actor) throw new Error('Missing actor');
  const before = structuredClone({ state: f.state, writes: f.writes });
  const snapshot = vi.spyOn(f.deps.catalog, 'snapshot');
  const replay = vi.spyOn(f.deps.catalog, 'replay');
  const receipt = vi.spyOn(f.deps.catalog, 'recordReceipt');
  for (const invalidActor of [null, { ...actor, disabledAt: f.deps.clock.nowIso() }, { ...actor, tenantId: 'other' }]) {
    const ctx = { ...f.ctx, identity: { ...f.ctx.identity, actor: invalidActor } };
    for (const id of ['existing', 'new']) for (const idempotencyKey of [null, 'receipt']) for (const dryRun of [true, false]) {
      expect(await addTask(ctx, { ...input, externalRefs: [{ source: 'import', id }] }, f.deps, { ...writeRequest, idempotencyKey, dryRun }, serializeTestWrite)).toMatchObject({ ok: false, error: { code: 'forbidden' } });
    }
  }
  expect(snapshot).not.toHaveBeenCalled();
  expect(replay).not.toHaveBeenCalled();
  expect(receipt).not.toHaveBeenCalled();
  expect({ state: f.state, writes: f.writes }).toEqual(before);
});
