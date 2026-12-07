import { expect, it } from 'vitest';
import { encodePublicId } from '@taskoid/domain';
import { taskFixture } from '@taskoid/domain/task-fixture.js';
import { API_ROUTES } from './routes.js';
import { buildOpenApiDocument } from './openapi.js';
import { ifMatchSchema, taskCreateInputSchema, taskIntentInputSchema, taskToWire, taskUpdateInputSchema } from './task.js';

it('no task move input accepts a numeric position or index', () => {
  const id = encodePublicId('tsk', '019b0000-0000-7000-8000-000000000001');
  for (const input of [{ position: 1 }, { position: { before: 1 } }, { position: { after: 2 } }, { position: { index: 1 } }, { index: 1 }, { rank: 'V' }]) expect(taskUpdateInputSchema.safeParse(input).success).toBe(false);
  expect(taskUpdateInputSchema.parse({ position: { before: id } })).toEqual({ position: { before: id } });
  expect(taskUpdateInputSchema.parse({ position: { after: id } })).toEqual({ position: { after: id } });
});
it('PATCH omission never injects create defaults', () => {
  expect(taskUpdateInputSchema.safeParse({}).success).toBe(false);
  expect(taskUpdateInputSchema.parse({ title: 'Trimmed ' })).toEqual({ title: 'Trimmed' });
  expect(taskUpdateInputSchema.parse({ due: null, parentId: null })).toEqual({ due: null, parentId: null });
  expect(taskCreateInputSchema.parse({ title: 'Create' }).parentId).toBeNull();
});
it('only one strong quoted positive version is a conditional token', () => {
  for (const value of ['*', 'W/"1"', '"1", "2"', '1', '"01"', '"0"', '"-1"', '"1.5"', '"9007199254740992"']) expect(ifMatchSchema.safeParse(value).success).toBe(false);
  expect(ifMatchSchema.parse('"12"')).toBe('"12"');
});
it('registry task and comment routes describe If-Match, 412 and no-store ETags without 304', () => {
  const document = buildOpenApiDocument('test');
  for (const [name, route] of Object.entries(API_ROUTES)) {
    if (!route.path.startsWith('/api/v1/tasks') && !route.path.startsWith('/api/v1/comments')) continue;
    const operation = document.paths[route.path.replace(':id', '{id}').replace(':relationId', '{relationId}')]?.[route.method.toLowerCase()];
    expect(operation).toBeDefined();
    expect(operation?.responses).not.toHaveProperty('304');
    expect(operation?.parameters.some((p) => p.name === 'If-None-Match')).toBe(false);
    if (name === 'tasks' || name === 'tasksBulk' || name === 'tasksQuick' || name === 'taskComments' || name === 'taskImportedAuditEvents' || name.startsWith('taskRelation')) {
      expect(operation?.parameters.some((p) => p.name === 'If-Match')).toBe(false);
      expect(operation?.responses['200']?.headers ?? {}).not.toHaveProperty('ETag');
      if (name.startsWith('taskRelation') || name === 'taskComments' || name === 'taskImportedAuditEvents') expect(operation?.responses).not.toHaveProperty('412');
      continue;
    }
    expect(operation?.responses['200']?.headers).toMatchObject({ ETag: { schema: { type: 'string' } }, 'Cache-Control': { schema: { const: 'no-store' } } });
    if (name === 'commentCreate') {
      expect(operation?.parameters.some((p) => p.name === 'If-Match')).toBe(false);
      expect(operation?.responses).not.toHaveProperty('412');
    } else if (name !== 'tasksCreate' && name !== 'taskGet') {
      expect(operation?.parameters).toContainEqual(expect.objectContaining({ name: 'If-Match', in: 'header', required: false }));
      expect(operation?.responses).toHaveProperty('412');
    }
  }
});
it('intents accept cascade and reject unknown writable fields', () => {
  expect(taskIntentInputSchema.parse({ cascade: 'cancel' })).toEqual({ cascade: 'cancel' });
  expect(taskIntentInputSchema.safeParse({ title: 'No' }).success).toBe(false);
});
it('task change responses replayed from before the audit event id existed still parse', () => {
  const task = taskToWire(taskFixture());
  const auditEventId = encodePublicId('aud', '019b0000-0000-7000-8000-000000000009');
  for (const route of [API_ROUTES.taskUpdate, API_ROUTES.taskComplete, API_ROUTES.taskReopen, API_ROUTES.taskCancel, API_ROUTES.taskDelete, API_ROUTES.taskRestore]) {
    expect(route.contract.output.safeParse({ task }).success).toBe(true);
    expect(route.contract.output.parse({ task, auditEventId })).toMatchObject({ auditEventId });
  }
});
