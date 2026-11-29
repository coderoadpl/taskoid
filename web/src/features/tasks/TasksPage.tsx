import { errorMessage } from '../../i18n/errors.js';
import { useI18n } from '../../i18n/locale.js';
import { useState, type ReactNode } from 'react';
import { Alert, Button, IconButton, Stack, Typography } from '@mui/material';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link2, ListTodo } from 'lucide-react';
import type { z } from 'zod';

import type { epicWireSchema, taskListItemSchema } from '@taskoid/contract';

import { actions } from '../../api.js';
import { PageColumn } from '../../components/layout/PageColumn.js';
import { BoardCard, BoardColumn, BoardColumns } from '../../components/ui/BoardCard.js';
import { EmptyState } from '../../components/ui/EmptyState.js';
import { EpicChip } from '../../components/ui/EpicChip.js';
import { EpicMenu } from '../../components/ui/EpicMenu.js';
import { InlineAdd } from '../../components/ui/InlineAdd.js';
import { Section, SectionHeader } from '../../components/ui/SectionHeader.js';
import { DeadlineMeta, DueMeta, TaskBlockingMeta, TaskMeta } from '../../components/ui/TaskMeta.js';
import type { TaskState } from '../../components/ui/TaskCheckbox.js';
import { TaskList, TaskRow } from '../../components/ui/TaskRow.js';
import { LoadingLine } from '../../components/ui/LoadingLine.js';
import { isOpenEpic } from '../../lib/epic.js';
import { TaskRelationsDialog } from './TaskRelationsDialog.js';
import type { TasksView } from './tasks-search.js';
import { useMinuteClock } from '../../components/ui/useMinuteClock.js';

type TaskItem = z.output<typeof taskListItemSchema>;
export type EpicSummary = Pick<z.output<typeof epicWireSchema>, 'id' | 'ref' | 'name' | 'color' | 'state'>;

const SECTIONS = ['started', 'unstarted', 'backlog', 'completed', 'cancelled'] as const;
const BOARD_COLUMNS = ['backlog', 'unstarted', 'started', 'completed', 'cancelled'] as const;
const OPTIONAL_COLUMNS: ReadonlySet<string> = new Set(['backlog', 'cancelled']);

const stateOf = (task: TaskItem): TaskState =>
  task.statusCategory === 'completed' || task.statusCategory === 'cancelled' ? task.statusCategory : 'open';

const defaultRenderEpic = (epic: EpicSummary) => <EpicChip epic={epic} />;

