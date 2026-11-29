import { describe, expect, it, vi } from 'vitest';
import type { Workspace } from '@taskoid/domain';
import { taskCatalogFixture } from '../testing/task-catalog.js';
import { serializeTestWrite, writeRequest } from '../testing/write.js';
import { writeLabel } from './labels.js';
import { writeProject } from './projects.js';
import { writeSection } from './sections.js';
import { quickAddTask } from './quick-add.js';
import { addTask, listTasks } from './tasks.js';

const workspace: Workspace = { id: '019b0000-0000-7000-8000-0000000000ff', tenantId: 'tenant', slug: 'tenant', name: 'Tenant', timezone: 'Europe/Warsaw', weekStart: 1, locale: 'pl', createdAt: '2026-01-01T00:00:00.000Z' };
const REFERENCE = '2026-11-29T18:30:00+01:00';
const setup = async () => {
  const f = taskCatalogFixture();
  await writeProject(f.ctx, 'create', null, { key: 'KMP', name: 'Kamper' }, f.deps, writeRequest, serializeTestWrite);
  const kamper = f.state.projects.find((p) => p.key === 'KMP');
  await writeSection(f.ctx, 'create', null, { name: 'Części', projectId: f.publicId('prj', kamper?.id) }, f.deps, writeRequest, serializeTestWrite);
  await writeLabel(f.ctx, 'create', null, { name: 'Pilne', color: 'red' }, f.deps, writeRequest, serializeTestWrite);
  const deps = { ...f.deps, workspaces: { find: async () => workspace } };
  const quick = (input: Record<string, unknown>, request = writeRequest) => quickAddTask(f.ctx, { referenceInstant: REFERENCE, ...input }, deps, request, serializeTestWrite);
  return { f, deps, quick, kamper };
};

