import {
  err,
  newTaskSchema,
  ok,
  validation,
  type AppError,
  type NewTask,
  type Page,
  type PageRequest,
  type Result,
  type Task,
} from '@taskoid/domain';

import { taskToWire } from '@taskoid/contract';
import { executePlan, type ChangeSet, type WriteRequest, type StoredResponse } from '../write.js';

import { authorizeTenant } from '../authorize.js';
import type { Ctx } from '../context.js';
import type { Clock, IdGenerator, TaskRepository } from '../ports.js';

export interface TaskDeps {
  tasks: TaskRepository;
  ids: IdGenerator;
  clock: Clock;
}

export const listTasks = async (
  ctx: Ctx,
  page: PageRequest,
  deps: TaskDeps,
): Promise<Result<Page<Task>, AppError>> => {
  const scope = authorizeTenant(ctx, 'task:read');
  if (!scope.ok) return scope;
  return ok(await deps.tasks.listPageByTenant(scope.value, page));
};

export const planTask = (
  ctx: Ctx,
  input: NewTask,
  reads: { id: string; auditId: string; at: string },
): Result<ChangeSet<Task>, AppError> => {
  const scope = authorizeTenant(ctx, 'task:write');
  if (!scope.ok) return scope;
  const parsed = newTaskSchema.safeParse(input);
  if (!parsed.success) return err(validation('Invalid task', parsed.error.flatten()));
  const task: Task = {
    id: reads.id, tenantId: scope.value, title: parsed.data.title,
    createdBy: ctx.identity.userId, createdAt: reads.at,
  };
  return ok({ tenantId: scope.value, result: task, rows: [task], audit: [{
    id: reads.auditId, entityType: 'task', entityId: taskToWire(task).id, action: 'task.create',
    changes: Object.entries(taskToWire(task)).map(([field, after]) => ({ field, before: null, after })),
  }] });
};

export const addTask = async (
  ctx: Ctx, input: NewTask, deps: TaskDeps, request: WriteRequest, serialize: (data: { task: ReturnType<typeof taskToWire> }) => StoredResponse,
) => {
  const scope = authorizeTenant(ctx, 'task:write');
  if (!scope.ok) return scope;
  const plan = planTask(ctx, input, { id: deps.ids.nextId(), auditId: deps.ids.nextId(), at: deps.clock.nowIso() });
  if (!plan.ok) return plan;
  return executePlan(plan.value, request, (task) => ({ task: taskToWire(task) }), serialize, deps.tasks.apply);
};
