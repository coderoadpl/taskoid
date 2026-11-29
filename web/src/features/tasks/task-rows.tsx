import { useState, type ReactNode } from 'react';
import { IconButton } from '@mui/material';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link2 } from 'lucide-react';
import type { z } from 'zod';

import type { epicWireSchema, taskListItemSchema } from '@taskoid/contract';

import { actions } from '../../api.js';
import { BoardCard } from '../../components/ui/BoardCard.js';
import { EpicChip } from '../../components/ui/EpicChip.js';
import { EpicMenu } from '../../components/ui/EpicMenu.js';
import { DeadlineMeta, DueMeta, TaskBlockingMeta, TaskMeta } from '../../components/ui/TaskMeta.js';
import type { TaskState } from '../../components/ui/TaskCheckbox.js';
import { TaskRow } from '../../components/ui/TaskRow.js';
import { useI18n } from '../../i18n/locale.js';
import { isOpenEpic } from '../../lib/epic.js';
import { TaskRelationsDialog } from './TaskRelationsDialog.js';

export type TaskItem = z.output<typeof taskListItemSchema>;
export type EpicSummary = Pick<z.output<typeof epicWireSchema>, 'id' | 'ref' | 'name' | 'color' | 'state'>;

export const stateOf = (task: TaskItem): TaskState =>
  task.statusCategory === 'completed' || task.statusCategory === 'cancelled' ? task.statusCategory : 'open';

export const defaultRenderEpic = (epic: EpicSummary) => <EpicChip epic={epic} />;

export interface TaskViewProps {
  task: TaskItem;
  now: Date;
  epic: EpicSummary | undefined;
  renderEpic: (epic: EpicSummary) => ReactNode;
  actions: ReactNode;
  onToggle?: ((completed: boolean) => void) | undefined;
}

const taskMeta = ({ task, now, epic, renderEpic }: Pick<TaskViewProps, 'task' | 'now' | 'epic' | 'renderEpic'>) => {
  const open = stateOf(task) === 'open';
  const due = open && task.due !== null;
  const deadline = open && task.deadline !== null;
  const blockerRef = open ? task.openBlockerRef ?? null : null;
  const manualBlock = open && task.blocked;
  if (!due && !deadline && epic === undefined && !manualBlock && blockerRef === null) return null;
  return (
    <TaskMeta>
      {due && task.due !== null ? <DueMeta due={task.due} now={now} /> : null}
      {deadline && task.deadline !== null ? <DeadlineMeta deadline={task.deadline} now={now} /> : null}
      {epic === undefined ? null : renderEpic(epic)}
      <TaskBlockingMeta blockerRef={blockerRef} manual={manualBlock} reason={task.blockedReason} />
    </TaskMeta>
  );
};

export const TaskItemRow = ({ task, actions: rowActions, onToggle, ...meta }: TaskViewProps) => (
  <TaskRow
    title={task.title}
    priority={task.priority}
    state={stateOf(task)}
    taskRef={task.ref}
    meta={taskMeta({ task, ...meta })}
    actions={rowActions}
    {...(onToggle === undefined ? {} : { onToggle })}
  />
);

export const TaskCard = ({ task, actions: cardActions, onToggle, ...meta }: TaskViewProps) => {
  const state = stateOf(task);
  return (
    <BoardCard
      title={task.title}
      blocked={state === 'open' && (task.blocked || (task.openBlockerCount ?? 0) > 0)}
      priority={task.priority}
      state={state}
      taskRef={task.ref}
      meta={taskMeta({ task, ...meta })}
      actions={cardActions}
      {...(onToggle === undefined ? {} : { onToggle })}
    />
  );
};

/** Row wiring every task list shares: complete/reopen, the epic menu and the relations dialog. */
export const useTaskRows = (now: Date, renderEpic: (epic: EpicSummary) => ReactNode = defaultRenderEpic) => {
  const { f } = useI18n();
  const queryClient = useQueryClient();
  const [relationsTask, setRelationsTask] = useState<Pick<TaskItem, 'id' | 'ref' | 'title'> | null>(null);
  const epics = useQuery(actions.epics);
  const refreshAfterTaskWrite = () => {
    for (const filter of actions.taskWriteInvalidates()) void queryClient.invalidateQueries(filter);
  };
  const setEpic = useMutation({ ...actions.setTaskEpic, onSettled: refreshAfterTaskWrite });
  const complete = useMutation({ ...actions.completeTask, onSettled: refreshAfterTaskWrite });
  const reopen = useMutation({ ...actions.reopenTask, onSettled: refreshAfterTaskWrite });
  const epicById = new Map((epics.data?.items ?? []).map((epic) => [epic.id, epic]));
  const openEpics = (epics.data?.items ?? []).filter((epic) => isOpenEpic(epic.state));

  const viewProps = (task: TaskItem): TaskViewProps => {
    const current = task.epicId ?? null;
    const linked = current === null ? undefined : epicById.get(current);
    const options = linked === undefined || isOpenEpic(linked.state) ? openEpics : [linked, ...openEpics];
    return {
      task,
      now,
      epic: linked,
      renderEpic,
      onToggle: task.statusCategory === 'cancelled' ? undefined : (completed) => (completed ? complete : reopen).mutate({ taskId: task.id }),
      actions: <>
        <IconButton size="small" aria-label={f.relationsFor(task.title)} aria-haspopup="dialog" onClick={() => setRelationsTask(task)}>
          <Link2 size={16} strokeWidth={1.8} aria-hidden />
        </IconButton>
        {task.parentId ? null : <EpicMenu
          label={f.setEpicFor(task.title)}
          options={options}
          value={current}
          disabled={setEpic.isPending}
          onPick={(next) => setEpic.mutate({ taskId: task.id, epicId: next })}
        />}
      </>,
    };
  };

  return {
    viewProps,
    epicById,
    writeError: setEpic.error ?? complete.error ?? reopen.error,
    dialog: relationsTask ? <TaskRelationsDialog key={relationsTask.id} task={relationsTask} onClose={() => setRelationsTask(null)} /> : null,
  };
};