describe('quick add use-case', () => {
  it('previews US-025 without writing: due tomorrow 10:00 Europe/Warsaw, project Kamper, p2', async () => {
    const { f, quick, kamper } = await setup();
    const apply = vi.spyOn(f.deps.catalog, 'apply');
    const result = await quick({ text: 'Kupić uszczelkę jutro o 10 #Kamper p2' });
    expect(result).toMatchObject({ ok: true, value: { preview: { mode: 'preview', preview: {
      task: { title: 'Kupić uszczelkę', projectId: f.publicId('prj', kamper?.id), priority: 2, due: { kind: 'instant', at: '2026-11-30T09:00:00.000Z', tz: 'Europe/Warsaw' } },
      blockers: [], metadata: { originalText: 'Kupić uszczelkę jutro o 10 #Kamper p2', locale: 'pl', timezone: 'Europe/Warsaw', referenceInstant: '2026-11-29T17:30:00.000Z', parserVersion: '1' },
    } } } });
    expect(apply).not.toHaveBeenCalled();
  });
  it('creates the task with resolved names and stores the parse metadata on the task row', async () => {
    const { f, quick, kamper } = await setup();
    const result = await quick({ text: 'Kupić uszczelkę jutro o 10 #kamper /czesci @pilne p2 na 30 min', mode: 'create' });
    expect(result).toMatchObject({ ok: true, value: { replayed: false } });
    expect(f.state.tasks[0]).toMatchObject({ title: 'Kupić uszczelkę', projectId: kamper?.id, priority: 2, durationMinutes: 30, labelIds: [f.state.labels[0]?.id], sectionId: f.state.sections[0]?.id });
    const row = f.writes.at(-1)?.rows[0];
    expect(row?.kind === 'task' ? row.quickAdd : null).toMatchObject({ originalText: 'Kupić uszczelkę jutro o 10 #kamper /czesci @pilne p2 na 30 min', parserVersion: '1', locale: 'pl', timezone: 'Europe/Warsaw' });
  });
  it('defaults the zone and locale to the workspace and honours request overrides', async () => {
    const { quick } = await setup();
    const result = await quick({ text: 'Call mom tomorrow at 9am', timezone: 'America/New_York', locale: 'en' });
    expect(result).toMatchObject({ ok: true, value: { preview: { preview: { task: { due: { kind: 'instant', at: '2026-11-30T14:00:00.000Z', tz: 'America/New_York' } }, metadata: { locale: 'en' } } } } });
  });
  it('refuses to create with unknown names and never creates them', async () => {
    const { f, quick } = await setup();
    const result = await quick({ text: 'Zadanie #Garaż @nowa', mode: 'create' });
    expect(result).toMatchObject({ ok: false, error: { code: 'validation', details: { reason: 'quick_add_unresolved', blockers: [{ code: 'unknown_name', text: '#Garaż' }, { code: 'unknown_name', text: '@nowa' }] } } });
    expect(f.state.tasks).toEqual([]);
    expect(f.state.projects.some((p) => p.name === 'Garaż')).toBe(false);
  });
  it('creates a recurrence only as an explicitly confirmed one-off', async () => {
    const { f, quick } = await setup();
    expect(await quick({ text: 'Joga w każdy poniedziałek', mode: 'create' })).toMatchObject({ ok: false, error: { details: { blockers: [{ code: 'recurrence_recognized' }] } } });
    expect(await quick({ text: 'Spotkanie co drugi czwartek miesiąca', mode: 'create' })).toMatchObject({ ok: false, error: { details: { blockers: [{ code: 'recurrence_not_recognized' }] } } });
    expect(await quick({ text: 'Joga w każdy poniedziałek', mode: 'create', acceptOneOff: true })).toMatchObject({ ok: true });
    expect(f.state.tasks[0]).toMatchObject({ title: 'Joga', due: { kind: 'date', date: '2026-11-30' } });
    expect(await quick({ text: 'Spotkanie co drugi czwartek miesiąca', mode: 'create', acceptOneOff: true })).toMatchObject({ ok: true });
    expect(f.state.tasks[1]).toMatchObject({ title: 'Spotkanie co drugi czwartek miesiąca', due: null });
  });
  it('honours dryRun on create and replays an idempotent create before re-resolving names', async () => {
    const { f, quick } = await setup();
    const dry = await quick({ text: 'Podgląd #Kamper', mode: 'create' }, { ...writeRequest, dryRun: true });
    expect(dry).toMatchObject({ ok: true, value: { dryRun: true, result: { mode: 'create', task: { title: 'Podgląd' }, preview: { task: { title: 'Podgląd' } } } } });
    expect(f.state.tasks).toEqual([]);
    const keyed = { ...writeRequest, idempotencyKey: 'quick-1' };
    expect(await quick({ text: 'Raz #Kamper', mode: 'create' }, keyed)).toMatchObject({ ok: true, value: { replayed: false } });
    expect(await quick({ text: 'Raz #Kamper', mode: 'create' }, keyed)).toMatchObject({ ok: true, value: { replayed: true } });
    expect(f.state.tasks).toHaveLength(1);
  });
  it('previews a date that would leave year 9999 as a warning instead of failing', async () => {
    const { quick } = await setup();
    for (const [text, timezone] of [['Call today 23:30', 'America/Los_Angeles'], ['Call every day at 5am', 'UTC']] as const) {
      expect(await quick({ text, timezone, locale: 'en', referenceInstant: '9999-12-31T12:00:00Z' })).toMatchObject({ ok: true, value: { preview: { preview: { task: { due: null }, warnings: [{ code: 'date_not_recognized' }] } } } });
    }
  });
  it('refuses to replay a create whose project the principal can no longer reach', async () => {
    const { f, deps, kamper } = await setup();
    const keyed = { ...writeRequest, idempotencyKey: 'quick-scope' };
    const body = { text: 'Raz #Kamper', mode: 'create', referenceInstant: REFERENCE };
    expect(await quickAddTask(f.ctx, body, deps, keyed, serializeTestWrite)).toMatchObject({ ok: true, value: { replayed: false } });
    const narrowed = (projectIds: string[]) => ({ ...f.ctx, identity: { ...f.ctx.identity, projectAccess: { mode: 'listed' as const, projectIds } } });
    expect(await quickAddTask(narrowed([]), body, deps, keyed, serializeTestWrite)).toMatchObject({ ok: false, error: { code: 'forbidden' } });
    expect(await quickAddTask(narrowed([kamper?.id ?? '']), body, deps, keyed, serializeTestWrite)).toMatchObject({ ok: true, value: { replayed: true } });
    expect(f.state.tasks).toHaveLength(1);
  });
  it('refuses a replay that addTask finds after a receipt lands between the two lookups', async () => {
    const { f, deps } = await setup();
    await writeProject(f.ctx, 'create', null, { key: 'GRZ', name: 'Garaż' }, f.deps, writeRequest, serializeTestWrite);
    const garage = f.state.projects.find((p) => p.key === 'GRZ');
    const keyed = { ...writeRequest, idempotencyKey: 'quick-race' };
    expect(await quickAddTask(f.ctx, { text: 'Raz #Kamper', mode: 'create', referenceInstant: REFERENCE }, deps, keyed, serializeTestWrite)).toMatchObject({ ok: true, value: { replayed: false } });
    const narrowed = { ...f.ctx, identity: { ...f.ctx.identity, projectAccess: { mode: 'listed' as const, projectIds: [garage?.id ?? ''] } } };
    const replay = vi.spyOn(f.deps.catalog, 'replay').mockResolvedValueOnce({ ok: true, value: null });
    expect(await quickAddTask(narrowed, { text: 'Raz #Garaż', mode: 'create', referenceInstant: REFERENCE }, deps, keyed, serializeTestWrite)).toMatchObject({ ok: false, error: { code: 'forbidden' } });
    expect(replay).toHaveBeenCalledTimes(2);
    expect(f.state.tasks).toHaveLength(1);
  });
  it('requires the tasks:create token scope in both modes and on POST /tasks', async () => {
    const { f, deps } = await setup();
    const reader = { ...f.ctx, identity: { ...f.ctx.identity, scopes: ['tasks:read'] } };
    for (const mode of ['preview', 'create']) {
      expect(await quickAddTask(reader, { text: 'Zadanie jutro', mode, referenceInstant: REFERENCE }, deps, writeRequest, serializeTestWrite)).toMatchObject({ ok: false, error: { code: 'forbidden' } });
    }
    expect(await addTask(reader, { title: 'Zadanie' }, deps, writeRequest, serializeTestWrite)).toMatchObject({ ok: false, error: { code: 'forbidden' } });
    expect(f.state.tasks).toEqual([]);
    const creator = { ...f.ctx, identity: { ...f.ctx.identity, scopes: ['tasks:create'] } };
    expect(await quickAddTask(creator, { text: 'Zadanie', mode: 'create', referenceInstant: REFERENCE }, deps, writeRequest, serializeTestWrite)).toMatchObject({ ok: true });
  });
  it('hides projects outside the token project allowlist as unknown names', async () => {
    const { f, deps, kamper } = await setup();
    await writeProject(f.ctx, 'create', null, { key: 'GRZ', name: 'Garaż' }, f.deps, writeRequest, serializeTestWrite);
    const inbox = f.state.projects.find((p) => p.isInbox);
    const listed = (projectIds: string[]) => ({ ...f.ctx, identity: { ...f.ctx.identity, projectAccess: { mode: 'listed' as const, projectIds } } });
    const run = (projectIds: string[], text: string, mode = 'preview') => quickAddTask(listed(projectIds), { text, mode, referenceInstant: REFERENCE }, deps, writeRequest, serializeTestWrite);
    expect(await run([kamper?.id ?? ''], 'Zadanie #Garaż /Części')).toMatchObject({ ok: true, value: { preview: { preview: { task: { projectId: null },
      blockers: [{ code: 'unknown_name', text: '#Garaż' }], resolutions: [{ kind: 'project', status: 'unknown', candidates: [] }, { kind: 'section', status: 'pending' }] } } } });
    expect(await run([kamper?.id ?? ''], 'Zadanie', 'create')).toMatchObject({ ok: false, error: { details: { blockers: [{ code: 'project_required' }] } } });
    expect(await run([kamper?.id ?? ''], 'Zadanie #Garaż', 'create')).toMatchObject({ ok: false, error: { details: { reason: 'quick_add_unresolved' } } });
    expect(await run([kamper?.id ?? ''], 'Zadanie #Kamper /Części', 'create')).toMatchObject({ ok: true });
    expect(await run([inbox?.id ?? ''], 'Zadanie', 'create')).toMatchObject({ ok: true });
    expect(f.state.tasks.map((task) => task.projectId)).toEqual([kamper?.id, inbox?.id]);
  });
  it('lands a text without #project in the default project and section, and a typed #project wins over them', async () => {
    const { f, quick, kamper } = await setup();
    const projectId = f.publicId('prj', kamper?.id);
    const sectionId = f.publicId('sec', f.state.sections[0]?.id);
    expect(await quick({ text: 'Olej jutro', projectId, sectionId })).toMatchObject({ ok: true, value: { preview: { preview: { task: { projectId, sectionId }, blockers: [] } } } });
    expect(await quick({ text: 'Olej', projectId, sectionId, mode: 'create' })).toMatchObject({ ok: true });
    expect(f.state.tasks[0]).toMatchObject({ projectId: kamper?.id, sectionId: f.state.sections[0]?.id });
    const inbox = f.state.projects.find((p) => p.isInbox);
    expect(await quick({ text: 'Olej #Inbox', projectId, sectionId })).toMatchObject({ ok: true, value: { preview: { preview: { task: { projectId: f.publicId('prj', inbox?.id), sectionId: null } } } } });
    expect(await quick({ text: 'Olej', sectionId })).toMatchObject({ ok: false, error: { code: 'not_found' } });
    expect(await quick({ text: 'Olej', projectId: f.publicId('prj', '019b0000-0000-7000-8000-00000000abcd') })).toMatchObject({ ok: false, error: { code: 'not_found' } });
    expect(await quick({ text: 'Olej', mode: 'create', epicId: f.publicId('epc', '019b0000-0000-7000-8000-00000000abcd') })).toMatchObject({ ok: false });
    expect(f.state.tasks).toHaveLength(1);
  });
  it('reports a title over the task limit as a blocker instead of a bare validation error', async () => {
    const { f, quick } = await setup();
    const text = `${'x'.repeat(501)} jutro`;
    expect(await quick({ text })).toMatchObject({ ok: true, value: { preview: { preview: { blockers: [{ code: 'title_too_long' }] } } } });
    expect(await quick({ text, mode: 'create' })).toMatchObject({ ok: false, error: { code: 'validation', details: { reason: 'quick_add_unresolved', blockers: [{ code: 'title_too_long' }] } } });
    expect(f.state.tasks).toEqual([]);
  });
  it('rejects invalid input and unauthorized principals before reading anything', async () => {
    const { f, deps, quick } = await setup();
    expect(await quick({ text: '   ' })).toMatchObject({ ok: false, error: { code: 'validation' } });
    expect(await quick({ text: 'x', extra: true })).toMatchObject({ ok: false, error: { code: 'validation', details: { unknownFields: ['extra'] } } });
    const find = vi.spyOn(deps.workspaces, 'find');
    expect(await quickAddTask({ ...f.ctx, identity: { ...f.ctx.identity, actor: null } }, { text: 'x' }, deps, writeRequest, serializeTestWrite)).toMatchObject({ ok: false, error: { code: 'forbidden' } });
    expect(await quickAddTask({ ...f.ctx, identity: { ...f.ctx.identity, staffRole: null, memberId: null } }, { text: 'x' }, deps, writeRequest, serializeTestWrite)).toMatchObject({ ok: false });
    expect(find).not.toHaveBeenCalled();
  });
});

