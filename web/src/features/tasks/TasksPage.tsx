import { errorMessage } from '../../i18n/errors.js';
import { useI18n } from '../../i18n/locale.js';
import { useState, type ReactNode } from 'react';
import { Alert, Button, Stack, Typography } from '@mui/material';
import { useQuery } from '@tanstack/react-query';
import { ListTodo, type LucideIcon } from 'lucide-react';

import { actions } from '../../api.js';
import { PageColumn } from '../../components/layout/PageColumn.js';
import { BoardColumn, BoardColumns } from '../../components/ui/BoardCard.js';
import { EmptyState } from '../../components/ui/EmptyState.js';
import { Section, SectionHeader } from '../../components/ui/SectionHeader.js';
import { TaskList } from '../../components/ui/TaskRow.js';
import { LoadingLine } from '../../components/ui/LoadingLine.js';
import { isOpenEpic } from '../../lib/epic.js';
import { QuickAdd } from './QuickAdd.js';
import { useQuickAddPage } from './quick-add-context.js';
import { defaultRenderEpic, TaskCard, TaskItemRow, useTaskRows, type EpicSummary } from './task-rows.js';
import type { TasksView } from './tasks-search.js';
import { useMinuteClock } from '../../components/ui/useMinuteClock.js';


const SECTIONS = ['started', 'unstarted', 'backlog', 'completed', 'cancelled'] as const;
const BOARD_COLUMNS = ['backlog', 'unstarted', 'started', 'completed', 'cancelled'] as const;
const OPTIONAL_COLUMNS: ReadonlySet<string> = new Set(['backlog', 'cancelled']);

interface TasksPageProps {
  projectId?: string | undefined;
  epicId?: string | undefined;
  view?: TasksView | undefined;
  renderEpic?: (epic: EpicSummary) => ReactNode;
  headerActions?: ReactNode;
  heading?: string;
  empty?: { icon: LucideIcon; text: string };
}

export const TasksPage = ({
  projectId,
  epicId,
  view = 'list',
  renderEpic = defaultRenderEpic,
  headerActions,
  heading,
  empty,
}: TasksPageProps) => {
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
  const addBlocked = epicId !== undefined && (filterEpic === undefined || closedFilter);
  useQuickAddPage({ projectId, epicId: closedFilter ? undefined : epicId }, undefined, closedFilter ? 'closedEpicQuickAddNotice' : undefined);

  const items = tasks.data?.items ?? [];
  const title = filterEpic?.name ?? heading ?? name ?? t('tasks');
  const content = view === 'board' ? (
    <BoardColumns>
      {BOARD_COLUMNS.filter((category) => !OPTIONAL_COLUMNS.has(category) || items.some((task) => task.statusCategory === category)).map((category) => {
        const column = items.filter((task) => task.statusCategory === category);
        return (
          <BoardColumn key={category} name={t(category)} count={column.length}>
            {column.map((task) => <TaskCard key={task.id} {...rows.viewProps(task)} />)}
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
            {section.tasks.map((task) => <TaskItemRow key={task.id} {...rows.viewProps(task)} />)}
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
      {rows.writeError ? <Alert>{t(errorMessage(rows.writeError))}</Alert> : null}
      {tasks.data && items.length === 0 ? <EmptyState icon={empty?.icon ?? ListTodo}>{empty?.text ?? t('noTasks')}</EmptyState> : null}
      {items.length === 0 ? null : content}
      {rows.dialog}
      {view === 'board' || addBlocked ? null : (
        <QuickAdd defaults={{ projectId, epicId }} />
      )}
      {view !== 'board' && closedFilter ? (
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
