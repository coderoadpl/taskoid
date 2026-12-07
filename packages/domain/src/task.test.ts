import { describe, expect, it } from 'vitest';
import { taskFixture } from './task-fixture.js';
import { newTaskSchema, taskSchema } from './task.js';

describe('task estimate bounds', () => {
  it.each([-1, 1_000_001, NaN, Infinity, -Infinity])('rejects %s on input and stored tasks', (estimate) => {
    expect(newTaskSchema.safeParse({ title: 'Task', estimate }).success).toBe(false);
    expect(taskSchema.safeParse({ ...taskFixture(), estimate }).success).toBe(false);
  });

  it.each([0, 1_000_000, null])('preserves %s on input and stored tasks', (estimate) => {
    expect(newTaskSchema.parse({ title: 'Task', estimate }).estimate).toBe(estimate);
    expect(taskSchema.parse({ ...taskFixture(), estimate }).estimate).toBe(estimate);
  });

  it('defaults an omitted estimate to null', () => {
    expect(newTaskSchema.parse({ title: 'Task' }).estimate).toBeNull();
  });
});
