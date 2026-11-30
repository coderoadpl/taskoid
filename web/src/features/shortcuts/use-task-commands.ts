import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';

import { ApiError } from '@taskoid/client';
import type { TaskUpdateInput } from '@taskoid/contract';

import { actions } from '../../api.js';
import { errorMessage } from '../../i18n/errors.js';
import { useI18n } from '../../i18n/locale.js';

export interface Toast {
  readonly id: number;
  readonly message: string;
  readonly undo: (() => Promise<void>) | null;
}

export type TaskEdit = { readonly input: TaskUpdateInput; readonly undo: TaskUpdateInput } | null | 'skipped';

interface Settled<T, R> {
  readonly done: readonly { readonly item: T; readonly value: R }[];
  readonly failed: readonly { readonly item: T; readonly error: unknown }[];
}

const fresh = <T>(descriptor: T) => ({ ...descriptor, staleTime: 0 });

const settle = async <T, R>(items: readonly T[], work: (item: T) => Promise<R>): Promise<Settled<T, R>> => {
  const results = await Promise.allSettled(items.map(work));
  const done: { item: T; value: R }[] = [];
  const failed: { item: T; error: unknown }[] = [];
  results.forEach((result, index) => {
    const item = items[index];
    if (item === undefined) return;
    if (result.status === 'fulfilled') done.push({ item, value: result.value });
    else failed.push({ item, error: result.reason });
  });
  return { done, failed };
};

type WriteOutput = { readonly task: { readonly version: number; readonly ref: string } } | { readonly dryRun: true };

const versionOf = (output: WriteOutput, fallback: number) =>
  'task' in output ? output.task.version : fallback;

const isMissing = (error: unknown) => error instanceof ApiError && error.code === 'not_found';

