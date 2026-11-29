import { z } from 'zod';
import { appError, validation } from './errors.js';
import { err, ok } from './result.js';
import { statusCategorySchema } from './status.js';
import { isTerminalCategory } from './task-transition.js';

export const storedRelationKindSchema = z.enum(['blocks', 'relates_to', 'duplicate_of']);
export const relationKindSchema = z.enum(['blocks', 'blocked_by', 'relates_to', 'duplicate_of']);
export const taskRelationSchema = z.object({
  id: z.uuid(), workspaceId: z.uuid(), kind: storedRelationKindSchema,
  fromTaskId: z.uuid(), toTaskId: z.uuid(), createdByActorId: z.uuid(), createdAt: z.iso.datetime(),
});
export type TaskRelation = z.infer<typeof taskRelationSchema>;
export const relationTaskSchema = z.object({ id: z.uuid(), projectId: z.uuid(), ref: z.string(), title: z.string(), statusCategory: statusCategorySchema });
export type RelationTask = z.infer<typeof relationTaskSchema>;
type Edge = Pick<TaskRelation, 'kind' | 'fromTaskId' | 'toTaskId'>;

export const normalizeTaskRelation = (kind: z.infer<typeof relationKindSchema>, fromTaskId: string, toTaskId: string) => {
  if (fromTaskId === toTaskId) return err(validation('A task cannot be related to itself'));
  const reverse = kind === 'blocked_by' || (kind === 'relates_to' && fromTaskId > toTaskId);
  return ok({ kind: kind === 'blocked_by' ? 'blocks' : kind, fromTaskId: reverse ? toTaskId : fromTaskId, toTaskId: reverse ? fromTaskId : toTaskId });
};

export const sameTaskRelation = (a: Edge, b: Edge) => a.kind === b.kind && a.fromTaskId === b.fromTaskId && a.toTaskId === b.toTaskId;

export const validateRelationGraph = (edge: Edge, edges: readonly Edge[]) => {
  if (edge.kind !== 'blocks') return ok(true);
  const targets = new Map<string, string[]>();
  for (const link of edges) {
    if (link.kind !== 'blocks') continue;
    const siblings = targets.get(link.fromTaskId) ?? [];
    siblings.push(link.toTaskId);
    targets.set(link.fromTaskId, siblings);
  }
  const pending = [edge.toTaskId];
  const seen = new Set<string>();
  while (pending.length > 0) {
    const id = pending.pop();
    if (id === undefined || seen.has(id)) continue;
    if (id === edge.fromTaskId) return err(appError('conflict', 'The blockers would form a cycle', { reason: 'relation_cycle' }));
    seen.add(id);
    for (const target of targets.get(id) ?? []) pending.push(target);
  }
  return ok(true);
};

export const isOpenBlocker = (relation: { kind: z.infer<typeof relationKindSchema>; task: Pick<RelationTask, 'statusCategory'> }) =>
  relation.kind === 'blocked_by' && !isTerminalCategory(relation.task.statusCategory);
