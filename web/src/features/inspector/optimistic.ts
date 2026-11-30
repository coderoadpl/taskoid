import type { QueryClient } from '@tanstack/react-query';

import { actions } from '../../api.js';
import { newerOf } from '../../lib/versioned-overlay.js';
import type { TaskDetail, TaskListItem, TaskRecord } from './types.js';

export const writeConfirmedTask = (queryClient: QueryClient, ref: string, task: TaskRecord) => {
  queryClient.setQueryData(actions.task(ref).queryKey, (cached: TaskDetail | undefined) =>
    cached === undefined ? cached : { ...cached, task: newerOf(cached.task, { ...cached.task, ...task }) });
  queryClient.setQueryData(actions.boardTasks(task.projectId).queryKey, (cached: { items: TaskListItem[]; nextCursor: string | null } | undefined) =>
    cached === undefined ? cached : { ...cached, items: cached.items.map((item) => (item.id === task.id ? newerOf(item, { ...item, ...task }) : item)) });
};
