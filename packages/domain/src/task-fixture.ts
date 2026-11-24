import { taskSchema, type Task } from './task.js';

export const taskFixture = (patch: Partial<Task> = {}): Task => taskSchema.parse({
  id: '018f1234-5678-7000-8000-000000000001', tenantId: 't1', title: 'Task',
  workspaceId: '018f1234-5678-7000-8000-000000000002', projectId: '018f1234-5678-7000-8000-000000000003',
  statusId: '018f1234-5678-7000-8000-000000000004', ref: 'INB-1', statusCategory: 'unstarted', rank: 'V0V',
  createdBy: 'u1', createdByActorId: '018f1234-5678-7000-8000-000000000005', updatedByActorId: '018f1234-5678-7000-8000-000000000005',
  createdAt: '2026-07-03T00:00:00.000Z', updatedAt: '2026-07-03T00:00:00.000Z', deletedAt: null, completedAt: null, cancelledAt: null, version: 1,
  ...patch,
});
