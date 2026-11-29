import { useState } from 'react';
import { Alert, Button, Dialog, DialogActions, DialogContent, DialogTitle, InputBase, Typography } from '@mui/material';
import { styled } from '@mui/material/styles';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { createLink, useNavigate } from '@tanstack/react-router';
import { ChevronRight, Trash2 } from 'lucide-react';
import { z } from 'zod';

import { ApiError, type EpicIntent } from '@taskoid/client';
import type { EpicUpdateInput, taskListItemSchema } from '@taskoid/contract';

import { actions } from '../../api.js';
import { DateField } from '../../components/ui/DateField.js';
import { EmptyState } from '../../components/ui/EmptyState.js';
import { EpicProgress } from '../../components/ui/EpicProgress.js';
import { HuePicker } from '../../components/ui/HuePicker.js';
import { InlineAdd } from '../../components/ui/InlineAdd.js';
import { LoadingLine } from '../../components/ui/LoadingLine.js';
import { Section, SectionHeader } from '../../components/ui/SectionHeader.js';
import type { TaskState } from '../../components/ui/TaskCheckbox.js';
import { ProjectTag, TaskMeta } from '../../components/ui/TaskMeta.js';
import { TaskList, TaskRow } from '../../components/ui/TaskRow.js';
import { errorMessage } from '../../i18n/errors.js';
import { useI18n } from '../../i18n/locale.js';
import { isOpenEpic } from '../../lib/epic.js';
import { tk } from '../../theme/taskoid-theme.js';
import { deletedEpicStore } from './deleted-epic.js';
import { EpicDiamond, OwnerBadge, StatePill, type EpicItem } from './parts.js';

type TaskItem = z.output<typeof taskListItemSchema>;
type CloseIntent = 'complete' | 'cancel';

const CATEGORIES = ['started', 'unstarted', 'backlog', 'completed', 'cancelled'] as const;

const openTasksConflict = z.object({ reason: z.literal('open_epic_tasks'), openCount: z.number().int().nonnegative() });

const openTasksOf = (error: unknown): number | null => {
  if (!(error instanceof ApiError) || error.code !== 'conflict') return null;
  const details = openTasksConflict.safeParse(error.details);
  return details.success ? details.data.openCount : null;
};

const Column = styled('div')(({ theme }) => ({
  maxWidth: 800,
  margin: '0 auto',
  padding: '4px 40px 96px',
  [theme.breakpoints.down('md')]: { padding: '0 16px 120px' },
}));

const CrumbAnchor = styled('a')(({ theme }) => ({
  display: 'inline-flex',
  alignItems: 'center',
  gap: 4,
  marginTop: 12,
  padding: '2px 6px',
  marginLeft: -6,
  borderRadius: 6,
  ...theme.typography.body2,
  color: tk(theme).text.secondary,
  textDecoration: 'none',
  '&:hover': { backgroundColor: tk(theme).bg.hover, color: tk(theme).text.primary },
  '& .taskoid-crumb-ref': { color: tk(theme).text.tertiary, fontVariantNumeric: 'tabular-nums' },
}));

const Crumb = createLink(CrumbAnchor);

const TitleRow = styled('div')({
  display: 'flex',
  alignItems: 'center',
  flexWrap: 'wrap',
  gap: 10,
  margin: '8px 0 4px',
});

const NameInput = styled(InputBase)(({ theme }) => ({
  flex: '0 1 auto',
  minWidth: 0,
  maxWidth: '100%',
  ...theme.typography.h1,
  '& input': { padding: '2px 6px', margin: '0 -6px', borderRadius: 6, fieldSizing: 'content', minWidth: 120, maxWidth: '100%' },
  '& input:hover': { backgroundColor: tk(theme).bg.hover },
  '& input:focus': { backgroundColor: 'transparent', boxShadow: `inset 0 0 0 1px ${tk(theme).borderStrong}` },
}));

const ActionsRow = styled('div')({ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 6, margin: '6px 0 18px' });

const Grid = styled('dl')(({ theme }) => ({
  display: 'grid',
  gridTemplateColumns: '112px minmax(0, 1fr)',
  alignItems: 'center',
  rowGap: 6,
  columnGap: 12,
  margin: '0 0 20px',
  '& dt': { ...theme.typography.body2, color: tk(theme).text.tertiary },
  '& dd': { margin: 0, minHeight: 32, display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 8, minWidth: 0 },
  [theme.breakpoints.down('sm')]: { gridTemplateColumns: '84px minmax(0, 1fr)' },
}));

const Description = styled(InputBase)(({ theme }) => ({
  width: '100%',
  marginBottom: 20,
  ...theme.typography.body1,
  lineHeight: '22px',
  color: tk(theme).text.secondary,
  '& textarea': { padding: '6px 8px', margin: '0 -8px', borderRadius: 6 },
  '& textarea:hover': { backgroundColor: tk(theme).bg.hover },
  '& textarea:focus': { backgroundColor: 'transparent', boxShadow: `inset 0 0 0 1px ${tk(theme).borderStrong}` },
}));

