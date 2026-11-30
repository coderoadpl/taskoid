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

export type TaskEdit = TaskUpdateInput | null | 'skipped';

export interface FollowedTask {
  readonly current: () => string | null;
  readonly moved: (ref: string) => void;
}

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

type WriteOutput = { readonly auditEventId?: string | undefined } | { readonly dryRun: true };

const eventOf = (output: WriteOutput) => ('auditEventId' in output && output.auditEventId !== undefined ? output.auditEventId : null);

const untilSettled = async <T>(items: readonly T[], work: (item: T) => Promise<unknown>): Promise<readonly { readonly item: T; readonly error: unknown }[]> => {
  let pending = [...items].reverse();
  for (;;) {
    const failed: { item: T; error: unknown }[] = [];
    for (const item of pending) {
      try {
        await work(item);
      } catch (error) {
        failed.push({ item, error });
      }
    }
    if (failed.length === 0 || failed.length === pending.length) return failed;
    pending = failed.map(({ item }) => item);
  }
};

export const useTaskCommands = () => {
  const { t, f } = useI18n();
  const queryClient = useQueryClient();
  const [toast, setToast] = useState<Toast | null>(null);
  const update = useMutation(actions.updateTask);
  const complete = useMutation(actions.completeTask);
  const reopen = useMutation(actions.reopenTask);
  const remove = useMutation(actions.deleteTask);
  const restore = useMutation(actions.restoreTask);
  const revert = useMutation(actions.revertAudit);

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
  const reverting = (written: readonly { readonly ref: string; readonly output: WriteOutput; readonly fallback?: () => Promise<unknown> }[], around: (work: () => Promise<void>) => Promise<void> = (work) => work()) => {
    const steps = written.flatMap(({ ref, output, fallback }) => {
      const eventId = eventOf(output);
      if (eventId !== null) return [{ ref, run: () => revert.mutateAsync({ eventId }) }];
      return fallback === undefined ? [] : [{ ref, run: fallback }];
    });
    return steps.length === 0 ? null : () => around(async () => {
      const failed = await untilSettled(steps, ({ run }) => run());
      report(failures(failed.map(({ item, error }) => ({ item: item.ref, error }))), null);
    });
  };
  const following = (followed: FollowedTask | undefined, moving: boolean) => async <R>(work: () => Promise<R>): Promise<R> => {
    const from = moving ? followed?.current() ?? null : null;
    const id = from === null ? undefined : (await load(from).catch(() => undefined))?.id;
    const result = await work();
    const stillOn = () => followed?.current() === from;
    if (id === undefined || !stillOn()) return result;
    const to = (await load(id).catch(() => undefined))?.ref;
    if (to !== undefined && to !== from && stillOn()) followed?.moved(to);
    return result;
  };

  const setCompleted = (task: Task, completed: boolean) =>
    (completed ? complete : reopen).mutateAsync({ taskId: task.id, version: task.version });

  return {
    toast,
    dismiss: () => setToast(null),
    task: load,
    toggleComplete: (refs: readonly string[]) => attempt(async () => {
      const { tasks, failed: unread } = await loadAll(refs);
      const completing = tasks.some((task) => task.statusCategory !== 'completed');
      const chosen = completing ? tasks.filter((task) => task.statusCategory !== 'completed') : tasks;
      const { done, failed } = await settle(chosen, (task) => setCompleted(task, completing));
      report([
        done.length === 0 ? '' : f.tasksToast(t(completing ? 'toastCompleted' : 'toastReopened'), done.map(({ item }) => item.ref)),
        ...failures([...unread, ...failed.map(({ item, error }) => ({ item: item.ref, error }))]),
      ], reverting(done.map(({ item, value }) => ({ ref: item.ref, output: value }))));
    }),
    remove: (refs: readonly string[]) => attempt(async () => {
      const { tasks, failed: unread } = await loadAll(refs);
      const { done, failed } = await settle(tasks, (task) => remove.mutateAsync({ taskId: task.id, version: task.version }));
      report([
        done.length === 0 ? '' : f.tasksToast(t('toastDeleted'), done.map(({ item }) => item.ref)),
        ...failures([...unread, ...failed.map(({ item, error }) => ({ item: item.ref, error }))]),
      ], reverting(done.map(({ item, value }) => ({ ref: item.ref, output: value,
        fallback: () => restore.mutateAsync({ taskId: item.id, version: 'task' in value ? value.task.version : item.version }) }))));
    }),
    change: (refs: readonly string[], change: (task: Task) => TaskEdit, followed?: FollowedTask) => attempt(async () => {
      const { tasks, failed: unread } = await loadAll(refs);
      const edits = tasks.map((task) => ({ task, edit: change(task) }));
      const skipped = edits.flatMap(({ task, edit }) => (edit === 'skipped' ? [task.ref] : []));
      const changed = edits.flatMap(({ task, edit }) => (edit === null || edit === 'skipped' ? [] : [{ task, input: edit }]));
      const follow = following(followed, changed.some(({ input }) => input.projectId !== undefined));
      const { done, failed } = await follow(() => settle(changed, ({ task, input }) => update.mutateAsync({ id: task.id, version: task.version, input })));
      report([
        done.length === 0 ? '' : f.tasksToast(t('toastUpdated'), done.map(({ item }) => item.task.ref)),
        skipped.length === 0 ? '' : f.tasksToast(t('toastSkipped'), skipped),
        ...failures([...unread, ...failed.map(({ item, error }) => ({ item: item.task.ref, error }))]),
      ], reverting(done.map(({ item, value }) => ({ ref: item.task.ref, output: value })), follow));
    }),
    undo: (offer: Toast) => {
      setToast(null);
      if (offer.undo !== null) void attempt(offer.undo);
    },
  };
};

export type TaskCommands = ReturnType<typeof useTaskCommands>;
