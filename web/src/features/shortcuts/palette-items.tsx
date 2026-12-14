import { useQueries, useQuery } from '@tanstack/react-query';
import {
  Calendar, CalendarClock, CalendarDays, ChartGantt, CircleCheck, CircleDot, Copy, Diamond, Flag, Folder, FolderInput, FolderPlus, Hash, Inbox, Keyboard, Layers, Link,
  LayoutDashboard, ListTodo, LogOut, Palette, Plus, Settings, SquareKanban, Tag, Trash2, UserRound, Users, type LucideIcon,
} from 'lucide-react';

import { shortcutById, withDate, type ShortcutId } from '@taskoid/domain';

import { actions } from '../../api.js';
import { useProjectDialog } from '../../components/ui/project-dialog-context.js';
import { useAppearanceControls } from '../../components/ui/ThemeSwitcher.js';
import { useI18n } from '../../i18n/locale.js';
import { copyText, taskLink } from '../../lib/clipboard.js';
import type { Message } from '../../lib/copy.js';
import { formatDayInput, parseDayInput } from '../../lib/day-input.js';
import { localDate } from '../../lib/due.js';
import { isOpenEpic } from '../../lib/epic.js';
import type { PaletteItem } from './CommandPalette.js';
import type { Layer, PaletteMode, PickerField } from './index.web.js';
import type { FollowedTask, TaskCommands } from './use-task-commands.js';

const icon = (Icon: LucideIcon) => <Icon size={16} strokeWidth={1.7} />;

const keysOf = (id: ShortcutId) => shortcutById(id)?.keys[0];

const PRIORITIES = [1, 2, 3, 4] as const;

const dayFromToday = (days: number) => {
  const day = new Date();
  day.setDate(day.getDate() + days);
  return localDate(day);
};

type View = { id: string; labelKey: Message; icon: LucideIcon; shortcut?: ShortcutId; go: () => void };

export type Destination =
  | { readonly to: '/app/inbox' | '/app/today' | '/app/upcoming' | '/app/epics' | '/app/overview' | '/app/portfolio' | '/app/members' | '/app/settings' }
  | { readonly to: '/app/tasks'; readonly search: { readonly project?: string; readonly view?: 'board' } };

interface PaletteSource {
  readonly layer: Layer;
  readonly active: boolean;
  readonly canSeeMembers: boolean;
  readonly commands: TaskCommands;
  readonly navigate: (destination: Destination) => void;
  readonly openTask: (ref: string) => void;
  readonly openPicker: (field: PickerField, targets: readonly string[]) => void;
  readonly remove: (targets: readonly string[]) => void;
  readonly followed: FollowedTask;
  readonly run: (id: ShortcutId) => void;
  readonly onSignOut: () => void;
}

const PICKER_LABEL = {
  status: 'shortcutStatus', priority: 'shortcutPriority', due: 'shortcutDue', labels: 'shortcutLabels',
  assignee: 'shortcutAssignee', move: 'shortcutMove', epic: 'commandSetEpic',
} satisfies Record<PickerField, Message>;

const SCOPE_LABEL = {
  everything: 'paletteScopeEverything', tasks: 'paletteScopeTasks', commands: 'paletteScopeCommands',
} satisfies Record<PaletteMode, Message>;

const PICKER_ICON = {
  status: CircleDot, priority: Flag, due: CalendarClock, labels: Tag, assignee: UserRound, move: FolderInput, epic: Diamond,
} satisfies Record<PickerField, LucideIcon>;

const sameName = (left: string, right: string) => left.localeCompare(right, undefined, { sensitivity: 'accent' }) === 0;

