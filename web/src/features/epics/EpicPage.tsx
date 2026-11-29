import { useRef, useState } from 'react';
import { Alert, Button, Dialog, DialogActions, DialogContent, DialogTitle, InputBase, Typography } from '@mui/material';
import { styled } from '@mui/material/styles';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { createLink, useNavigate } from '@tanstack/react-router';
import { ChevronRight, Trash2 } from 'lucide-react';
import { z } from 'zod';

import { ApiError, type EpicIntent } from '@taskoid/client';
import type { taskListItemSchema } from '@taskoid/contract';

import { actions } from '../../api.js';
import { DateField } from '../../components/ui/DateField.js';
import { EmptyState } from '../../components/ui/EmptyState.js';
import { EpicProgress } from '../../components/ui/EpicProgress.js';
import { HuePicker } from '../../components/ui/HuePicker.js';
import { InlineAdd } from '../../components/ui/InlineAdd.js';
import { LoadingLine } from '../../components/ui/LoadingLine.js';
import { Section, SectionHeader } from '../../components/ui/SectionHeader.js';
import { SelectField } from '../../components/ui/SelectField.js';
import type { TaskState } from '../../components/ui/TaskCheckbox.js';
import { ProjectTag, TaskMeta } from '../../components/ui/TaskMeta.js';
import { TaskList, TaskRow } from '../../components/ui/TaskRow.js';
import { errorMessage } from '../../i18n/errors.js';
import { useI18n } from '../../i18n/locale.js';
import { isOpenEpic } from '../../lib/epic.js';
import { tk } from '../../theme/taskoid-theme.js';
import { send } from './index.web.js';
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

type EpicFields = Partial<Pick<EpicItem, 'name' | 'description' | 'color' | 'startOn' | 'targetOn'>>;

const useTaskWrites = () => {
  const queryClient = useQueryClient();
  const refresh = () => {
    for (const filter of actions.taskWriteInvalidates()) void queryClient.invalidateQueries(filter);
  };
  return {
    complete: useMutation({ ...actions.completeTask, onSettled: refresh }),
    reopen: useMutation({ ...actions.reopenTask, onSettled: refresh }),
    addTask: useMutation({ ...actions.addTask, onSettled: refresh }),
  };
};

type EpicField = keyof EpicFields;
type FailureScope = EpicField | 'state';
type Failure = { id: number; scopes: readonly FailureScope[]; error: unknown };

const EPIC_FIELDS = ['name', 'description', 'color', 'startOn', 'targetOn'] as const satisfies readonly EpicField[];

const fieldsIn = (fields: EpicFields): EpicField[] => EPIC_FIELDS.filter((key) => key in fields);
const outside = (scopes: readonly FailureScope[]) => (failure: Failure) => !failure.scopes.some((scope) => scopes.includes(scope));

