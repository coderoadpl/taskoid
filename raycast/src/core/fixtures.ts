import { taskWireSchema, toProblem } from '@taskoid/contract';
import { encodePublicId, err, validation, type PublicIdPrefix } from '@taskoid/domain';

export const STAMP = '2026-12-10T12:00:00.000Z';
const publicId = (prefix: PublicIdPrefix) => {
  const id = encodePublicId(prefix, '00000000-0000-4000-8000-000000000001');
  if (id === null) throw new Error('Invalid fixture ID');
  return id;
};

export const TASK_ID = publicId('tsk');
export const PROJECT_ID = publicId('prj');
export const EPIC_ID = publicId('epc');

export const clientFailure = (message: string) => err({
  ...toProblem(validation(message), { instance: '/api/v1', requestId: 'raycast-test' }), message,
});

export const wireTask = (id = TASK_ID) => taskWireSchema.parse({
  id, workspaceId: publicId('wsp'), projectId: PROJECT_ID, statusId: publicId('sts'),
  sectionId: null, labelIds: [], assigneeActorId: null,
  title: 'Replace gasket', ref: 'INB-1', statusCategory: 'unstarted', priority: 2, rank: 'a1',
  createdBy: 'owner', createdByActorId: publicId('act'), updatedByActorId: publicId('act'),
  createdAt: STAMP, updatedAt: STAMP, completedAt: null, cancelledAt: null, tenantId: 'owner', version: 1,
});
