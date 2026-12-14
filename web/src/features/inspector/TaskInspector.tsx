import { useEffect, useState } from 'react';
import { Alert, Button, Divider, IconButton, Menu, MenuItem } from '@mui/material';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ChevronDown, ChevronUp, MoreHorizontal, X } from 'lucide-react';

import { ApiError } from '@taskoid/client';
import { shortcutById, type ShortcutId } from '@taskoid/domain';

import { actions } from '../../api.js';
import { InlineAdd } from '../../components/ui/InlineAdd.js';
import { Kbd } from '../../components/ui/Kbd.js';
import { useLivePresence } from '../../components/ui/live-presence-context.js';
import { AgentMark, LiveFlash } from '../../components/ui/LivePresence.js';
import { Markdown } from '../../components/ui/Markdown.js';
import { useShortcutLayer } from '../../components/ui/shortcut-context.js';
import { TaskCheckbox, type TaskState } from '../../components/ui/TaskCheckbox.js';
import { errorMessage } from '../../i18n/errors.js';
import { useI18n } from '../../i18n/locale.js';
import { copyText } from '../../lib/clipboard.js';
import { isComposing } from '../../lib/keys.js';
import { toPriority } from '../../theme/taskoid-tokens.js';
import { InspectorActivity, type ActorNames } from './InspectorActivity.js';
import { InspectorComposer } from './InspectorComposer.js';
import { InspectorProperties } from './InspectorProperties.js';
import { neighbours, send, type ActivityTab } from './index.web.js';
import {
  Bar, Body, Crumbs, DescriptionBox, DescriptionInput, Dot, focusAtEnd, Ghost, Header, Notice, Panel, RefPill, SectionTitle, SubRow, TitleInput, TitleRow,
} from './parts.js';
import type { TaskListItem, TaskWire } from './types.js';
import { useTaskActivity } from './use-task-activity.js';
import { useTaskWrites, type TaskWriteFailure } from './use-task-writes.js';

const MENU_SHORTCUTS = ['complete', 'status', 'priority', 'due', 'delete'] as const satisfies readonly ShortcutId[];

const stateOf = (category: TaskWire['statusCategory']): TaskState =>
  category === 'completed' || category === 'cancelled' ? category : 'open';

export interface InspectorNavigation {
  readonly list: readonly string[];
  readonly isOwner: boolean;
  readonly canReadAudit: boolean;
  readonly requestedTab: ActivityTab | null;
  onTabApplied(): void;
  onNavigate(ref: string, how: 'push' | 'replace'): void;
  onClose(): void;
}

const InspectorHeader = ({ task, navigation }: { task: TaskWire | null; navigation: InspectorNavigation }) => {
  const { t } = useI18n();
  const layer = useShortcutLayer();
  const [menu, setMenu] = useState<HTMLElement | null>(null);
  const projects = useQuery(actions.projects);
  const sections = useQuery({ ...actions.sections(task?.projectId ?? ''), enabled: task !== null && task.sectionId !== null });
  const project = task === null ? undefined : projects.data?.items.find((candidate) => candidate.id === task.projectId);
  const section = task?.sectionId == null ? undefined : sections.data?.items.find((candidate) => candidate.id === task.sectionId);
  const { previous, next } = task === null ? { previous: null, next: null } : neighbours(navigation.list, task.ref);
  const copy = (text: string) => {
    setMenu(null);
    void copyText(text);
  };
  const run = (id: ShortcutId) => {
    setMenu(null);
    if (task !== null) layer?.dispatch(id, [task.ref]);
  };
  return (
    <Header>
      <Crumbs aria-label={t('inspectorLabel')}>
        {project === undefined ? null : <Dot hue={project.color} aria-hidden />}
        {project === undefined ? null : <span>{project.name}</span>}
        {section === undefined ? null : <span aria-hidden>/</span>}
        {section === undefined ? null : <span>{section.name}</span>}
        {task === null ? null : <RefPill>{task.ref}</RefPill>}
      </Crumbs>
      <IconButton size="small" aria-label={t('previousTask')} aria-keyshortcuts="k" disabled={previous === null} onClick={() => previous !== null && navigation.onNavigate(previous, 'replace')}>
        <ChevronUp size={16} strokeWidth={1.8} />
      </IconButton>
      <IconButton size="small" aria-label={t('nextTask')} aria-keyshortcuts="j" disabled={next === null} onClick={() => next !== null && navigation.onNavigate(next, 'replace')}>
        <ChevronDown size={16} strokeWidth={1.8} />
      </IconButton>
      <IconButton size="small" aria-label={t('taskActions')} aria-haspopup="menu" disabled={task === null} onClick={(event) => setMenu(event.currentTarget)}>
        <MoreHorizontal size={16} strokeWidth={1.8} />
      </IconButton>
      <Menu anchorEl={menu} open={menu !== null} onClose={() => setMenu(null)} slotProps={{ list: { 'aria-label': t('taskActions'), dense: true } }}>
        <MenuItem onClick={() => copy(window.location.href)}>{t('copyTaskLink')}</MenuItem>
        <MenuItem onClick={() => task !== null && copy(task.ref)}>{t('copyTaskRef')}</MenuItem>
        {layer === null ? null : <Divider />}
        {layer === null ? null : MENU_SHORTCUTS.flatMap((id) => {
          const binding = shortcutById(id);
          return binding === undefined ? [] : [
            <MenuItem key={id} onClick={() => run(id)}>
              {t(binding.labelKey)}
              <Kbd keys={binding.keys[0] ?? []} />
            </MenuItem>,
          ];
        })}
      </Menu>
      <IconButton size="small" aria-label={t('closeInspector')} aria-keyshortcuts="Escape" onClick={navigation.onClose}>
        <X size={16} strokeWidth={1.8} />
      </IconButton>
    </Header>
  );
};

