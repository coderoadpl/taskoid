import { encodePublicId, type Task } from '@taskoid/domain';
import type { PlannedWrite, WriteRequest } from '../write.js';

export const writeRequest: WriteRequest = {
  actorUserId: 'u1', principal: 'user:u1', sessionId: 'session-1', source: 'api', host: null,
  requestId: 'request-1', requestHash: 'hash-1', idempotencyKey: null, dryRun: false,
};
export const serializeTestWrite = (data: unknown) => ({ status: 200, headers: {}, body: JSON.stringify({ ok: true, data }) });
export const taskWrite = (task: Pick<Task, 'id' | 'tenantId' | 'title' | 'createdBy' | 'createdAt'>): PlannedWrite<typeof task> => ({
  tenantId: task.tenantId, result: task, rows: [task],
  audit: [{ id: task.id, entityType: 'task', entityId: encodePublicId('tsk', task.id) ?? '', action: 'task.create', changes: [{ field: 'title', before: null, after: task.title }] }],
  request: writeRequest, response: { status: 200, headers: {}, body: '{}' },
});