export const usePaletteItems = ({ layer, active, canSeeMembers, commands, navigate, openTask, openPicker, remove, followed, run, onSignOut }: PaletteSource) => {
  const { t, f, locale } = useI18n();
  const appearance = useAppearanceControls();
  const projectDialog = useProjectDialog();
  const open = active && (layer.kind === 'palette' || layer.kind === 'picker');
  const field = layer.kind === 'picker' ? layer.field : null;
  const targets = layer.kind === 'palette' || layer.kind === 'picker' ? layer.targets : [];
  const projects = useQuery({ ...actions.projects, enabled: open });
  const tasks = useQuery({ ...actions.boardTasks(undefined), enabled: open && layer.kind === 'palette' && layer.mode !== 'commands' });
  const labels = useQuery({ ...actions.labels, enabled: open && field === 'labels' });
  const epics = useQuery({ ...actions.epics, enabled: open && field === 'epic' });
  const me = useQuery({ ...actions.currentMe, enabled: open && field === 'assignee' });
  const targetQueries = useQueries(actions.tasksByRef(open && (field === 'status' || field === 'labels') ? targets : []));
  const targetTasks = targetQueries.flatMap((query) => (query.data === undefined ? [] : [query.data.task]));
  const firstTask = targetQueries[0]?.data?.task;
  const projectIds = [...new Set(targetTasks.map((task) => task.projectId))];
  const statusQueries = useQueries(actions.statusesOfProjects(open && field === 'status' ? projectIds : []));
  const statusesOf = new Map(projectIds.map((projectId, index) => [projectId, (statusQueries[index]?.data?.items ?? []).filter((status) => status.archivedAt === null)]));
  const statusCatalog = targetQueries.some((query) => query.isError) || statusQueries.some((query) => query.isError)
    ? 'failed'
    : targetTasks.length === targets.length && statusQueries.length === projectIds.length && statusQueries.every((query) => query.isSuccess) ? 'ready' : 'loading';
  const labelsCatalog = (targetQueries[0]?.isError ?? false) || labels.isError
    ? 'failed'
    : firstTask !== undefined && labels.isSuccess ? 'ready' : 'loading';

  const projectItems = projects.data?.items ?? [];
  const projectName = new Map(projectItems.map((project) => [project.id, project.name]));

  const views: View[] = [
    { id: 'inbox', labelKey: 'inbox', icon: Inbox, shortcut: 'goInbox', go: () => navigate({ to: '/app/inbox' }) },
    { id: 'today', labelKey: 'today', icon: Calendar, shortcut: 'goToday', go: () => navigate({ to: '/app/today' }) },
    { id: 'upcoming', labelKey: 'upcoming', icon: CalendarDays, shortcut: 'goUpcoming', go: () => navigate({ to: '/app/upcoming' }) },
    { id: 'epics', labelKey: 'epics', icon: Layers, go: () => navigate({ to: '/app/epics' }) },
    { id: 'overview', labelKey: 'overview', icon: LayoutDashboard, go: () => navigate({ to: '/app/overview' }) },
    { id: 'portfolio', labelKey: 'portfolio', icon: ChartGantt, go: () => navigate({ to: '/app/portfolio' }) },
    { id: 'tasks', labelKey: 'tasks', icon: ListTodo, go: () => navigate({ to: '/app/tasks', search: {} }) },
    { id: 'board', labelKey: 'boardView', icon: SquareKanban, shortcut: 'goBoard', go: () => navigate({ to: '/app/tasks', search: { view: 'board' } }) },
    ...(canSeeMembers ? [{ id: 'members', labelKey: 'members', icon: Users, go: () => navigate({ to: '/app/members' }) } satisfies View] : []),
    { id: 'settings', labelKey: 'settings', icon: Settings, go: () => navigate({ to: '/app/settings' }) },
  ];

  const taskItems = (): PaletteItem[] => (tasks.data?.items ?? []).map((task) => ({
    key: `task:${task.id}`,
    group: t('paletteTasks'),
    label: task.title,
    secondary: f.taskInProject(task.ref, projectName.get(task.projectId) ?? ''),
    icon: icon(Hash),
    search: [task.ref, task.title],
    run: () => openTask(task.ref),
  }));

  const commandItems = (): PaletteItem[] => {
    const commandGroup = t('paletteCommands');
    const onTargets = targets.length === 0 ? [] : [
      { key: 'cmd:complete', label: t('shortcutComplete'), icon: icon(CircleCheck), keys: keysOf('complete'), run: () => void commands.toggleComplete(targets) },
      ...(['status', 'priority', 'due', 'labels', 'assignee', 'move', 'epic'] as const).map((picked) => ({
        key: `cmd:${picked}`,
        label: t(PICKER_LABEL[picked]),
        icon: icon(PICKER_ICON[picked]),
        keys: picked === 'epic' ? undefined : keysOf(picked),
        run: () => openPicker(picked, targets),
      })),
      { key: 'cmd:copyLink', label: t('copyTaskLink'), icon: icon(Link), run: () => void copyText(targets.map((ref) => taskLink(ref)).join('\n')) },
      { key: 'cmd:copyRef', label: t('copyTaskRef'), icon: icon(Copy), run: () => void copyText(targets.join(', ')) },
      { key: 'cmd:delete', label: t('shortcutDelete'), icon: icon(Trash2), keys: keysOf('delete'), run: () => remove(targets) },
    ].map((item) => ({ ...item, group: commandGroup, secondary: targets.join(', ') }));
    return [
      { key: 'cmd:quickAdd', group: commandGroup, label: t('shortcutQuickAdd'), icon: icon(Plus), keys: keysOf('quickAdd'), run: () => run('quickAdd') },
      ...(projectDialog === null ? [] : [{ key: 'cmd:newProject', group: commandGroup, label: t('newProject'), icon: icon(FolderPlus), run: () => projectDialog.create() }]),
      ...onTargets,
      { key: 'cmd:cheatSheet', group: commandGroup, label: t('shortcutCheatSheet'), icon: icon(Keyboard), keys: keysOf('cheatSheet'), run: () => run('cheatSheet') },
      { key: 'cmd:signOut', group: commandGroup, label: t('commandSignOut'), icon: icon(LogOut), run: onSignOut },
      ...views.map((view) => ({
        key: `view:${view.id}`,
        group: t('paletteViews'),
        label: t(view.labelKey),
        icon: icon(view.icon),
        keys: view.shortcut === undefined ? undefined : keysOf(view.shortcut),
        run: view.go,
      })),
      ...projectItems.filter((project) => !project.isInbox).map((project) => ({
        key: `project:${project.id}`,
        group: t('paletteProjects'),
        label: project.name,
        icon: icon(Folder),
        run: () => navigate({ to: '/app/tasks', search: { project: project.id } }),
      })),
      ...appearance.flatMap((group) => group.options.filter((option) => !('disabled' in option) || !option.disabled).map((option) => ({
        key: `appearance:${group.id}:${option.id}`,
        group: t('paletteAppearance'),
        label: `${group.label}: ${option.label}`,
        icon: icon(Palette),
        checked: option.selected,
        run: option.pick,
      }))),
    ];
  };

  const choices = (picked: PickerField, query: string): PaletteItem[] => {
    const group = t(PICKER_LABEL[picked]);
    const secondary = targets.join(', ');
    const item = (key: string, label: string, apply: Parameters<TaskCommands['change']>[1], extra: Partial<PaletteItem> = {}): PaletteItem =>
      ({ key, group, label, secondary, icon: icon(PICKER_ICON[picked]), run: () => void commands.change(targets, apply, followed), ...extra });
    switch (picked) {
      case 'status':
        return (firstTask === undefined || statusCatalog !== 'ready' ? [] : statusesOf.get(firstTask.projectId) ?? []).map((status) => item(`status:${status.id}`, status.name, (task) => {
          const match = statusesOf.get(task.projectId)?.find((candidate) => sameName(candidate.name, status.name));
          if (match === undefined) return 'skipped';
          return task.statusId === match.id ? null : { statusId: match.id };
        }, { checked: firstTask?.statusId === status.id }));
      case 'priority':
        return PRIORITIES.map((priority) => item(`priority:${priority}`, f.priorityChip(priority), (task) =>
          task.priority === priority ? null : { priority }));
      case 'due': {
        const typed = parseDayInput(query);
        const days: { key: string; label: string; date: string | null; search?: readonly string[] }[] = [
          ...(typed.kind === 'day' ? [{ key: 'due:typed', label: t('dueTyped'), date: typed.date, search: [query] }] : []),
          { key: 'due:today', label: t('dueToday'), date: dayFromToday(0) },
          { key: 'due:tomorrow', label: t('dueTomorrow'), date: dayFromToday(1) },
          { key: 'due:week', label: t('dueNextWeek'), date: dayFromToday(7) },
          { key: 'due:none', label: t('dueClear'), date: null },
        ];
        return days.map((day) => item(day.key, day.label, (task) => ({ due: day.date === null ? null : withDate(task.due, day.date) }), { ...(day.date === null ? {} : { secondary: formatDayInput(day.date, locale) }), ...(day.search === undefined ? {} : { search: day.search }) }));
      }
      case 'labels': {
        if (firstTask === undefined || labelsCatalog !== 'ready') return [];
        const chosen = new Set(firstTask.labelIds);
        return (labels.data?.items ?? []).map((label) => item(`label:${label.id}`, label.name, (task) => {
          const has = task.labelIds.includes(label.id);
          if (has === !chosen.has(label.id)) return null;
          return { labelIds: has ? { remove: [label.id] } : { add: [label.id] } };
        }, { checked: chosen.has(label.id) }));
      }
      case 'assignee': {
        const meActorId = me.data?.actor?.id ?? null;
        return [
          ...(meActorId === null ? [] : [item('assignee:me', t('assignToMe'), (task) =>
            task.assigneeActorId === meActorId ? null : { assigneeActorId: meActorId })]),
          item('assignee:none', t('unassign'), (task) =>
            task.assigneeActorId === null ? null : { assigneeActorId: null }),
        ];
      }
      case 'move':
        return projectItems.map((project) => item(`move:${project.id}`, project.isInbox ? t('inbox') : project.name, (task) =>
          task.projectId === project.id ? null : { projectId: project.id }));
      case 'epic':
        return [
          item('epic:none', t('noEpic'), (task) => task.parentId !== null || task.epicId === null ? null : { epicId: null }),
          ...(epics.data?.items ?? []).filter((epic) => isOpenEpic(epic.state)).map((epic) => item(`epic:${epic.id}`, epic.name, (task) =>
            task.parentId !== null || task.epicId === epic.id ? null : { epicId: epic.id })),
        ];
    }
  };

  const mode = layer.kind === 'palette' ? layer.mode : null;
  const items = (query: string): readonly PaletteItem[] => {
    if (field !== null) return choices(field, query);
    if (mode === 'tasks') return taskItems();
    if (mode === 'commands') return commandItems();
    return mode === null ? [] : [...commandItems(), ...taskItems()];
  };

  const status = (): string | null => {
    if (field === null) return mode !== null && mode !== 'commands' && tasks.isPending ? t('paletteLoading') : null;
    if (field === 'status' && statusCatalog !== 'ready') {
      return t(statusCatalog === 'failed' ? 'paletteStatusesFailed' : 'paletteStatusesLoading');
    }
    if (field === 'labels' && labelsCatalog !== 'ready') {
      return t(labelsCatalog === 'failed' ? 'paletteLabelsFailed' : 'paletteLabelsLoading');
    }
    return null;
  };
  const label = field === null ? t('commandPalette') : t(PICKER_LABEL[field]);
  const placeholder = field === null ? t(mode === 'tasks' ? 'paletteTaskInput' : 'paletteInput') : t(PICKER_LABEL[field]);
  return { items, label, placeholder, scope: mode === null ? null : t(SCOPE_LABEL[mode]), status: status() };
};