const TitleField = ({ value, onEdit, onDiscard, onCommit }: { value: string; onEdit: () => void; onDiscard: () => void; onCommit: (title: string) => void }) => {
  const { t } = useI18n();
  const [draft, setDraft] = useState<string | null>(null);
  return (
    <TitleInput
      aria-label={t('taskTitleLabel')}
      rows={1}
      value={draft ?? value}
      onFocus={() => {
        if (draft !== null) return;
        onEdit();
        setDraft(value);
      }}
      onChange={(event) => setDraft(event.target.value.replace(/\n/gu, ' '))}
      onBlur={() => {
        const title = draft?.trim() ?? '';
        setDraft(null);
        if (title !== '' && title !== value) onCommit(title);
        else onDiscard();
      }}
      onKeyDown={(event) => {
        if (isComposing(event.nativeEvent)) return;
        if (event.key === 'Enter') {
          event.preventDefault();
          event.currentTarget.blur();
        }
        if (event.key === 'Escape') {
          event.stopPropagation();
          setDraft(value);
          const field = event.currentTarget;
          queueMicrotask(() => field.blur());
        }
      }}
    />
  );
};

const DescriptionField = ({ value, onEdit, onDiscard, onCommit }: { value: string; onEdit: () => void; onDiscard: () => void; onCommit: (description: string) => void }) => {
  const { t } = useI18n();
  const [draft, setDraft] = useState<string | null>(null);
  const finish = (save: boolean) => {
    if (draft === null) return;
    setDraft(null);
    if (save && draft !== value) onCommit(draft);
    else onDiscard();
  };
  if (draft === null) {
    const start = () => {
      onEdit();
      setDraft(value);
    };
    return value.trim() === '' ? (
      <DescriptionBox><Ghost onClick={start}>{t('addDescription')}</Ghost></DescriptionBox>
    ) : (
      <DescriptionBox
        role="button"
        tabIndex={0}
        aria-label={t('descriptionLabel')}
        onClick={(event) => {
          if (!(event.target instanceof HTMLAnchorElement)) start();
        }}
        onKeyDown={(event) => {
          if (event.key === 'Enter' && event.target === event.currentTarget) start();
        }}
      >
        <Markdown source={value} />
      </DescriptionBox>
    );
  }
  return (
    <DescriptionBox>
      <DescriptionInput
        aria-label={t('descriptionLabel')}
        ref={focusAtEnd}
        value={draft}
        onChange={(event) => setDraft(event.target.value)}
        onBlur={() => finish(true)}
        onKeyDown={(event) => {
          if (isComposing(event.nativeEvent)) return;
          if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
            event.preventDefault();
            finish(true);
          }
          if (event.key === 'Escape') {
            event.stopPropagation();
            finish(false);
          }
        }}
      />
    </DescriptionBox>
  );
};

const Failures = ({ failures, onReapply, onDismiss }: { failures: readonly TaskWriteFailure[]; onReapply: (failure: TaskWriteFailure) => void; onDismiss: (id: number) => void }) => {
  const { t } = useI18n();
  return failures.map((failure) => (
    <Notice key={failure.id} role="alert">
      <span style={{ flex: 1 }}>{failure.attempted === null ? t(errorMessage(failure.error)) : t('taskChangedElsewhere')}</span>
      {failure.attempted === null ? null : <Button size="small" variant="outlined" onClick={() => onReapply(failure)}>{t('reapplyChange')}</Button>}
      <Button size="small" variant="text" onClick={() => onDismiss(failure.id)}>{t('dismiss')}</Button>
    </Notice>
  ));
};

const SubtaskRow = ({ child, onOpen }: { child: TaskListItem; onOpen: (ref: string) => void }) => {
  const writes = useTaskWrites(child, actions.boardTasks(child.projectId));
  const shown = writes.shown;
  const live = useLivePresence(child.id);
  return (
    <SubRow data-done={shown.statusCategory === 'completed' ? '' : undefined}>
      <LiveFlash touchedAt={live.touchedAt} />
      <TaskCheckbox
        title={shown.title}
        priority={toPriority(shown.priority)}
        state={stateOf(shown.statusCategory)}
        {...(shown.statusCategory === 'cancelled' ? {} : { onChange: writes.setCompleted })}
      />
      <Ghost onClick={() => onOpen(child.ref)} sx={{ flex: 1, justifyContent: 'flex-start' }}>{shown.title}</Ghost>
      <AgentMark active={live.agent} />
      {writes.failures.length === 0 ? null : (
        <div style={{ flexBasis: '100%' }}>
          <Failures failures={writes.failures} onReapply={writes.reapply} onDismiss={writes.dismissFailure} />
        </div>
      )}
    </SubRow>
  );
};

