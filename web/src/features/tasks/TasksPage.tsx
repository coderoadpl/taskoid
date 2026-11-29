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

const SECTIONS = [
  { category: 'started', title: 'In progress' },
  { category: 'unstarted', title: 'To do' },
  { category: 'backlog', title: 'Backlog' },
  { category: 'completed', title: 'Done' },
  { category: 'cancelled', title: 'Cancelled' },
] as const;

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
  addRequested?: boolean;
  onAddClose?: () => void;
}

export const TasksPage = ({ addRequested = false, onAddClose }: TasksPageProps) => {
  const queryClient = useQueryClient();
  const [cursors, setCursors] = useState<readonly string[]>([]);
  const tasks = useQuery(actions.tasks(cursors.at(-1)));
  const now = useMinuteClock(tasks.dataUpdatedAt);
  const nextCursor = tasks.data?.nextCursor;

  const addTask = useMutation({
    ...actions.addTask,
    onSettled: () => queryClient.invalidateQueries(actions.addTaskInvalidates()),
  });

  const items = tasks.data?.items ?? [];
  const sections = SECTIONS.map((section) => ({
    ...section,
    tasks: items.filter((task) => task.statusCategory === section.category),
  })).filter((section) => section.tasks.length > 0);

  return (
    <PageColumn title="Tasks">
      {tasks.isPending ? <LoadingLine>Loading tasks…</LoadingLine> : null}
      {tasks.isError ? <Alert>{tasks.error.message}</Alert> : null}
      {tasks.data && items.length === 0 ? <EmptyState icon={ListTodo}>No tasks yet.</EmptyState> : null}
      {sections.map((section) => (
        <Section key={section.category}>
          <SectionHeader title={section.title} count={section.tasks.length} />
          <TaskList>
            {section.tasks.map((task) => (
              <TaskItemRow key={task.id} task={task} now={now} />
            ))}
          </TaskList>
        </Section>
      ))}
      <InlineAdd
        actionLabel="Add task"
        inputLabel="New task title"
        placeholder="Task name"
        pending={addTask.isPending}
        openRequested={addRequested}
        {...(onAddClose === undefined ? {} : { onClose: onAddClose })}
        onSubmit={(title, reset) => addTask.mutate({ title }, { onSuccess: reset })}
      />
      {addTask.isError ? <Alert>{addTask.error.message}</Alert> : null}
      {cursors.length > 0 || nextCursor ? (
        <Stack direction="row" spacing={1} sx={{ mt: 2 }}>
          <Button disabled={cursors.length === 0} onClick={() => setCursors(cursors.slice(0, -1))}>
            previous page
          </Button>
          <Button
            disabled={!nextCursor}
            onClick={() => {
              if (nextCursor) setCursors([...cursors, nextCursor]);
            }}
          >
            next page
          </Button>
        </Stack>
      ) : null}
    </PageColumn>
  );
};
