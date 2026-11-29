import { z } from 'zod';
import { decodePublicId, encodePublicId, relationKindSchema, relationTaskSchema, taskRelationSchema, type RelationTask, type TaskRelation } from '@taskoid/domain';
import { actorIdSchema } from './epic-id.js';
import { taskIdSchema } from './task.js';
import { dryRunSchema } from './write.js';

export const taskRelationIdSchema = z.string().regex(/^rel_[0-7][0-9abcdefghjkmnpqrstvwxyz]{25}$/);
export const taskRelationCreateInputSchema = z.strictObject({ kind: relationKindSchema, taskId: taskIdSchema });
export type TaskRelationCreateInput = z.infer<typeof taskRelationCreateInputSchema>;
export const taskRelationWireSchema = taskRelationSchema.extend({
  id: taskRelationIdSchema, workspaceId: z.string().regex(/^wsp_[0-7][0-9abcdefghjkmnpqrstvwxyz]{25}$/),
  fromTaskId: taskIdSchema, toTaskId: taskIdSchema, createdByActorId: actorIdSchema,
});
export const taskRelationToWire = (edge: TaskRelation) => taskRelationWireSchema.parse({ ...edge,
  id: encodePublicId('rel', edge.id), workspaceId: encodePublicId('wsp', edge.workspaceId),
  fromTaskId: encodePublicId('tsk', edge.fromTaskId), toTaskId: encodePublicId('tsk', edge.toTaskId),
  createdByActorId: encodePublicId('act', edge.createdByActorId),
});
export const taskRelationFromWire = (input: unknown) => {
  const edge = taskRelationWireSchema.safeParse(input);
  if (!edge.success) return null;
  const parsed = taskRelationSchema.safeParse({ ...edge.data,
    id: decodePublicId('rel', edge.data.id), workspaceId: decodePublicId('wsp', edge.data.workspaceId),
    fromTaskId: decodePublicId('tsk', edge.data.fromTaskId), toTaskId: decodePublicId('tsk', edge.data.toTaskId),
    createdByActorId: decodePublicId('act', edge.data.createdByActorId),
  });
  return parsed.success ? parsed.data : null;
};

const relationViewSchema = z.object({
  id: taskRelationIdSchema, kind: relationKindSchema, direction: z.enum(['incoming', 'outgoing', 'symmetric']),
  task: relationTaskSchema.omit({ projectId: true }).extend({ id: taskIdSchema }),
});
export const taskRelationView = (taskId: string, edge: TaskRelation, other: RelationTask) => {
  const outgoing = edge.fromTaskId === taskId;
  return relationViewSchema.parse({ id: encodePublicId('rel', edge.id), kind: edge.kind === 'blocks' && !outgoing ? 'blocked_by' : edge.kind,
    direction: edge.kind === 'relates_to' ? 'symmetric' : outgoing ? 'outgoing' : 'incoming',
    task: { ...other, id: encodePublicId('tsk', other.id) },
  });
};
export const taskRelationsOutputSchema = z.object({ relations: z.array(relationViewSchema) });
export const taskRelationWriteResultSchema = z.object({ relation: taskRelationWireSchema });
export const taskRelationWriteOutputSchema = z.union([taskRelationWriteResultSchema, dryRunSchema(taskRelationWriteResultSchema)]);
export type TaskRelationWriteResult = z.infer<typeof taskRelationWriteResultSchema>;
