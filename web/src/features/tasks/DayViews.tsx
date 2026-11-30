import type { ReactNode } from 'react';
import { Alert, Button } from '@mui/material';
import { useQuery } from '@tanstack/react-query';
import { createLink } from '@tanstack/react-router';
import { CalendarCheck2, CalendarRange, Inbox } from 'lucide-react';

import { actions } from '../../api.js';
import { PageColumn } from '../../components/layout/PageColumn.js';
import { EmptyState } from '../../components/ui/EmptyState.js';
import { LoadingLine } from '../../components/ui/LoadingLine.js';
import { Section, SectionHeader } from '../../components/ui/SectionHeader.js';
import { useTaskListRows } from '../../components/ui/shortcut-context.js';
import { TaskList } from '../../components/ui/TaskRow.js';
import { useMinuteClock } from '../../components/ui/useMinuteClock.js';
import { errorMessage } from '../../i18n/errors.js';
import { useI18n } from '../../i18n/locale.js';
import { dayHeading, groupAgenda, groupToday, mergeById, shiftDay } from '../../lib/day-groups.js';
import { localDate } from '../../lib/due.js';
import { renderEpicLink } from './epic-link.js';
import { QuickAdd } from './QuickAdd.js';
import { TaskItemRow, useTaskRows, type TaskItem } from './task-rows.js';
import { TasksPage } from './TasksPage.js';

const UPCOMING_DAYS = 7;

const UpcomingLink = createLink(Button);

interface DaySectionProps {
  title: string;
  tasks: readonly TaskItem[];
  rows: ReturnType<typeof useTaskRows>;
}

const DaySection = ({ title, tasks, rows }: DaySectionProps) => (
  <Section aria-label={title}>
    <SectionHeader title={title} {...(tasks.length === 0 ? {} : { count: tasks.length })} />
    <TaskList>
      {tasks.map((task) => <TaskItemRow key={task.id} {...rows.viewProps(task)} />)}
    </TaskList>
  </Section>
);

interface DayPageProps {
  title: string;
  pending: boolean;
  error: unknown;
  rows: ReturnType<typeof useTaskRows>;
  children: ReactNode;
}

const DayPage = ({ title, pending, error, rows, children }: DayPageProps) => {
  const { t } = useI18n();
  return (
    <PageColumn title={title}>
      {pending ? <LoadingLine>{t('loadingTasks')}</LoadingLine> : null}
      {error === null ? null : <Alert>{t(errorMessage(error))}</Alert>}
      {rows.writeError ? <Alert>{t(errorMessage(rows.writeError))}</Alert> : null}
      {children}
      {rows.dialog}
    </PageColumn>
  );
};

const useNow = () => useMinuteClock(Date.now());

export const TodayPage = () => {
  const { t, locale } = useI18n();
  const now = useNow();
  const today = localDate(now);
  const due = useQuery(actions.tasksByDay({ dueTo: today, open: 'true' }));
  const deadline = useQuery(actions.tasksByDay({ deadlineFrom: today, deadlineTo: today, open: 'true' }));
  const rows = useTaskRows(now, renderEpicLink);
  const loaded = due.data !== undefined && deadline.data !== undefined;
  const groups = groupToday(mergeById(due.data?.items ?? [], deadline.data?.items ?? []), today);
  const empty = loaded && groups.overdue.length === 0 && groups.today.length === 0;
  useTaskListRows('list', [...groups.overdue, ...groups.today].map((task) => ({ id: task.id, ref: task.ref })));
  return (
    <DayPage title={t('today')} pending={due.isPending || deadline.isPending} error={due.error ?? deadline.error} rows={rows}>
      {groups.overdue.length === 0 ? null : <DaySection title={t('overdue')} tasks={groups.overdue} rows={rows} />}
      {groups.today.length === 0 ? null : <DaySection title={dayHeading(today, today, locale)} tasks={groups.today} rows={rows} />}
      {empty ? (
        <EmptyState icon={CalendarCheck2} action={<UpcomingLink to="/app/upcoming" variant="text">{t('openUpcoming')}</UpcomingLink>}>
          {t('todayEmpty')}
        </EmptyState>
      ) : null}
      <QuickAdd defaultDue={t('quickAddTodayToken')} />
    </DayPage>
  );
};

export const UpcomingPage = () => {
  const { t, locale } = useI18n();
  const now = useNow();
  const today = localDate(now);
  const agenda = useQuery(actions.tasksByDay({ dueFrom: today, dueTo: shiftDay(today, UPCOMING_DAYS - 1), open: 'true' }));
  const rows = useTaskRows(now, renderEpicLink);
  const days = groupAgenda(agenda.data?.items ?? [], today, UPCOMING_DAYS);
  const empty = agenda.data !== undefined && agenda.data.items.length === 0;
  useTaskListRows('list', days.flatMap(({ tasks }) => tasks.map((task) => ({ id: task.id, ref: task.ref }))));
  return (
    <DayPage title={t('upcoming')} pending={agenda.isPending} error={agenda.error} rows={rows}>
      {empty ? <EmptyState icon={CalendarRange}>{t('upcomingEmpty')}</EmptyState> : null}
      {agenda.data === undefined || empty ? null : days.map(({ day, tasks }) => (
        <DaySection key={day} title={dayHeading(day, today, locale)} tasks={tasks} rows={rows} />
      ))}
      <QuickAdd />
    </DayPage>
  );
};

export const InboxPage = () => {
  const { t } = useI18n();
  const projects = useQuery(actions.projects);
  const inbox = projects.data?.items.find((project) => project.isInbox);
  if (inbox === undefined) {
    return (
      <PageColumn title={t('inbox')}>
        {projects.isPending ? <LoadingLine>{t('loadingProjects')}</LoadingLine> : null}
        {projects.isError ? <Alert>{t(errorMessage(projects.error))}</Alert> : null}
      </PageColumn>
    );
  }
  return <TasksPage key={inbox.id} projectId={inbox.id} heading={t('inbox')} empty={{ icon: Inbox, text: t('inboxEmpty') }} renderEpic={renderEpicLink} />;
};
