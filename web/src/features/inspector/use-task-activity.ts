import { useCallback, useEffect, useRef, useSyncExternalStore } from 'react';
import { useQueryClient } from '@tanstack/react-query';

import { actions } from '../../api.js';
import { inspectorSelectors, send, subscribe } from './index.web.js';

export const useTaskActivity = (taskId: string) => {
  const queryClient = useQueryClient();
  const activity = useSyncExternalStore(subscribe, useCallback(() => inspectorSelectors.activity(taskId), [taskId]));
  const refreshing = useRef(new Set<string>());
  useEffect(() => {
    for (const comment of activity.pending) {
      if (comment.status !== 'sent' || refreshing.current.has(comment.key)) continue;
      refreshing.current.add(comment.key);
      void queryClient.invalidateQueries(actions.taskCommentsInvalidates(taskId)).finally(() => {
        refreshing.current.delete(comment.key);
        send({ type: 'commentRefreshSucceeded', taskId, key: comment.key });
      });
    }
  }, [activity.pending, queryClient, taskId]);
  return activity;
};
