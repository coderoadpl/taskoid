import { z } from 'zod';
import Ajv2020 from 'ajv/dist/2020.js';
import addFormats from 'ajv-formats';
import published from '../openapi.json' with { type: 'json' };
import { buildOpenApiDocument } from './openapi.js';
import { describe, expect, it } from 'vitest';

import { taskFixture } from '@taskoid/domain/task-fixture.js';
import { decodePublicId, type Task } from '@taskoid/domain';

import { taskCreateInputSchema, taskListItem, taskListItemSchema, taskIdInputSchema, taskToWire, taskUpdateInputSchema, taskWireSchema } from './task.js';

const task: Task = taskFixture({
  id: '018f1234-5678-7000-8000-000000000001', tenantId: 't1', title: 'Task',
  createdBy: 'u1', createdAt: '2026-07-03T00:00:00.000Z',
});

describe('task public wire identifiers', () => {
  it('converts storage UUIDs to tsk ids without mutating the stored aggregate', () => {
    const wire = taskToWire(task);
    expect(wire.id).toBe('tsk_01hw938nkre008000000000001');
    expect(taskWireSchema.parse(wire)).toEqual(wire);
    expect(taskIdInputSchema.parse(wire.id)).toBe(task.id);
    expect(decodePublicId('tsk', wire.id)).toBe(task.id);
    expect(task.id).toBe('018f1234-5678-7000-8000-000000000001');
  });

  it.each([
    task.id, 'wsp_01hw938nkre008000000000001', 'tsk_01HW938NKRE008000000000001',
    'tsk_01hw938nkre00800000000000i', 'tsk_01hw938nkre00800000000000',
  ])('rejects non-public task id %s at both wire boundaries', (id) => {
    expect(taskWireSchema.safeParse({ ...task, id }).success).toBe(false);
    expect(taskIdInputSchema.safeParse(id).success).toBe(false);
  });
});

describe('task estimate bounds on the wire', () => {
  it.each([-1, 1_000_001, NaN, Infinity, -Infinity])('rejects %s on create, update and response', (estimate) => {
    expect(taskCreateInputSchema.safeParse({ title: 'Task', estimate }).success).toBe(false);
    expect(taskUpdateInputSchema.safeParse({ estimate }).success).toBe(false);
    expect(taskWireSchema.safeParse({ ...taskToWire(task), estimate }).success).toBe(false);
  });

  it.each([0, 1_000_000, null])('preserves %s on create, update and response', (estimate) => {
    expect(taskCreateInputSchema.parse({ title: 'Task', estimate }).estimate).toBe(estimate);
    expect(taskUpdateInputSchema.parse({ estimate }).estimate).toBe(estimate);
    expect(taskWireSchema.parse({ ...taskToWire(task), estimate }).estimate).toBe(estimate);
  });

  it('distinguishes an omitted estimate on update from a request to clear it', () => {
    expect(taskCreateInputSchema.parse({ title: 'Task' }).estimate).toBeNull();
    expect(taskUpdateInputSchema.parse({ title: 'Task' })).not.toHaveProperty('estimate');
  });
});

const frozenV1Task = z.object({ id: z.string().regex(/^tsk_[0-7][0-9abcdefghjkmnpqrstvwxyz]{25}$/), tenantId: z.string(), title: z.string().min(1).max(500), createdBy: z.string(), createdAt: z.string().datetime() });
it('preserves the frozen v1 task fields beside actor and workspace identifiers', () => {
  expect(frozenV1Task.parse(taskToWire(task))).toMatchObject({ tenantId: 't1', createdBy: 'u1' });
});
it.each(['due', 'deadline', 'start', 'externalRefs'])('rejects new nested %s input fields but tolerates them in detail and list responses', (field) => {
  const value = field === 'externalRefs' ? [{ source: 'import', id: 'one', future: true }] : { kind: 'date', date: '2026-03-29', future: true };
  expect(taskCreateInputSchema.safeParse({ title: 'Task', [field]: value }).success).toBe(false);
  for (const parser of [taskWireSchema, taskListItemSchema]) {
    const result = parser.parse({ ...taskToWire(task), [field]: value });
    expect(JSON.stringify(result)).not.toContain('future');
  }
});
it.each(['\u0000', '\ud800'])('rejects PostgreSQL-incompatible URL text %j', (text) => {
  expect(taskCreateInputSchema.safeParse({ title: 'Task', externalRefs: [{ source: 'import', id: 'one', url: 'https://example.test/' + text }] }).success).toBe(false);
});
it('counts blockedReason by Unicode code point', () => {
  expect(taskCreateInputSchema.safeParse({ title: 'Task', blockedReason: '😀'.repeat(280) }).success).toBe(true);
  expect(taskCreateInputSchema.safeParse({ title: 'Task', blockedReason: '😀'.repeat(281) }).success).toBe(false);
});

