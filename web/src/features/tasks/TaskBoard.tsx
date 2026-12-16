import { useEffect, useId, useRef, useState, useSyncExternalStore, type KeyboardEvent, type MouseEvent, type PointerEvent, type ReactNode } from 'react';
import { Alert, IconButton, InputBase, Snackbar, Button } from '@mui/material';
import { styled } from '@mui/material/styles';
import { useQueries, useQuery, useQueryClient } from '@tanstack/react-query';
import { ChevronsRight, ListTodo, Search, X } from 'lucide-react';

import { actions } from '../../api.js';
import { BoardCanvas, BoardCard, BoardColumn, BoardColumns, BoardRail, DragLayer, DropSlot, StatusDot, SubtaskProgress } from '../../components/ui/BoardCard.js';
import { EmptyState } from '../../components/ui/EmptyState.js';
import { LoadingLine } from '../../components/ui/LoadingLine.js';
import { useTaskListRows } from '../../components/ui/shortcut-context.js';
import { useTaskInspector } from '../../components/ui/task-inspector-context.js';
import { LabelMeta, SrOnly } from '../../components/ui/TaskMeta.js';
import { opensFrom } from '../../components/ui/TaskRow.js';
import { useMinuteClock } from '../../components/ui/useMinuteClock.js';
import { errorMessage } from '../../i18n/errors.js';
import { useI18n } from '../../i18n/locale.js';
import { cardShadow, tk } from '../../theme/taskoid-theme.js';
import {
  applyMoves, boardColumns, boardSelectors, canDropOn, isLiveStatus, placementAt, restorePosition, send, slotOf, subscribe, targetStatusId, UNDO_WINDOW_MS,
  type BoardColumn as Column, type BoardStatus,
} from './index.web.js';
import { stateOf, taskMeta, useTaskRows, type EpicSummary, type TaskItem } from './task-rows.js';
import { useBoardDrag, type DragColumn } from './useBoardDrag.js';

type Card = TaskItem & { readonly saving: boolean };

const FilterRow = styled('div')(({ theme }) => ({
  display: 'flex',
  alignItems: 'center',
  gap: 6,
  paddingBottom: 14,
  '& .taskoid-board-count': { marginLeft: 'auto', ...theme.typography.caption, color: tk(theme).text.tertiary, fontVariantNumeric: 'tabular-nums', whiteSpace: 'nowrap' },
}));

const FilterField = styled('label')(({ theme }) => ({
  display: 'flex',
  alignItems: 'center',
  gap: 8,
  width: 340,
  maxWidth: '100%',
  height: 28,
  padding: '0 10px',
  borderRadius: 9,
  minWidth: 0,
  backgroundColor: tk(theme).bg.input,
  boxShadow: cardShadow(theme),
  color: tk(theme).text.tertiary,
  '&:focus-within': { boxShadow: `inset 0 0 0 2px ${tk(theme).accent}` },
  '& input': { padding: 0, fontSize: '13px' },
}));

const RECENT_POLICY_DAYS = 7;
const CLICK_SLOP = 4;

interface TaskBoardProps {
  projectId?: string | undefined;
  epicId?: string | undefined;
  renderEpic: (epic: EpicSummary) => ReactNode;
}

const useStatuses = (projectId: string | undefined, items: readonly TaskItem[]) => {
  const project = useQuery({ ...actions.projectStatuses(projectId ?? ''), enabled: projectId !== undefined });
  const crossIds = projectId === undefined ? [...new Set(items.map((task) => task.projectId))] : [];
  const cross = useQueries(actions.statusesOfProjects(crossIds));
  const all: BoardStatus[] = projectId === undefined ? cross.flatMap((query) => query.data?.items ?? []) : project.data?.items ?? [];
  return { columns: projectId === undefined ? null : project.data?.items ?? undefined, all, error: project.error };
};