interface TaskViewProps {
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

const TaskItemRow = ({ task, actions: rowActions, onToggle, ...meta }: TaskViewProps) => (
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

const TaskCard = ({ task, actions: cardActions, onToggle, ...meta }: TaskViewProps) => {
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

interface TasksPageProps {
  projectId?: string | undefined;
  epicId?: string | undefined;
  view?: TasksView | undefined;
  addRequested?: boolean;
  onAddClose?: () => void;
  renderEpic?: (epic: EpicSummary) => ReactNode;
  headerActions?: ReactNode;
}

export const TasksPage = ({
  projectId,
  epicId,
  view = 'list',
  addRequested = false,
  onAddClose,
  renderEpic = defaultRenderEpic,
  headerActions,
}: TasksPageProps) => {
  const { t, f } = useI18n();
  const queryClient = useQueryClient();
  const [relationsTask, setRelationsTask] = useState<Pick<TaskItem, 'id' | 'ref' | 'title'> | null>(null);
  const [cursors, setCursors] = useState<readonly string[]>([]);
  const tasks = useQuery(actions.tasks(cursors.at(-1), { projectId, epicId }));
  const projects = useQuery({ ...actions.projects, enabled: projectId !== undefined });
  const epics = useQuery(actions.epics);
  const name = projects.data?.items.find((project) => project.id === projectId)?.name;
  const now = useMinuteClock(tasks.dataUpdatedAt);
  const nextCursor = tasks.data?.nextCursor;
  const epicById = new Map((epics.data?.items ?? []).map((epic) => [epic.id, epic]));
  const filterEpic = epicId === undefined ? undefined : epicById.get(epicId);
  const openEpics = (epics.data?.items ?? []).filter((epic) => isOpenEpic(epic.state));
  const addBlocked = epicId !== undefined && (filterEpic === undefined || !isOpenEpic(filterEpic.state));

  const refreshAfterTaskWrite = () => {
    for (const filter of actions.taskWriteInvalidates()) void queryClient.invalidateQueries(filter);
  };

  const addTask = useMutation({
    ...actions.addTask,
    onSuccess: refreshAfterTaskWrite,
    onSettled: () => queryClient.invalidateQueries(actions.addTaskInvalidates()),
  });
  const setEpic = useMutation({ ...actions.setTaskEpic, onSettled: refreshAfterTaskWrite });
  const complete = useMutation({ ...actions.completeTask, onSettled: refreshAfterTaskWrite });
  const reopen = useMutation({ ...actions.reopenTask, onSettled: refreshAfterTaskWrite });
  const writeError = setEpic.error ?? complete.error ?? reopen.error;

  const items = tasks.data?.items ?? [];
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

  const title = filterEpic?.name ?? name ?? t('tasks');
  const content = view === 'board' ? (
    <BoardColumns>
      {BOARD_COLUMNS.filter((category) => !OPTIONAL_COLUMNS.has(category) || items.some((task) => task.statusCategory === category)).map((category) => {
        const column = items.filter((task) => task.statusCategory === category);
        return (
          <BoardColumn key={category} name={t(category)} count={column.length}>
            {column.map((task) => <TaskCard key={task.id} {...viewProps(task)} />)}
          </BoardColumn>
        );
      })}
    </BoardColumns>
  ) : (
    SECTIONS.map((category) => ({ category, tasks: items.filter((task) => task.statusCategory === category) }))
      .filter((section) => section.tasks.length > 0)
      .map((section) => (
        <Section key={section.category}>
          <SectionHeader title={t(section.category)} count={section.tasks.length} />
          <TaskList>
            {section.tasks.map((task) => <TaskItemRow key={task.id} {...viewProps(task)} />)}
          </TaskList>
        </Section>
      ))
  );

  return (
    <PageColumn
      title={title}
      wide={view === 'board'}
      {...(filterEpic === undefined ? {} : { subtitle: f.tasksInEpic(filterEpic.ref) })}
      {...(headerActions === undefined ? {} : { actions: headerActions })}
    >
      {tasks.isPending ? <LoadingLine>{t('loadingTasks')}</LoadingLine> : null}
      {tasks.isError ? <Alert>{t(errorMessage(tasks.error))}</Alert> : null}
      {writeError ? <Alert>{t(errorMessage(writeError))}</Alert> : null}
      {tasks.data && items.length === 0 ? <EmptyState icon={ListTodo}>{t('noTasks')}</EmptyState> : null}
      {items.length === 0 ? null : content}
      {relationsTask ? <TaskRelationsDialog key={relationsTask.id} task={relationsTask} onClose={() => setRelationsTask(null)} /> : null}
      {view === 'board' || addBlocked ? null : (
        <InlineAdd
          actionLabel={t('addTask')}
          inputLabel={t('newTaskTitle')}
          placeholder={t('taskName')}
          pending={addTask.isPending}
          openRequested={addRequested}
          {...(onAddClose === undefined ? {} : { onClose: onAddClose })}
          onSubmit={(taskTitle, reset) => addTask.mutate(
            { title: taskTitle, projectId, ...(filterEpic === undefined ? {} : { epicId: filterEpic.id }) },
            { onSuccess: reset },
          )}
        />
      )}
      {view !== 'board' && filterEpic !== undefined && !isOpenEpic(filterEpic.state) ? (
        <Typography variant="body2" color="text.secondary" sx={{ mt: 1 }}>{t('closedEpicAddHint')}</Typography>
      ) : null}
      {addTask.isError ? <Alert>{t(errorMessage(addTask.error))}</Alert> : null}
      {cursors.length > 0 || nextCursor ? (
        <Stack direction="row" spacing={1} sx={{ mt: 2 }}>
          <Button disabled={cursors.length === 0} onClick={() => setCursors(cursors.slice(0, -1))}>
            {t('previousPage')}
          </Button>
          <Button
            disabled={!nextCursor}
            onClick={() => {
              if (nextCursor) setCursors([...cursors, nextCursor]);
            }}
          >
            {t('nextPage')}
          </Button>
        </Stack>
      ) : null}
    </PageColumn>
  );
};