it.each(['x'.repeat(500), '😀'.repeat(250), '😀'.repeat(249) + 'ab'])('keeps accepted title boundaries readable by the frozen v1 SDK: %#', (title) => {
  const input = taskCreateInputSchema.parse({ title: '  ' + title + '  ' });
  const value = taskFixture({ ...task, title: input.title });
  expect(frozenV1Task.parse(taskToWire(value)).title).toBe(title);
  expect(z.array(frozenV1Task).parse([taskListItem(value)])[0]?.title).toBe(title);
});
it.each(['😀'.repeat(251), '😀'.repeat(250) + 'a', 'x'.repeat(501)])('rejects titles exceeding the frozen v1 UTF-16 bound: %#', (title) => {
  expect(taskCreateInputSchema.safeParse({ title }).success).toBe(false);
});

it('reads saved create responses without parentId as root tasks', () => {
  const { parentId, ...legacy } = taskToWire(task);
  expect(parentId).toBeNull();
  const bytes = JSON.stringify(legacy);
  expect(taskWireSchema.parse(JSON.parse(bytes)).parentId).toBeNull();
  expect(JSON.stringify(legacy)).toBe(bytes);
});
it('rejects parent identifiers whose decoded UUID variant is invalid', () => {
  expect(taskCreateInputSchema.safeParse({ title: 'Child', parentId: 'tsk_00000000000000000000000001' }).success).toBe(false);
});

it.each(['generated', 'published'] as const)('%s OpenAPI accepts saved create bytes without parentId and validates supplied parents', (source) => {
  const document = source === 'published' ? published : buildOpenApiDocument('test');
  const validator = new Ajv2020({ strict: true });
  addFormats(validator);
  validator.addKeyword('components');
  const validate = validator.compile({ $ref: '#/components/schemas/tasksCreateResponse', components: document.components });
  const { parentId, ...legacy } = taskToWire(task);
  expect(parentId).toBeNull();
  const bytes = JSON.stringify({ ok: true, data: { task: legacy } });
  const response: unknown = JSON.parse(bytes);
  expect(validate(response), JSON.stringify(validate.errors)).toBe(true);
  expect(JSON.stringify(response)).toBe(bytes);
  for (const parentId of [null, legacy.id]) expect(validate({ ok: true, data: { task: { ...legacy, parentId } } })).toBe(true);
  for (const parentId of [1, 'invalid', 'prj_' + legacy.id.slice(4)]) expect(validate({ ok: true, data: { task: { ...legacy, parentId } } })).toBe(false);
});

it('reads saved responses from before epics without epicId as unlinked tasks', () => {
  const { epicId, ...legacy } = taskToWire(task);
  expect(epicId).toBeNull();
  expect(taskWireSchema.parse(JSON.parse(JSON.stringify(legacy))).epicId).toBeNull();
  expect(taskListItemSchema.parse(JSON.parse(JSON.stringify(legacy))).epicId).toBeNull();
});
it.each(['generated', 'published'] as const)('%s OpenAPI accepts saved create bytes without epicId and validates supplied epics', (source) => {
  const document = source === 'published' ? published : buildOpenApiDocument('test');
  const validator = new Ajv2020({ strict: true });
  addFormats(validator);
  validator.addKeyword('components');
  const validate = validator.compile({ $ref: '#/components/schemas/tasksCreateResponse', components: document.components });
  const { epicId, ...legacy } = taskToWire(task);
  expect(epicId).toBeNull();
  expect(validate({ ok: true, data: { task: legacy } }), JSON.stringify(validate.errors)).toBe(true);
  for (const epicId of [null, 'epc_01hw938nkre008000000000001']) expect(validate({ ok: true, data: { task: { ...legacy, epicId } } })).toBe(true);
  for (const epicId of [1, 'invalid', legacy.id]) expect(validate({ ok: true, data: { task: { ...legacy, epicId } } })).toBe(false);
});