export const TaskBoard = ({ projectId, epicId, renderEpic }: TaskBoardProps) => {
  const { t, f } = useI18n();
  const queryClient = useQueryClient();
  const hintId = useId();
  const boardRef = useRef<HTMLDivElement | null>(null);
  const tasks = useQuery(actions.boardTasks(projectId));
  const labels = useQuery(actions.labels);
  const overlay = useSyncExternalStore(subscribe, boardSelectors.snapshot);
  const [filter, setFilter] = useState('');
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(new Set());
  const [announcement, setAnnouncement] = useState('');
  const [focus, setFocus] = useState<{ readonly taskId: string; readonly key: string } | null>(null);
  const [clock, setClock] = useState(() => Date.now());
  const now = useMinuteClock(tasks.dataUpdatedAt);
  const rows = useTaskRows(now, renderEpic);
  const inEpic = (task: TaskItem) => epicId === undefined || task.epicId === epicId;
  const items = (tasks.data?.items ?? []).filter(inEpic);
  const statuses = useStatuses(projectId, items);

  useEffect(() => {
    if (overlay.committedRev === 0 && overlay.failureRev === 0) return;
    for (const scope of actions.taskWriteInvalidates()) void queryClient.invalidateQueries(scope);
  }, [overlay.committedRev, overlay.failureRev, queryClient]);

  const offer = boardSelectors.undoOffer(clock);
  const undoAt = overlay.undo?.at ?? null;
  useEffect(() => {
    setClock(Date.now());
    if (undoAt === null) return;
    const timer = setTimeout(() => setClock(Date.now()), Math.max(0, undoAt + UNDO_WINDOW_MS - Date.now()));
    return () => clearTimeout(timer);
  }, [undoAt]);

  const everyTask = applyMoves(overlay, tasks.data?.items ?? []);
  const moved: Card[] = everyTask.filter(inEpic);
  const needle = filter.trim().toLocaleLowerCase();
  const matches = (task: TaskItem) => needle === '' || task.title.toLocaleLowerCase().includes(needle) || task.ref.toLocaleLowerCase().includes(needle);
  const columns = statuses.columns === undefined ? null : boardColumns({ statuses: statuses.columns, tasks: everyTask, scope: inEpic, matches, now: now.getTime(), recentDays: RECENT_POLICY_DAYS });
  const byId = new Map(moved.map((task) => [task.id, task]));
  const labelById = new Map((labels.data?.items ?? []).map((label) => [label.id, label]));
  const subtasks = new Map<string, { done: number; total: number }>();
  for (const task of moved) {
    if (task.parentId == null || task.statusCategory === 'cancelled') continue;
    const entry = subtasks.get(task.parentId) ?? { done: 0, total: 0 };
    subtasks.set(task.parentId, { done: entry.done + (task.statusCategory === 'completed' ? 1 : 0), total: entry.total + 1 });
  }

  const columnName = (column: Column<Card>) => column.name ?? t(column.category);
  const columnOf = (key: string) => columns?.find((column) => column.key === key);
  const legalFor = (task: Card, column: Column<Card>) => canDropOn(column, task, statuses.all);

  const drag = useBoardDrag({
    boardRef,
    columnsFor: (taskId): DragColumn[] => {
      const task = byId.get(taskId);
      return (columns ?? []).map((column) => ({
        key: column.key,
        size: column.cards.filter((card) => card.id !== taskId).length,
        legal: task !== undefined && legalFor(task, column),
      }));
    },
    originOf: (taskId) => {
      const task = byId.get(taskId);
      const column = columns?.find((candidate) => candidate.cards.some((card) => card.id === taskId));
      return task === undefined || task.saving || column === undefined ? null : { key: column.key, slot: slotOf(column.cards, taskId) };
    },
    onDrop: (taskId, target) => {
      const task = byId.get(taskId);
      const to = columnOf(target.key);
      const statusId = task === undefined || to === undefined ? null : targetStatusId(to, task, statuses.all);
      if (task === undefined || to === undefined || statusId === null) return;
      const placement = placementAt(to.cards, target.slot, task);
      send({
        type: 'cardMoved', taskId, title: task.title, columnName: columnName(to), version: task.version, at: Date.now(),
        from: isLiveStatus(task.statusId, statuses.all) ? { statusId: task.statusId, category: task.statusCategory, rank: task.rank, position: restorePosition(everyTask, task) } : null,
        to: { statusId, category: to.category, rank: placement.rank, position: placement.position },
      });
    },
    onAnnounce: ({ kind, mode, taskId, target, restoreFocus }) => {
      const title = byId.get(taskId)?.title ?? '';
      const column = columnOf(target.key);
      const name = column === undefined ? '' : columnName(column);
      const total = (column?.cards.filter((card) => card.id !== taskId).length ?? 0) + 1;
      const position = target.slot + 1;
      setAnnouncement(kind === 'lifted' ? f.cardPickedUp(title, name, position, total)
        : kind === 'moved' ? f.cardOver(name, position, total)
          : kind === 'dropped' ? f.cardDropped(title, name, position, total)
            : f.cardDropCancelled(title));
      if (mode !== 'keyboard') return;
      setFocus(restoreFocus ? { taskId, key: target.key } : null);
      if (!restoreFocus) return;
      if (kind === 'dropped' && column?.terminal === true) setExpanded((open) => new Set([...open, target.key]));
    },
  });

  const lifted = drag.drag;
  const inspector = useTaskInspector();
  const press = useRef<{ x: number; y: number; lifted: boolean } | null>(null);
  useEffect(() => {
    if (lifted !== null && press.current !== null) press.current = { ...press.current, lifted: true };
  }, [lifted]);
  useTaskListRows('board', (columns ?? [])
    .filter((column) => !column.terminal || expanded.has(column.key))
    .flatMap((column) => column.cards.map((card) => ({ id: card.id, ref: card.ref }))));
  const openCard = (task: Card, invoker: HTMLElement) => inspector?.open(task.ref, invoker);
  useEffect(() => {
    if (focus === null) return;
    const board = boardRef.current;
    const card = board?.querySelector<HTMLElement>(`[data-task-card="${focus.taskId}"]`) ?? board?.querySelector<HTMLElement>(`[data-rail][data-board-column="${focus.key}"]`);
    if (card !== null && card !== undefined && document.activeElement !== card) card.focus();
    if (lifted === null) setFocus(null);
  }, [focus, lifted]);

  const liftedTask = lifted === null ? undefined : byId.get(lifted.taskId);
  const visible = columns?.reduce((sum, column) => sum + column.visible, 0) ?? 0;
  const total = columns?.reduce((sum, column) => sum + column.inScope, 0) ?? 0;

  const renderCard = (task: Card, dragging: boolean, ghost = false) => {
    const view = rows.viewProps(task);
    const progress = subtasks.get(task.id);
    const labelChips = task.labelIds.flatMap((id) => {
      const label = labelById.get(id);
      return label === undefined ? [] : [<LabelMeta key={id} name={label.name} color={label.color} />];
    });
    return (
      <BoardCard
        key={task.id}
        title={task.title}
        priority={task.priority}
        state={stateOf(task)}
        taskRef={task.ref}
        {...(ghost ? {} : { shortcutId: task.id })}
        blocked={stateOf(task) === 'open' && (task.blocked || (task.openBlockerCount ?? 0) > 0)}
        meta={taskMeta({ task, now, epic: view.epic, renderEpic, labels: labelChips.length === 0 ? null : <>{labelChips}</> })}
        footer={<>
          {task.estimate === null ? null : <span>{f.estimateChip(task.estimate)}</span>}
          {progress === undefined || progress.total === 0 ? null : <SubtaskProgress done={progress.done} total={progress.total} />}
        </>}
        actions={ghost ? null : view.actions}
        {...(ghost || view.onToggle === undefined ? {} : { onToggle: view.onToggle })}
        dragging={dragging}
        selected={!ghost && inspector?.openRef === task.ref}
        draggable={!task.saving && !ghost}
        aria-busy={task.saving}
        {...(ghost ? { 'aria-hidden': true } : {
          tabIndex: 0,
          'data-task-card': task.id,
          'aria-roledescription': t('draggableCard'),
          'aria-describedby': hintId,
          onPointerDown: (event: PointerEvent<HTMLLIElement>) => {
            press.current = { x: event.clientX, y: event.clientY, lifted: false };
            drag.onPointerDown(task.id)(event);
          },
          onClick: (event: MouseEvent<HTMLLIElement>) => {
            const start = press.current;
            press.current = null;
            if (start === null || start.lifted || Math.hypot(event.clientX - start.x, event.clientY - start.y) > CLICK_SLOP || !opensFrom(event)) return;
            openCard(task, event.currentTarget);
          },
          onKeyDown: (event: KeyboardEvent<HTMLLIElement>) => {
            if (lifted === null && event.key === 'Enter' && event.target === event.currentTarget && inspector !== null) {
              event.preventDefault();
              openCard(task, event.currentTarget);
              return;
            }
            drag.onKeyDown(task.id)(event);
          },
        })}
      />
    );
  };

  const renderColumn = (column: Column<Card>) => {
    const dimmed = liftedTask !== undefined && !legalFor(liftedTask, column);
    const target = lifted !== null && lifted.target.key === column.key && !(lifted.target.key === lifted.origin.key && lifted.target.slot === lifted.origin.slot);
    const dot = <StatusDot category={column.category} hue={column.color} />;
    const keyboardHere = lifted?.mode === 'keyboard' && lifted.target.key === column.key;
    if (column.terminal && !expanded.has(column.key) && !keyboardHere) {
      return (
        <BoardRail key={column.key} columnKey={column.key} name={columnName(column)} count={column.visible} dot={dot} dimmed={dimmed} target={target}
          onExpand={() => setExpanded(new Set([...expanded, column.key]))} />
      );
    }
    const others = lifted === null ? column.cards : column.cards.filter((card) => card.id !== lifted.taskId);
    const slotHere = lifted !== null && lifted.target.key === column.key ? Math.min(lifted.target.slot, others.length) : null;
    const placeholder = slotHere === null || liftedTask === undefined ? null : lifted?.mode === 'keyboard'
      ? renderCard(liftedTask, true)
      : <DropSlot key="drop-slot" aria-hidden style={{ height: lifted?.height ?? 72 }} />;
    const children = placeholder === null || slotHere === null ? others.map((card) => renderCard(card, false)) : [
      ...others.slice(0, slotHere).map((card) => renderCard(card, false)),
      placeholder,
      ...others.slice(slotHere).map((card) => renderCard(card, false)),
    ];
    return (
      <BoardColumn
        key={column.key}
        columnKey={column.key}
        name={columnName(column)}
        count={column.visible}
        dot={dot}
        dimmed={dimmed}
        target={target}
        {...(column.wipLimit === null ? {} : { wip: { visible: column.visible, full: column.full, limit: column.wipLimit, overBy: column.overBy } })}
        {...(column.terminal ? {
          actions: (
            <IconButton size="small" aria-label={t('collapseColumn')} onClick={() => setExpanded(new Set([...expanded].filter((key) => key !== column.key)))}>
              <ChevronsRight size={16} strokeWidth={1.8} aria-hidden />
            </IconButton>
          ),
        } : {})}
      >
        {children}
      </BoardColumn>
    );
  };

  const failure = overlay.failure;
  const dismissToast = () => send(failure === null ? { type: 'undoClosed' } : { type: 'failureClosed', at: Date.now() });
  const toast = failure !== null ? t(errorMessage(failure.error)) : offer === null ? null : offer.wipExceeded ? f.cardMovedOverWip(offer.title, offer.columnName) : f.cardMovedTo(offer.title, offer.columnName);

  return (
    <div ref={boardRef}>
      <BoardCanvas />
      <FilterRow>
        <FilterField>
          <Search size={14} strokeWidth={1.8} aria-hidden />
          <InputBase value={filter} onChange={(event) => setFilter(event.target.value)} placeholder={t('boardFilter')} inputProps={{ 'aria-label': t('boardFilter') }} sx={{ flex: 1 }} />
        </FilterField>
        {columns === null || tasks.data === undefined ? null : <span className="taskoid-board-count">{f.boardResultCount(visible, total)}</span>}
      </FilterRow>
      {tasks.isPending || (projectId !== undefined && statuses.columns === undefined && statuses.error === null) ? <LoadingLine>{t('loadingTasks')}</LoadingLine> : null}
      {tasks.isError ? <Alert>{t(errorMessage(tasks.error))}</Alert> : null}
      {statuses.error === null ? null : <Alert>{t(errorMessage(statuses.error))}</Alert>}
      {rows.writeError ? <Alert>{t(errorMessage(rows.writeError))}</Alert> : null}
      {tasks.data !== undefined && items.length === 0 ? <EmptyState icon={ListTodo}>{t('noTasks')}</EmptyState> : null}
      <SrOnly id={hintId}>{t('boardDragHint')}</SrOnly>
      <SrOnly role="status" aria-live="assertive" aria-atomic="true">{announcement}</SrOnly>
      {columns === null || items.length === 0 ? null : <BoardColumns data-board-scroller="">{columns.map(renderColumn)}</BoardColumns>}
      {lifted?.mode === 'pointer' && lifted.pointer !== null && liftedTask !== undefined ? (
        <DragLayer style={{ transform: `translate(${lifted.pointer.x - lifted.pointer.dx}px, ${lifted.pointer.y - lifted.pointer.dy}px)` }}>
          <ul>{renderCard(liftedTask, true, true)}</ul>
        </DragLayer>
      ) : null}
      {rows.dialog}
      <Snackbar
        open={toast !== null}
        onClose={(_event, reason) => {
          if (reason !== 'clickaway') dismissToast();
        }}
        anchorOrigin={{ vertical: 'bottom', horizontal: 'center' }}
        sx={{ bottom: 24, left: { md: 'calc(50% + var(--taskoid-sidebar-width, 0px) / 2)' } }}
        message={toast ?? ''}
        slotProps={{ content: { role: 'status', 'aria-live': 'polite' } }}
        action={
          <>
            {failure === null && offer?.undoable === true ? (
              <Button size="small" disabled={!offer.canUndo} onClick={() => send({ type: 'undoRequested', at: Date.now() })}>
                {t('undoAction')}
              </Button>
            ) : null}
            <IconButton size="small" aria-label={t('dismiss')} onClick={dismissToast}>
              <X size={16} strokeWidth={1.8} aria-hidden />
            </IconButton>
          </>
        }
      />
    </div>
  );
};