const Muted = styled('span')(({ theme }) => ({ ...theme.typography.body2, color: tk(theme).text.disabled }));

const stateOf = (task: TaskItem): TaskState =>
  task.statusCategory === 'completed' || task.statusCategory === 'cancelled' ? task.statusCategory : 'open';

const useEpicWrites = () => {
  const queryClient = useQueryClient();
  const refresh = () => {
    for (const filter of actions.epicWriteInvalidates()) void queryClient.invalidateQueries(filter);
  };
  return {
    refresh,
    update: useMutation({ ...actions.updateEpic, onSettled: refresh }),
    transition: useMutation({ ...actions.transitionEpic, onSettled: refresh }),
    remove: useMutation({ ...actions.deleteEpic }),
    complete: useMutation({ ...actions.completeTask, onSettled: refresh }),
    reopen: useMutation({ ...actions.reopenTask, onSettled: refresh }),
    addTask: useMutation({ ...actions.addTask, onSettled: refresh }),
  };
};

const CloseDialog = ({ intent, name, openCount, pending, onClose, onPick }: {
  intent: CloseIntent;
  name: string;
  openCount: number;
  pending: boolean;
  onClose: () => void;
  onPick: (openTasks: 'keep' | 'detach') => void;
}) => {
  const { t, f } = useI18n();
  return (
    <Dialog open onClose={onClose} aria-labelledby="close-epic-title" maxWidth="xs" fullWidth>
      <DialogTitle id="close-epic-title">{f.closeEpicTitle(intent, name)}</DialogTitle>
      <DialogContent>
        <Typography variant="body1">{f.openTasksQuestion(openCount)}</Typography>
        <Typography variant="body2" sx={{ mt: 1 }}>{t('openTasksHint')}</Typography>
      </DialogContent>
      <DialogActions>
        <Button variant="text" onClick={onClose}>{t('cancel')}</Button>
        <Button variant="outlined" disabled={pending} onClick={() => onPick('detach')}>{t('detachOpenTasks')}</Button>
        <Button variant="contained" disabled={pending} onClick={() => onPick('keep')}>{t('keepOpenTasks')}</Button>
      </DialogActions>
    </Dialog>
  );
};

const LinkedTasks = ({ epic, writes }: { epic: EpicItem; writes: ReturnType<typeof useEpicWrites> }) => {
  const { t } = useI18n();
  const tasks = useQuery(actions.epicTasks(epic.id));
  const projects = useQuery(actions.projects);
  const projectById = new Map((projects.data?.items ?? []).map((project) => [project.id, project]));
  const roots = (tasks.data?.items ?? []).filter((task) => task.parentId === null || task.parentId === undefined);
  const sections = CATEGORIES.map((category) => ({ category, tasks: roots.filter((task) => task.statusCategory === category) }))
    .filter((section) => section.tasks.length > 0);
  const writeError = writes.complete.error ?? writes.reopen.error ?? writes.addTask.error;

  return (
    <>
      {tasks.isPending ? <LoadingLine>{t('loadingTasks')}</LoadingLine> : null}
      {tasks.isError ? <Alert>{t(errorMessage(tasks.error))}</Alert> : null}
      {writeError ? <Alert>{t(errorMessage(writeError))}</Alert> : null}
      {tasks.data && roots.length === 0 ? <Muted>{t('noLinkedTasks')}</Muted> : null}
      {sections.map((section) => (
        <Section key={section.category}>
          <SectionHeader title={t(section.category)} count={section.tasks.length} />
          <TaskList>
            {section.tasks.map((task) => {
              const project = projectById.get(task.projectId);
              return (
                <TaskRow
                  key={task.id}
                  title={task.title}
                  priority={task.priority}
                  state={stateOf(task)}
                  taskRef={task.ref}
                  meta={project === undefined ? null : <TaskMeta><ProjectTag name={project.name} color={project.color} /></TaskMeta>}
                  {...(task.statusCategory === 'cancelled' ? {} : {
                    onToggle: (completed: boolean) => (completed ? writes.complete : writes.reopen).mutate({ taskId: task.id }),
                  })}
                />
              );
            })}
          </TaskList>
        </Section>
      ))}
      {isOpenEpic(epic.state) ? (
        <InlineAdd
          actionLabel={t('addTaskToEpic')}
          inputLabel={t('newTaskTitle')}
          placeholder={t('taskName')}
          pending={writes.addTask.isPending}
          onSubmit={(title, reset) => writes.addTask.mutate({ title, epicId: epic.id }, { onSuccess: reset })}
        />
      ) : null}
    </>
  );
};