const useEpicWrites = (server: EpicItem) => {
  const queryClient = useQueryClient();
  const ownWrites = useRef(new Map<number, number>());
  const editBases = useRef(new Map<EpicField, number>());
  const overlayBases = useRef(new Map<EpicField, number>());
  const tail = useRef<Promise<unknown>>(Promise.resolve());
  const queued = useRef(0);
  const failureIds = useRef(0);
  const [overlay, setOverlay] = useState<EpicFields>({});
  const [written, setWritten] = useState<EpicItem | null>(null);
  const [failures, setFailures] = useState<readonly Failure[]>([]);
  const settled = written !== null && written.version > server.version ? written : server;

  const refresh = () =>
    Promise.all(actions.epicWriteInvalidates().map((filter) => queryClient.invalidateQueries(filter))).finally(() => {
      if (queued.current > 0) return;
      overlayBases.current.clear();
      setOverlay({});
    });
  const learn = (data: { epic: EpicItem } | { result: { epic: EpicItem } }, variables: { version: number }) => {
    const epic = 'result' in data ? data.result.epic : data.epic;
    ownWrites.current.set(variables.version, epic.version);
    setWritten((current) => (current === null || epic.version > current.version ? epic : current));
  };
  const throughOwnWrites = (base: number) => {
    let current = base;
    for (let next = ownWrites.current.get(current); next !== undefined; next = ownWrites.current.get(current)) current = next;
    return current;
  };
  const enqueue = (scopes: readonly FailureScope[], step: (ifMatch: number) => Promise<unknown>, base = settled.version) => {
    queued.current += 1;
    setFailures((current) => current.filter(outside(scopes)));
    tail.current = tail.current
      .then(() => step(throughOwnWrites(base)))
      .then(
        () => setFailures((current) => current.filter(outside(scopes))),
        (error: unknown) => {
          if (openTasksOf(error) !== null) return;
          failureIds.current += 1;
          const failure = { id: failureIds.current, scopes, error };
          setFailures((current) => [...current.filter(outside(scopes)), failure]);
        },
      )
      .finally(() => {
        queued.current -= 1;
        if (queued.current === 0) void refresh();
      });
  };
  const shownBase = (field: EpicField) => overlayBases.current.get(field) ?? settled.version;
  const takeBase = (fields: readonly EpicField[]) => {
    const bases = fields.map((field) => {
      const base = editBases.current.get(field) ?? shownBase(field);
      editBases.current.delete(field);
      return base;
    });
    return Math.min(settled.version, ...bases);
  };

  const update = useMutation({ ...actions.updateEpic, onSuccess: learn });
  const transition = useMutation({ ...actions.transitionEpic, onSuccess: learn });
  const deletion = useMutation({ ...actions.deleteEpic });

  return {
    shown: { ...settled, ...overlay },
    pending: transition.isPending || deletion.isPending,
    failures,
    dismissFailure: (id: number) => setFailures((current) => current.filter((failure) => failure.id !== id)),
    edit: (field: EpicField) => {
      editBases.current.set(field, shownBase(field));
    },
    discard: (field: EpicField) => {
      editBases.current.delete(field);
    },
    save: (fields: EpicFields) => {
      const keys = fieldsIn(fields);
      const base = takeBase(keys);
      for (const key of keys) overlayBases.current.set(key, base);
      setOverlay((current) => ({ ...current, ...fields }));
      enqueue(keys, (ifMatch) => update.mutateAsync({ id: server.id, version: ifMatch, input: fields }), base);
    },
    run: (intent: EpicIntent, openTasks: 'keep' | 'detach' | undefined, options: { onSuccess: () => void; onError: (error: unknown) => void }) =>
      enqueue(['state'], (ifMatch) => transition.mutateAsync(
        { id: server.id, version: ifMatch, intent, ...(openTasks === undefined ? {} : { openTasks }) },
        options,
      )),
    deleteEpic: (afterDelete: () => Promise<unknown>) =>
      enqueue(['state'], async (ifMatch) => {
        await deletion.mutateAsync({ id: server.id, version: ifMatch });
        await afterDelete();
      }),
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

const mostCommon = (values: readonly string[]): string | undefined => {
  const counts = new Map<string, number>();
  for (const value of values) counts.set(value, (counts.get(value) ?? 0) + 1);
  let best: string | undefined;
  for (const [value, count] of counts) if (best === undefined || count > (counts.get(best) ?? 0)) best = value;
  return best;
};

const LinkedTasks = ({ epic }: { epic: EpicItem }) => {
  const { t } = useI18n();
  const writes = useTaskWrites();
  const tasks = useQuery(actions.epicTasks(epic.id));
  const projects = useQuery(actions.projects);
  const [pickedProjectId, setPickedProjectId] = useState<string | null>(null);
  const projectById = new Map((projects.data?.items ?? []).map((project) => [project.id, project]));
  const roots = (tasks.data?.items ?? []).filter((task) => task.parentId === null || task.parentId === undefined);
  const sections = CATEGORIES.map((category) => ({ category, tasks: roots.filter((task) => task.statusCategory === category) }))
    .filter((section) => section.tasks.length > 0);
  const writeError = writes.complete.error ?? writes.reopen.error ?? writes.addTask.error;
  const projectOptions = (projects.data?.items ?? []).filter((project) => project.archivedAt === null);
  const defaultProjectId = mostCommon(roots.map((task) => task.projectId).filter((id) => projectOptions.some((project) => project.id === id)))
    ?? projectOptions.find((project) => project.isInbox)?.id
    ?? projectOptions[0]?.id;
  const canAdd = isOpenEpic(epic.state);
  const projectId = pickedProjectId !== null && projectOptions.some((project) => project.id === pickedProjectId) ? pickedProjectId : defaultProjectId;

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
      {canAdd && projects.isPending ? <LoadingLine>{t('loadingProjects')}</LoadingLine> : null}
      {canAdd && projects.isError && projects.data === undefined ? <Alert>{t(errorMessage(projects.error))}</Alert> : null}
      {canAdd && projectId !== undefined ? (
        <InlineAdd
          actionLabel={t('addTaskToEpic')}
          inputLabel={t('newTaskTitle')}
          placeholder={t('taskName')}
          pending={writes.addTask.isPending}
          extra={
            <SelectField
              label={t('taskProject')}
              value={projectId}
              options={projectOptions.map((project) => ({ value: project.id, label: project.name }))}
              onChange={setPickedProjectId}
            />
          }
          onSubmit={(title, reset) => writes.addTask.mutate({ title, epicId: epic.id, projectId }, { onSuccess: reset })}
        />
      ) : null}
    </>
  );
};

const EpicView = ({ epic: server }: { epic: EpicItem }) => {
  const { t } = useI18n();
  const navigate = useNavigate();
  const writes = useEpicWrites(server);
  const epic = writes.shown;
  const [nameDraft, setNameDraft] = useState<string | null>(null);
  const [descriptionDraft, setDescriptionDraft] = useState<string | null>(null);
  const [closing, setClosing] = useState<{ intent: CloseIntent; openCount: number } | null>(null);

  const run = (intent: EpicIntent, openTasks?: 'keep' | 'detach') =>
    writes.run(intent, openTasks, {
      onSuccess: () => setClosing(null),
      onError: (error) => {
        const openCount = openTasksOf(error);
        if (openCount !== null && (intent === 'complete' || intent === 'cancel')) setClosing({ intent, openCount });
      },
    });
  const remove = () =>
    writes.deleteEpic(() => {
      send({ type: 'epicRemoveSucceeded', id: epic.id, name: epic.name, at: Date.now() });
      return navigate({ to: '/app/epics' });
    });

  const { pending } = writes;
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
          value={nameDraft ?? epic.name}
          inputProps={{ 'aria-label': t('epicName'), maxLength: 120 }}
          onChange={(event) => {
            if (nameDraft === null) writes.edit('name');
            setNameDraft(event.target.value);
          }}
          onKeyDown={(event) => {
            if (event.key === 'Enter' && event.target instanceof HTMLInputElement) event.target.blur();
            if (event.key === 'Escape') {
              setNameDraft(null);
              writes.discard('name');
            }
          }}
          onBlur={() => {
            const next = nameDraft?.trim() ?? '';
            setNameDraft(null);
            if (next !== '' && next !== epic.name) writes.save({ name: next });
            else writes.discard('name');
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
      {writes.failures.map((failure) => (
        <Alert key={failure.id} sx={{ mb: 2 }} closeText={t('dismiss')} onClose={() => writes.dismissFailure(failure.id)}>
          {t(errorMessage(failure.error))}
        </Alert>
      ))}
      <Grid>
        <dt>{t('epicProgress')}</dt>
        <dd><EpicProgress progress={epic.progress} color={epic.color} size="full" /></dd>
        <dt>{t('epicDates')}</dt>
        <dd>
          <DateField
            label={t('epicStartOn')}
            value={epic.startOn}
            max={epic.targetOn ?? undefined}
            onEditStart={() => writes.edit('startOn')}
            onCommit={(startOn) => writes.save({ startOn })}
          />
          <DateField
            label={t('epicTargetOn')}
            value={epic.targetOn}
            min={epic.startOn ?? undefined}
            onEditStart={() => writes.edit('targetOn')}
            onCommit={(targetOn) => writes.save({ targetOn })}
          />
        </dd>
        <dt>{t('epicColor')}</dt>
        <dd><HuePicker label={t('epicColor')} value={epic.color} onChange={(color) => writes.save({ color })} /></dd>
        {epic.ownerActorId === null ? null : (
          <>
            <dt>{t('epicOwner')}</dt>
            <dd><OwnerBadge ownerActorId={epic.ownerActorId} withName /></dd>
          </>
        )}
      </Grid>
      <Description
        multiline
        value={descriptionDraft ?? epic.description}
        placeholder={t('epicDescriptionPlaceholder')}
        inputProps={{ 'aria-label': t('epicDescription') }}
        onChange={(event) => {
          if (descriptionDraft === null) writes.edit('description');
          setDescriptionDraft(event.target.value);
        }}
        onBlur={() => {
          setDescriptionDraft(null);
          if (descriptionDraft !== null && descriptionDraft !== epic.description) writes.save({ description: descriptionDraft });
          else writes.discard('description');
        }}
      />
      <LinkedTasks epic={epic} />
      {closing === null ? null : (
        <CloseDialog
          intent={closing.intent}
          name={epic.name}
          openCount={closing.openCount}
          pending={pending}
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
  const missing = epic.error instanceof ApiError && epic.error.code === 'not_found';
  if (epic.data !== undefined && !missing) return <EpicView key={epic.data.id} epic={epic.data} />;
  return (
    <Column>
      {missing ? <EmptyState icon={Trash2}>{t('epicName404')}</EmptyState> : <Alert>{t(errorMessage(epic.error))}</Alert>}
    </Column>
  );
};
