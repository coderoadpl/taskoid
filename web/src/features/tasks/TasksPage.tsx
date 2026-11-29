import { errorMessage } from '../../i18n/errors.js';
import { useI18n } from '../../i18n/locale.js';
import { useState } from 'react';
import { Alert, Button, Stack } from '@mui/material';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ListTodo } from 'lucide-react';
import type { z } from 'zod';

import type { taskListItemSchema } from '@taskoid/contract';

import { actions } from '../../api.js';
import { PageColumn } from '../../components/layout/PageColumn.js';
import { EmptyState } from '../../components/ui/EmptyState.js';
import { InlineAdd } from '../../components/ui/InlineAdd.js';
import { Section, SectionHeader } from '../../components/ui/SectionHeader.js';
import { DeadlineMeta, DueMeta, TaskMeta } from '../../components/ui/TaskMeta.js';
import type { TaskState } from '../../components/ui/TaskCheckbox.js';
import { TaskList, TaskRow } from '../../components/ui/TaskRow.js';
import { LoadingLine } from '../../components/ui/LoadingLine.js';
import { useMinuteClock } from './useMinuteClock.js';

type TaskItem = z.output<typeof taskListItemSchema>;

const SECTIONS = ['started', 'unstarted', 'backlog', 'completed', 'cancelled'] as const;

const stateOf = (task: TaskItem): TaskState =>
  task.statusCategory === 'completed' || task.statusCategory === 'cancelled' ? task.statusCategory : 'open';

const TaskItemRow = ({ task, now }: { task: TaskItem; now: Date }) => {
  const state = stateOf(task);
  const hasMeta = state === 'open' && (task.due !== null || task.deadline !== null);
  return (
    <TaskRow
      title={task.title}
      priority={task.priority}
      state={state}
      taskRef={task.ref}
      meta={
        hasMeta ? (
          <TaskMeta>
            {task.due === null ? null : <DueMeta due={task.due} now={now} />}
            {task.deadline === null ? null : <DeadlineMeta deadline={task.deadline} now={now} />}
          </TaskMeta>
        ) : null
      }
    />
  );
};

interface TasksPageProps {
  projectId?: string | undefined;
  addRequested?: boolean;
  onAddClose?: () => void;
}

export const TasksPage = ({ projectId, addRequested = false, onAddClose }: TasksPageProps) => {
  const { t } = useI18n();
  const queryClient = useQueryClient();
  const [cursors, setCursors] = useState<readonly string[]>([]);
  const tasks = useQuery(actions.tasks(cursors.at(-1), projectId));
  const projects = useQuery({ ...actions.projects, enabled: projectId !== undefined });
  const name = projects.data?.items.find((project) => project.id === projectId)?.name;
  const now = useMinuteClock(tasks.dataUpdatedAt);
  const nextCursor = tasks.data?.nextCursor;

  const addTask = useMutation({
    ...actions.addTask,
    onSuccess: () => {
      void queryClient.invalidateQueries(actions.projectCountsInvalidates());
    },
    onSettled: () => queryClient.invalidateQueries(actions.addTaskInvalidates()),
  });

  const items = tasks.data?.items ?? [];
  const sections = SECTIONS.map((category) => ({
    category,
    tasks: items.filter((task) => task.statusCategory === category),
  })).filter((section) => section.tasks.length > 0);

  return (
    <PageColumn title={name ?? t('tasks')}>
      {tasks.isPending ? <LoadingLine>{t('loadingTasks')}</LoadingLine> : null}
      {tasks.isError ? <Alert>{t(errorMessage(tasks.error))}</Alert> : null}
      {tasks.data && items.length === 0 ? <EmptyState icon={ListTodo}>{t('noTasks')}</EmptyState> : null}
      {sections.map((section) => (
        <Section key={section.category}>
          <SectionHeader title={t(section.category)} count={section.tasks.length} />
          <TaskList>
            {section.tasks.map((task) => (
              <TaskItemRow key={task.id} task={task} now={now} />
            ))}
          </TaskList>
        </Section>
      ))}
      <InlineAdd
        actionLabel={t('addTask')}
        inputLabel={t('newTaskTitle')}
        placeholder={t('taskName')}
        pending={addTask.isPending}
        openRequested={addRequested}
        {...(onAddClose === undefined ? {} : { onClose: onAddClose })}
        onSubmit={(title, reset) => addTask.mutate({ title, projectId }, { onSuccess: reset })}
      />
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
