import { describe, expect, it } from 'vitest';

import { taskFixture } from '@taskoid/domain/task-fixture.js';
import { decodePublicId, type Task } from '@taskoid/domain';

import { taskIdInputSchema, taskToWire, taskWireSchema } from './task.js';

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