const Subtasks = ({ task, onOpen }: { task: TaskWire; onOpen: (ref: string) => void }) => {
  const { t, f } = useI18n();
  const queryClient = useQueryClient();
  const board = useQuery(actions.boardTasks(task.projectId));
  const add = useMutation({ ...actions.addTask, onSettled: () => Promise.all(actions.addTaskInvalidates().map((filter) => queryClient.invalidateQueries(filter))) });
  const children: TaskListItem[] = (board.data?.items ?? []).filter((candidate) => candidate.parentId === task.id && candidate.statusCategory !== 'cancelled');
  const done = children.filter((child) => child.statusCategory === 'completed').length;
  const percent = children.length === 0 ? 0 : Math.round((done / children.length) * 100);
  return (
    <section aria-label={t('subtasks')}>
      <SectionTitle>
        {t('subtasks')}
        {children.length === 0 ? null : (
          <>
            <span>{f.subtaskCount(done, children.length)}</span>
            <Bar role="progressbar" aria-label={t('subtasks')} aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent}>
              <span style={{ width: `${percent}%` }} />
            </Bar>
          </>
        )}
      </SectionTitle>
      <ul style={{ listStyle: 'none', margin: 0, padding: 0 }}>
        {children.map((child) => <SubtaskRow key={child.id} child={child} onOpen={onOpen} />)}
      </ul>
      <InlineAdd
        actionLabel={t('addSubtask')}
        inputLabel={t('subtaskTitle')}
        placeholder={t('subtaskTitle')}
        pending={add.isPending}
        onSubmit={(title, reset) => add.mutate({ title, projectId: task.projectId, parentId: task.id }, { onSuccess: reset })}
      />
      {add.error === null ? null : <Alert severity="error">{t(errorMessage(add.error))}</Alert>}
    </section>
  );
};

const InspectorContent = ({ server, names, navigation }: { server: TaskWire; names: ActorNames; navigation: InspectorNavigation }) => {
  const writes = useTaskWrites(server);
  const activity = useTaskActivity(server.id);
  const task = writes.shown;
  const { requestedTab, onTabApplied } = navigation;
  useEffect(() => {
    if (requestedTab === null) return;
    send({ type: 'tabSelected', taskId: server.id, tab: requestedTab });
    onTabApplied();
  }, [requestedTab, server.id, onTabApplied]);
  return (
    <>
      <InspectorHeader task={task} navigation={navigation} />
      <Body>
        <Failures failures={writes.failures} onReapply={writes.reapply} onDismiss={writes.dismissFailure} />
        <TitleRow>
          <TaskCheckbox title={task.title} priority={toPriority(task.priority)} state={stateOf(task.statusCategory)} {...(task.statusCategory === 'cancelled' ? {} : { onChange: writes.setCompleted })} />
          <TitleField
            value={task.title}
            onEdit={() => writes.edit('title')}
            onDiscard={() => writes.discard('title')}
            onCommit={(title) => writes.save({ title })}
          />
        </TitleRow>
        <DescriptionField
          value={task.description}
          onEdit={() => writes.edit('description')}
          onDiscard={() => writes.discard('description')}
          onCommit={(description) => writes.save({ description })}
        />
        <InspectorProperties task={task} meActorId={names.meActorId} save={writes.save} edit={writes.edit} />
        <Subtasks task={task} onOpen={(ref) => navigation.onNavigate(ref, 'push')} />
        <InspectorActivity task={task} names={names} isOwner={navigation.isOwner} canReadAudit={navigation.canReadAudit} activity={activity} />
      </Body>
      <InspectorComposer taskId={server.id} draft={activity.draft} names={names} />
    </>
  );
};

export const TaskInspector = ({ taskRef, navigation }: { taskRef: string; navigation: InspectorNavigation }) => {
  const { t, f } = useI18n();
  const detail = useQuery(actions.task(taskRef));
  const me = useQuery(actions.currentMe);
  const names: ActorNames = { meActorId: me.data?.actor?.id ?? null, meName: me.data?.actor?.displayName ?? t('actorYou') };
  const unavailable = detail.error instanceof ApiError && (detail.error.code === 'not_found' || detail.error.code === 'forbidden');
  return (
    <Panel aria-label={f.inspectorTitle(taskRef)} data-task-ref={taskRef}>
      {detail.data === undefined || unavailable ? (
        <>
          <InspectorHeader task={null} navigation={navigation} />
          <Body>
            {detail.error === null ? <span role="status">{t('loadingTask')}</span> : (
              <Alert severity="error">{t(errorMessage(detail.error))}</Alert>
            )}
          </Body>
        </>
      ) : (
        <InspectorContent key={detail.data.task.id} server={detail.data.task} names={names} navigation={navigation} />
      )}
    </Panel>
  );
};