export const useTaskCommands = () => {
  const { t, f } = useI18n();
  const queryClient = useQueryClient();
  const [toast, setToast] = useState<Toast | null>(null);
  const update = useMutation(actions.updateTask);
  const complete = useMutation(actions.completeTask);
  const reopen = useMutation(actions.reopenTask);
  const remove = useMutation(actions.deleteTask);
  const restore = useMutation(actions.restoreTask);

  const load = async (idOrRef: string) => (await queryClient.fetchQuery(fresh(actions.task(idOrRef)))).task;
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

  const failures = (failed: readonly { readonly item: string; readonly error: unknown }[]) => {
    const byMessage = new Map<string, string[]>();
    for (const { item, error } of failed) byMessage.set(t(errorMessage(error)), [...(byMessage.get(t(errorMessage(error))) ?? []), item]);
    return [...byMessage].map(([message, refs]) => f.tasksToast(message, refs));
  };
  const report = (parts: readonly string[], undo: (() => Promise<void>) | null) => {
    const message = parts.filter((part) => part !== '').join(' · ');
    if (message !== '') show(message, undo);
  };
  const loadAll = async (refs: readonly string[]) => {
    const loaded = await settle(refs, load);
    return { tasks: loaded.done.map(({ value }) => value), failed: loaded.failed };
  };
  const undoing = (work: () => Promise<Settled<{ readonly ref: string }, unknown>>) => async () => {
    const { failed } = await work();
    report(failures(failed.map(({ item, error }) => ({ item: item.ref, error }))), null);
  };

  const neighbours = async (projectId: string, task: Task): Promise<TaskUpdateInput['position']> => {
    const others = (await queryClient.fetchQuery(fresh(actions.boardTasks(projectId)))).items
      .filter((other) => other.id !== task.id && other.projectId === projectId)
      .toSorted((left, right) => (left.rank < right.rank ? -1 : left.rank > right.rank ? 1 : 0));
    const after = others.findLast((other) => other.rank < task.rank);
    if (after !== undefined) return { after: after.id };
    const before = others.find((other) => other.rank > task.rank);
    return before === undefined ? undefined : { before: before.id };
  };

  const setCompleted = (task: Task, completed: boolean, version: number) =>
    (completed ? complete : reopen).mutateAsync({ taskId: task.id, version });

  const restoreStatus = async (task: Task, completed: boolean, version: number) => {
    try {
      return await update.mutateAsync({ id: task.id, version, input: { statusId: task.statusId } });
    } catch (error) {
      if (!isMissing(error)) throw error;
      return setCompleted(task, !completed, version);
    }
  };

  return {
    toast,
    dismiss: () => setToast(null),
    task: load,
    toggleComplete: (refs: readonly string[]) => attempt(async () => {
      const { tasks, failed: unread } = await loadAll(refs);
      const completing = tasks.some((task) => task.statusCategory !== 'completed');
      const chosen = completing ? tasks.filter((task) => task.statusCategory !== 'completed') : tasks;
      const { done, failed } = await settle(chosen, (task) => setCompleted(task, completing, task.version));
      const undo = done.length === 0 ? null : undoing(() =>
        settle(done.map(({ item, value }) => ({ ref: item.ref, task: item, version: versionOf(value, item.version) })),
          ({ task, version }) => restoreStatus(task, completing, version)));
      report([
        done.length === 0 ? '' : f.tasksToast(t(completing ? 'toastCompleted' : 'toastReopened'), done.map(({ item }) => item.ref)),
        ...failures([...unread, ...failed.map(({ item, error }) => ({ item: item.ref, error }))]),
      ], undo);
    }),
    remove: (refs: readonly string[]) => attempt(async () => {
      const { tasks, failed: unread } = await loadAll(refs);
      const { done, failed } = await settle(tasks, (task) => remove.mutateAsync({ taskId: task.id, version: task.version }));
      const undo = done.length === 0 ? null : undoing(() =>
        settle(done.map(({ item, value }) => ({ ref: item.ref, id: item.id, version: versionOf(value, item.version) })),
          ({ id, version }) => restore.mutateAsync({ taskId: id, version })));
      report([
        done.length === 0 ? '' : f.tasksToast(t('toastDeleted'), done.map(({ item }) => item.ref)),
        ...failures([...unread, ...failed.map(({ item, error }) => ({ item: item.ref, error }))]),
      ], undo);
    }),
    change: (refs: readonly string[], change: (task: Task) => TaskEdit, onRenamed?: (renamed: ReadonlyMap<string, string>) => void) => attempt(async () => {
      const { tasks, failed: unread } = await loadAll(refs);
      const edits = tasks.map((task) => ({ task, edit: change(task) }));
      const skipped = edits.flatMap(({ task, edit }) => (edit === 'skipped' ? [task.ref] : []));
      const changed = edits.flatMap(({ task, edit }) => (edit === null || edit === 'skipped' ? [] : [{ task, ...edit }]));
      const { done, failed } = await settle(changed, ({ task, input }) => update.mutateAsync({ id: task.id, version: task.version, input }));
      const follow = (written: readonly { readonly from: string; readonly output: WriteOutput }[]) => {
        const renamed = new Map(written.flatMap(({ from, output }) => ('task' in output && output.task.ref !== from ? [[from, output.task.ref] as const] : [])));
        if (renamed.size > 0) onRenamed?.(renamed);
      };
      follow(done.map(({ item, value }) => ({ from: item.task.ref, output: value })));
      const moved = new Map(done.map(({ item, value }) => [item.task.ref, 'task' in value ? value.task.ref : item.task.ref]));
      const undo = done.length === 0 ? null : undoing(async () => {
        const reverted = await settle(done.map(({ item, value }) => ({ ref: item.task.ref, ...item, version: versionOf(value, item.task.version) })), async ({ task, undo: back, version }) => {
          const position = back.projectId === undefined ? undefined : await neighbours(back.projectId, task);
          return update.mutateAsync({ id: task.id, version, input: position === undefined ? back : { ...back, position } });
        });
        follow(reverted.done.map(({ item, value }) => ({ from: moved.get(item.ref) ?? item.ref, output: value })));
        return reverted;
      });
      report([
        done.length === 0 ? '' : f.tasksToast(t('toastUpdated'), done.map(({ item }) => item.task.ref)),
        skipped.length === 0 ? '' : f.tasksToast(t('toastSkipped'), skipped),
        ...failures([...unread, ...failed.map(({ item, error }) => ({ item: item.task.ref, error }))]),
      ], undo);
    }),
    undo: (offer: Toast) => {
      setToast(null);
      if (offer.undo !== null) void attempt(offer.undo);
    },
  };
};

export type TaskCommands = ReturnType<typeof useTaskCommands>;