const EpicView = ({ epic }: { epic: EpicItem }) => {
  const { t } = useI18n();
  const navigate = useNavigate();
  const writes = useEpicWrites();
  const [name, setName] = useState(epic.name);
  const [description, setDescription] = useState(epic.description);
  const [closing, setClosing] = useState<{ intent: CloseIntent; openCount: number } | null>(null);

  const save = (input: EpicUpdateInput) => writes.update.mutate({ id: epic.id, version: epic.version, input });
  const run = (intent: EpicIntent, openTasks?: 'keep' | 'detach') =>
    writes.transition.mutate(
      { id: epic.id, version: epic.version, intent, ...(openTasks === undefined ? {} : { openTasks }) },
      {
        onSuccess: () => setClosing(null),
        onError: (error) => {
          const openCount = openTasksOf(error);
          if (openCount !== null && (intent === 'complete' || intent === 'cancel')) setClosing({ intent, openCount });
        },
      },
    );
  const remove = () =>
    writes.remove.mutate({ id: epic.id, version: epic.version }, {
      onSuccess: () => {
        deletedEpicStore.show({ id: epic.id, name: epic.name });
        void navigate({ to: '/app/epics' }).then(writes.refresh);
      },
    });

  const transitionError = writes.transition.error !== null && openTasksOf(writes.transition.error) === null ? writes.transition.error : null;
  const error = writes.update.error ?? transitionError ?? writes.remove.error;
  const pending = writes.transition.isPending || writes.remove.isPending;
  const open = isOpenEpic(epic.state);

  return (
    <Column>
      <Crumb to="/app/epics">
        {t('epics')}
        <ChevronRight size={14} strokeWidth={1.8} aria-hidden />
        <span className="taskoid-crumb-ref">{epic.ref}</span>
      </Crumb>
      <TitleRow>
        <EpicDiamond color={epic.color} size={12} />
        <NameInput
          value={name}
          inputProps={{ 'aria-label': t('epicName'), maxLength: 120 }}
          onChange={(event) => setName(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter' && event.target instanceof HTMLInputElement) event.target.blur();
            if (event.key === 'Escape') setName(epic.name);
          }}
          onBlur={() => {
            const next = name.trim();
            if (next === '') setName(epic.name);
            else if (next !== epic.name) save({ name: next });
          }}
        />
        <StatePill state={epic.state} />
      </TitleRow>
      <ActionsRow>
        {epic.state === 'planned' ? <Button variant="contained" disabled={pending} onClick={() => run('start')}>{t('startEpic')}</Button> : null}
        {open ? <Button variant={epic.state === 'active' ? 'contained' : 'outlined'} disabled={pending} onClick={() => run('complete')}>{t('completeEpic')}</Button> : null}
        {open ? <Button variant="text" disabled={pending} onClick={() => run('cancel')}>{t('cancelEpic')}</Button> : null}
        {open ? null : <Button variant="outlined" disabled={pending} onClick={() => run('reopen')}>{t('reopenEpic')}</Button>}
        <Button variant="text" disabled={pending} onClick={remove} startIcon={<Trash2 size={15} strokeWidth={1.8} aria-hidden />}>
          {t('deleteEpic')}
        </Button>
      </ActionsRow>
      {error ? <Alert sx={{ mb: 2 }}>{t(errorMessage(error))}</Alert> : null}
      <Grid>
        <dt>{t('epicProgress')}</dt>
        <dd><EpicProgress progress={epic.progress} color={epic.color} size="full" /></dd>
        <dt>{t('epicDates')}</dt>
        <dd>
          <DateField label={t('epicStartOn')} value={epic.startOn} max={epic.targetOn ?? undefined} onChange={(startOn) => save({ startOn })} />
          <DateField label={t('epicTargetOn')} value={epic.targetOn} min={epic.startOn ?? undefined} onChange={(targetOn) => save({ targetOn })} />
        </dd>
        <dt>{t('epicColor')}</dt>
        <dd><HuePicker label={t('epicColor')} value={epic.color} onChange={(color) => save({ color })} /></dd>
        {epic.ownerActorId === null ? null : (
          <>
            <dt>{t('epicOwner')}</dt>
            <dd><OwnerBadge ownerActorId={epic.ownerActorId} withName /></dd>
          </>
        )}
      </Grid>
      <Description
        multiline
        value={description}
        placeholder={t('epicDescriptionPlaceholder')}
        inputProps={{ 'aria-label': t('epicDescription') }}
        onChange={(event) => setDescription(event.target.value)}
        onBlur={() => {
          if (description !== epic.description) save({ description });
        }}
      />
      <LinkedTasks epic={epic} writes={writes} />
      {closing === null ? null : (
        <CloseDialog
          intent={closing.intent}
          name={epic.name}
          openCount={closing.openCount}
          pending={writes.transition.isPending}
          onClose={() => setClosing(null)}
          onPick={(openTasks) => run(closing.intent, openTasks)}
        />
      )}
    </Column>
  );
};

export const EpicPage = ({ epicRef }: { epicRef: string }) => {
  const { t } = useI18n();
  const epic = useQuery(actions.epic(epicRef));
  if (epic.isPending) return <Column><LoadingLine>{t('loadingEpic')}</LoadingLine></Column>;
  if (epic.isError) {
    const missing = epic.error instanceof ApiError && epic.error.code === 'not_found';
    return (
      <Column>
        {missing ? <EmptyState icon={Trash2}>{t('epicName404')}</EmptyState> : <Alert>{t(errorMessage(epic.error))}</Alert>}
      </Column>
    );
  }
  return <EpicView key={`${epic.data.id}:${epic.data.version}`} epic={epic.data} />;
};
