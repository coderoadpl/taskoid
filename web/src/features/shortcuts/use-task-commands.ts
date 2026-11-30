import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';

import type { TaskUpdateInput } from '@taskoid/contract';

import { actions } from '../../api.js';
import { errorMessage } from '../../i18n/errors.js';
import { useI18n } from '../../i18n/locale.js';

export interface Toast {
  readonly id: number;
  readonly message: string;
  readonly undo: (() => Promise<void>) | null;
}

const fresh = <T>(descriptor: T) => ({ ...descriptor, staleTime: 0 });

export const useTaskCommands = () => {
  const { t, f } = useI18n();
  const queryClient = useQueryClient();
  const [toast, setToast] = useState<Toast | null>(null);
  const update = useMutation(actions.updateTask);
  const complete = useMutation(actions.completeTask);
  const reopen = useMutation(actions.reopenTask);
  const remove = useMutation(actions.deleteTask);
  const restore = useMutation(actions.restoreTask);

  const load = async (ref: string) => (await queryClient.fetchQuery(fresh(actions.task(ref)))).task;
  const loadAll = (refs: readonly string[]) => Promise.all(refs.map(load));
  type Task = Awaited<ReturnType<typeof load>>;

  const refresh = () => {
    for (const filter of actions.taskWriteInvalidates()) void queryClient.invalidateQueries(filter);
    void queryClient.invalidateQueries(actions.auditInvalidates(), { cancelRefetch: false });
  };
  const show = (message: string, undo: (() => Promise<void>) | null) => setToast((current) => ({ id: (current?.id ?? 0) + 1, message, undo }));
  const attempt = async (work: () => Promise<void>) => {
    try {
      await work();
    } catch (error) {
      show(t(errorMessage(error)), null);
    } finally {
      refresh();
    }
  };

  const setCompleted = (tasks: readonly Task[], completed: boolean) =>
    Promise.all(tasks.map((task) => (completed ? complete : reopen).mutateAsync({ taskId: task.id, version: task.version })));

  return {
    toast,
    dismiss: () => setToast(null),
    task: load,
    toggleComplete: (refs: readonly string[]) => attempt(async () => {
      const tasks = await loadAll(refs);
      const completing = tasks.some((task) => task.statusCategory !== 'completed');
      const chosen = completing ? tasks.filter((task) => task.statusCategory !== 'completed') : tasks;
      await setCompleted(chosen, completing);
      const chosenRefs = chosen.map((task) => task.ref);
      show(f.tasksToast(t(completing ? 'toastCompleted' : 'toastReopened'), chosenRefs), async () => {
        await setCompleted(await loadAll(chosenRefs), !completing);
      });
    }),
    remove: (refs: readonly string[]) => attempt(async () => {
      const tasks = await loadAll(refs);
      await Promise.all(tasks.map((task) => remove.mutateAsync({ taskId: task.id, version: task.version })));
      show(f.tasksToast(t('toastDeleted'), tasks.map((task) => task.ref)), async () => {
        await Promise.all(tasks.map((task) => restore.mutateAsync({ taskId: task.id })));
      });
    }),
    change: (refs: readonly string[], change: (task: Task) => { input: TaskUpdateInput; undo: TaskUpdateInput } | null) => attempt(async () => {
      const tasks = await loadAll(refs);
      const changed = tasks.flatMap((task) => {
        const edit = change(task);
        return edit === null ? [] : [{ task, ...edit }];
      });
      await Promise.all(changed.map(({ task, input }) => update.mutateAsync({ id: task.id, version: task.version, input })));
      show(f.tasksToast(t('toastUpdated'), changed.map(({ task }) => task.ref)), async () => {
        const current = await loadAll(changed.map(({ task }) => task.ref));
        await Promise.all(current.map((task, index) => {
          const undo = changed[index]?.undo;
          return undo === undefined ? undefined : update.mutateAsync({ id: task.id, version: task.version, input: undo });
        }));
      });
    }),
    undo: (offer: Toast) => {
      setToast(null);
      if (offer.undo !== null) void attempt(offer.undo);
    },
  };
};

export type TaskCommands = ReturnType<typeof useTaskCommands>;
