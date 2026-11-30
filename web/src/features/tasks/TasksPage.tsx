import { errorMessage } from '../../i18n/errors.js';
import { useI18n } from '../../i18n/locale.js';
import { useState, type ReactNode } from 'react';
import { Alert, Button, Stack, Typography } from '@mui/material';
import { useQuery } from '@tanstack/react-query';
import { ListTodo, type LucideIcon } from 'lucide-react';

import { actions } from '../../api.js';
import { PageColumn } from '../../components/layout/PageColumn.js';
import { EmptyState } from '../../components/ui/EmptyState.js';
import { Section, SectionHeader } from '../../components/ui/SectionHeader.js';
import { TaskList } from '../../components/ui/TaskRow.js';
import { useTaskListRows } from '../../components/ui/shortcut-context.js';
import { LoadingLine } from '../../components/ui/LoadingLine.js';
import { isOpenEpic } from '../../lib/epic.js';
import { QuickAdd } from './QuickAdd.js';
import { useQuickAddPage } from './quick-add-context.js';
import { defaultRenderEpic, TaskItemRow, useTaskRows, type EpicSummary } from './task-rows.js';
import { TaskBoard } from './TaskBoard.js';
import type { TasksView } from './tasks-search.js';
import { useMinuteClock } from '../../components/ui/useMinuteClock.js';


const SECTIONS = ['started', 'unstarted', 'backlog', 'completed', 'cancelled'] as const;

interface TasksPageProps {
  projectId?: string | undefined;
  epicId?: string | undefined;
  view?: TasksView | undefined;
  renderEpic?: (epic: EpicSummary) => ReactNode;
  headerActions?: ReactNode;
  heading?: string;
  empty?: { icon: LucideIcon; text: string };
}

export const TasksPage = ({ view = 'list', ...props }: TasksPageProps) =>
  view === 'board' ? <TaskBoardPage {...props} /> : <TaskListPage {...props} />;

const TaskBoardPage = ({ projectId, epicId, renderEpic = defaultRenderEpic, headerActions, heading }: Omit<TasksPageProps, 'view'>) => {
  const { t, f } = useI18n();
  const projects = useQuery(actions.projects);
  const epics = useQuery(actions.epics);
  const project = projects.data?.items.find((candidate) => candidate.id === projectId);
  const filterEpic = epicId === undefined ? undefined : epics.data?.items.find((epic) => epic.id === epicId);
  useQuickAddPage({ projectId, epicId: filterEpic !== undefined && isOpenEpic(filterEpic.state) ? epicId : undefined }, undefined);
  const subtitle = filterEpic === undefined ? project?.key : f.tasksInEpic(filterEpic.ref);
  return (
    <PageColumn
      title={filterEpic?.name ?? heading ?? project?.name ?? t('tasks')}
      wide
      {...(subtitle === undefined ? {} : { subtitle })}
      {...(headerActions === undefined ? {} : { actions: headerActions })}
    >
      <TaskBoard projectId={projectId} epicId={epicId} renderEpic={renderEpic} />
    </PageColumn>
  );
};

const TaskListPage = ({
  projectId,
  epicId,
  renderEpic = defaultRenderEpic,
  headerActions,
  heading,
  empty,
}: Omit<TasksPageProps, 'view'>) => {
  const { t, f } = useI18n();
  const [cursors, setCursors] = useState<readonly string[]>([]);
  const tasks = useQuery(actions.tasks(cursors.at(-1), { projectId, epicId }));
  const projects = useQuery({ ...actions.projects, enabled: projectId !== undefined });
  const name = projects.data?.items.find((project) => project.id === projectId)?.name;
  const now = useMinuteClock(tasks.dataUpdatedAt);
  const rows = useTaskRows(now, renderEpic);
  const nextCursor = tasks.data?.nextCursor;
  const filterEpic = epicId === undefined ? undefined : rows.epicById.get(epicId);
  const closedFilter = filterEpic !== undefined && !isOpenEpic(filterEpic.state);
  const openFilter = filterEpic !== undefined && isOpenEpic(filterEpic.state);
  const addBlocked = epicId !== undefined && !openFilter;
  useQuickAddPage({ projectId, epicId: openFilter ? epicId : undefined }, undefined, closedFilter ? 'closedEpicQuickAddNotice' : undefined);

  const items = tasks.data?.items ?? [];
  const title = filterEpic?.name ?? heading ?? name ?? t('tasks');
  const sections = SECTIONS.map((category) => ({ category, tasks: items.filter((task) => task.statusCategory === category) }))
    .filter((section) => section.tasks.length > 0);
  useTaskListRows('list', sections.flatMap((section) => section.tasks.map((task) => ({ id: task.id, ref: task.ref }))));
  const content = (
    sections
      .map((section) => (
        <Section key={section.category}>
          <SectionHeader title={t(section.category)} count={section.tasks.length} />
          <TaskList>
            {section.tasks.map((task) => <TaskItemRow key={task.id} {...rows.viewProps(task)} />)}
          </TaskList>
        </Section>
      ))
  );

  return (
    <PageColumn
      title={title}
      {...(filterEpic === undefined ? {} : { subtitle: f.tasksInEpic(filterEpic.ref) })}
      {...(headerActions === undefined ? {} : { actions: headerActions })}
    >
      {tasks.isPending ? <LoadingLine>{t('loadingTasks')}</LoadingLine> : null}
      {tasks.isError ? <Alert>{t(errorMessage(tasks.error))}</Alert> : null}
      {rows.writeError ? <Alert>{t(errorMessage(rows.writeError))}</Alert> : null}
      {tasks.data && items.length === 0 ? <EmptyState icon={empty?.icon ?? ListTodo}>{empty?.text ?? t('noTasks')}</EmptyState> : null}
      {items.length === 0 ? null : content}
      {rows.dialog}
      {addBlocked ? null : (
        <QuickAdd defaults={{ projectId, epicId }} />
      )}
      {closedFilter ? (
        <Typography variant="body2" color="text.secondary" sx={{ mt: 1 }}>{t('closedEpicAddHint')}</Typography>
      ) : null}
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
