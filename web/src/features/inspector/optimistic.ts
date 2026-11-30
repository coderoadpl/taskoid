import type { QueryClient } from '@tanstack/react-query';

import { actions } from '../../api.js';
import { newerOf } from '../../lib/versioned-overlay.js';
import type { TaskDetail, TaskRecord } from './types.js';

export const writeConfirmedTask = (queryClient: QueryClient, ref: string, task: TaskRecord) => {
  queryClient.setQueryData(actions.task(ref).queryKey, (cached: TaskDetail | undefined) =>
    cached === undefined ? cached : { ...cached, task: newerOf(cached.task, { ...cached.task, ...task }) });
};
