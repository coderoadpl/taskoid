import { appError, err, ok, type Task } from '@taskoid/domain';

export const taskDescendants = <T extends Pick<Task, 'id' | 'parentId'>>(tasks: readonly T[], id: string): T[] => {
  const selected = new Set([id]);
  let size = 0;
  while (size !== selected.size) {
    size = selected.size;
    for (const task of tasks) if (task.parentId !== null && selected.has(task.parentId)) selected.add(task.id);
  }
  return tasks.filter((task) => task.id !== id && selected.has(task.id));
};
export const validateTaskTree = (tasks: readonly Pick<Task, 'id' | 'parentId' | 'projectId' | 'tenantId'>[]) => {
  const byId = new Map(tasks.map((task) => [task.id, task]));
  for (const task of tasks) {
    const visited = new Set([task.id]);
    let current = task;
    while (current.parentId !== null) {
      const parent = byId.get(current.parentId);
      if (!parent || parent.projectId !== task.projectId || parent.tenantId !== task.tenantId) return err(appError('validation', 'Parent must be a live task in the same project'));
      if (visited.has(parent.id)) return err(appError('validation', 'Task parent cycle'));
      visited.add(parent.id);
      if (visited.size > 5) return err(appError('validation', 'Task depth must not exceed four'));
      current = parent;
    }
  }
  return ok(true);
};
export const rootOf = <T extends Pick<Task, 'id' | 'parentId'>>(tasks: readonly T[], id: string): T | undefined => {
  const byId = new Map(tasks.map((task) => [task.id, task]));
  const seen = new Set<string>();
  let current = byId.get(id);
  while (current && current.parentId !== null && !seen.has(current.id)) {
    seen.add(current.id);
    current = byId.get(current.parentId);
  }
  return current;
};
