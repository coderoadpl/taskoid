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

export const addTask = async (
  ctx: Ctx,
  input: NewTask,
  deps: TaskDeps,
): Promise<Result<Task, AppError>> => {
  const scope = authorizeTenant(ctx, 'task:write');
  if (!scope.ok) return scope;

  const parsed = newTaskSchema.safeParse(input);
  if (!parsed.success) return err(validation('Invalid task', parsed.error.flatten()));

  const task: Task = {
    id: deps.ids.nextId(),
    tenantId: scope.value,
    title: parsed.data.title,
    createdBy: ctx.identity.userId,
    createdAt: deps.clock.nowIso(),
  };
  await deps.tasks.create(task);
  return ok(task);
};