describe('task list day filters for Inbox, Today and Upcoming', () => {
  it('filters by due and deadline local days, presence of due and open categories', async () => {
    const { f, deps, quick } = await setup();
    for (const text of ['Telefon dziś', 'Mail jutro o 23:30', 'Termin {jutro}', 'Bez daty', 'Zaległe 2026-11-20']) expect(await quick({ text, mode: 'create' })).toMatchObject({ ok: true });
    const titles = async (query: Record<string, string>) => {
      const result = await listTasks(f.ctx, query, deps);
      return result.ok ? result.value.items.map((task) => task.title) : result.error.code;
    };
    expect(await titles({ dueFrom: '2026-11-29', dueTo: '2026-11-29' })).toEqual(['Telefon']);
    expect(await titles({ dueFrom: '2026-11-30', dueTo: '2026-12-06' })).toEqual(['Mail']);
    expect(await titles({ dueTo: '2026-11-28', open: 'true' })).toEqual(['Zaległe']);
    expect(await titles({ deadlineFrom: '2026-11-30', deadlineTo: '2026-11-30', hasDue: 'false' })).toEqual(['Termin']);
    expect(await titles({ hasDue: 'false' })).toEqual(['Termin', 'Bez daty']);
    expect(await titles({ open: 'false' })).toEqual([]);
    f.state.tasks = f.state.tasks.map((task) => task.title === 'Bez daty' ? { ...task, statusCategory: 'completed' } : task);
    expect(await titles({ open: 'false' })).toEqual(['Bez daty']);
    expect(await titles({ hasDue: 'false', open: 'true' })).toEqual(['Termin']);
    expect(await titles({ dueFrom: '0000-01-01' })).toBe('validation');
    expect(await titles({ dueFrom: 'yesterday' })).toBe('validation');
  });
});
