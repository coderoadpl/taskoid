import { useRef, useState } from 'react';
import { useMutation, useQueryClient, type QueryClient, type QueryFilters, type QueryKey } from '@tanstack/react-query';

import { ApiError } from '@taskoid/client';
import { taskWireSchema } from '@taskoid/contract';
import { z } from 'zod';

import { actions } from '../../api.js';
import { emptyOverlay, followOwnWrites, shownBase, withoutOwn, withSaved } from '../../lib/versioned-overlay.js';
import { writeConfirmedTask } from './optimistic.js';
import type { TaskFields, TaskRecord, TaskWire } from './types.js';

type OverlayFields = TaskFields & Partial<Pick<TaskWire, 'statusCategory'>>;
type Scope = keyof OverlayFields;

export interface TaskWriteFailure {
  readonly id: number;
  readonly scopes: readonly Scope[];
  readonly error: unknown;
  readonly attempted: OverlayFields | null;
}

type Written = { task: TaskRecord } | { result: { task: TaskRecord } };

const isConflict = (error: unknown) => error instanceof ApiError && error.code === 'precondition_failed';
const conflictCurrent = (error: unknown) => {
  if (!(error instanceof ApiError)) return null;
  const parsed = z.object({ current: taskWireSchema }).safeParse(error.details);
  return parsed.success ? parsed.data.current : null;
};
const outside = (scopes: readonly Scope[]) => (failure: TaskWriteFailure) => !failure.scopes.some((scope) => scopes.includes(scope));
const keysOf = (fields: OverlayFields): Scope[] => {
  const keys: Scope[] = [];
  for (const key of ['title', 'description', 'statusId', 'priority', 'due', 'deadline', 'labelIds', 'epicId', 'assigneeActorId', 'estimate', 'statusCategory'] as const) {
    if (key in fields) keys.push(key);
  }
  return keys;
};

const whenIdle = (queryClient: QueryClient, filters: QueryFilters) => new Promise<void>((resolve) => {
  const cache = queryClient.getQueryCache();
  const settle = () => {
    if (queryClient.isFetching(filters) > 0) return;
    unsubscribe();
    resolve();
  };
  const unsubscribe = cache.subscribe(settle);
  settle();
});

type WritableTask = Pick<TaskRecord, 'id' | 'ref' | 'version' | 'projectId'>;

export const useTaskWrites = <T extends WritableTask>(server: T, settle: { queryKey: QueryKey } = actions.task(server.ref)) => {
  const queryClient = useQueryClient();
  const ownWrites = useRef(new Map<number, number>());
  const editBases = useRef(new Map<Scope, number>());
  const tail = useRef<Promise<unknown>>(Promise.resolve());
  const queued = useRef(0);
  const failureIds = useRef(0);
  const [overlay, setOverlay] = useState(emptyOverlay<OverlayFields>);
  const [failures, setFailures] = useState<readonly TaskWriteFailure[]>([]);

  const refresh = () => {
    const settled = queryClient.invalidateQueries(settle);
    for (const filter of actions.taskWriteInvalidates()) void queryClient.invalidateQueries(filter, { cancelRefetch: false });
    const audit = actions.auditInvalidates();
    const joined = queryClient.isFetching(audit) > 0;
    void queryClient.invalidateQueries(audit, { cancelRefetch: false });
    // A read already in flight began before this write, so its answer can miss the write's event; invalidating
    // only joins it, and a read nobody watches any more is not even joined, so mark history stale once all have landed.
    if (joined) void whenIdle(queryClient, audit).then(() => queryClient.invalidateQueries(audit, { cancelRefetch: false }));
    return settled.finally(() => {
      if (queued.current > 0) return;
      setOverlay(emptyOverlay<OverlayFields>());
    });
  };
  const learn = (data: Written, variables: { version?: number | undefined }) => {
    const task = 'result' in data ? data.result.task : data.task;
    if (variables.version !== undefined) ownWrites.current.set(variables.version, task.version);
    writeConfirmedTask(queryClient, server.ref, task);
  };
  const enqueue = (fields: OverlayFields, step: (ifMatch: number) => Promise<unknown>) => {
    const scopes = keysOf(fields);
    const base = Math.min(server.version, ...scopes.map((scope) => {
      const started = editBases.current.get(scope) ?? shownBase(overlay, scope, server.version);
      editBases.current.delete(scope);
      return started;
    }));
    setOverlay((current) => withSaved(current, fields, scopes, base));
    queued.current += 1;
    setFailures((current) => current.filter(outside(scopes)));
    tail.current = tail.current
      .then(() => step(followOwnWrites(ownWrites.current, base)))
      .then(
        () => setFailures((current) => current.filter(outside(scopes))),
        (error: unknown) => {
          const current = conflictCurrent(error);
          if (current !== null) {
            writeConfirmedTask(queryClient, server.ref, current);
            setOverlay((shown) => withoutOwn(shown, fields, scopes));
          }
          failureIds.current += 1;
          const failure = { id: failureIds.current, scopes, error, attempted: isConflict(error) ? fields : null };
          setFailures((current) => [...current.filter(outside(scopes)), failure]);
        },
      )
      .finally(() => {
        queued.current -= 1;
        if (queued.current === 0) void refresh();
      });
  };

  const update = useMutation({ ...actions.updateTask, onSuccess: learn });
  const complete = useMutation({ ...actions.completeTask, onSuccess: learn });
  const reopen = useMutation({ ...actions.reopenTask, onSuccess: learn });

  const save = (fields: TaskFields) =>
    enqueue(fields, (ifMatch) => update.mutateAsync({ id: server.id, version: ifMatch, input: fields }));
  const setCompleted = (completed: boolean) =>
    enqueue({ statusCategory: completed ? 'completed' : 'unstarted' }, (ifMatch) =>
      (completed ? complete : reopen).mutateAsync({ taskId: server.id, version: ifMatch }));

  return {
    shown: { ...server, ...overlay.values },
    failures,
    save,
    setCompleted,
    edit: (field: Scope) => {
      editBases.current.set(field, shownBase(overlay, field, server.version));
    },
    discard: (field: Scope) => {
      editBases.current.delete(field);
    },
    dismissFailure: (id: number) => setFailures((current) => current.filter((failure) => failure.id !== id)),
    reapply: (failure: TaskWriteFailure) => {
      const attempted = failure.attempted;
      if (attempted === null) return;
      const { statusCategory, ...fields } = attempted;
      if (statusCategory !== undefined) setCompleted(statusCategory === 'completed');
      if (keysOf(fields).length > 0) save(fields);
    },
  };
};
