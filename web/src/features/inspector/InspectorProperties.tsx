import { useState, type ReactNode } from 'react';
import { Checkbox, ListItemIcon, ListItemText, Menu, MenuItem } from '@mui/material';
import { styled } from '@mui/material/styles';
import { useQuery } from '@tanstack/react-query';
import { ChevronDown, Plus } from 'lucide-react';

import { actions } from '../../api.js';
import { EpicChip } from '../../components/ui/EpicChip.js';
import { EpicProgress } from '../../components/ui/EpicProgress.js';
import { LabelMeta } from '../../components/ui/TaskMeta.js';
import { useI18n } from '../../i18n/locale.js';
import { dateOf, formatCalendarDate, type DueSpec } from '../../lib/due.js';
import { isOpenEpic } from '../../lib/epic.js';
import { tk } from '../../theme/taskoid-theme.js';
import { withDate } from './index.web.js';
import { Dot, Ghost, Grid, Meta, Term, Value } from './parts.js';
import type { TaskField, TaskFields, TaskWire } from './types.js';

const DateInput = styled('input')(({ theme }) => ({
  height: 28,
  padding: '0 8px',
  border: 'none',
  borderRadius: 6,
  font: 'inherit',
  fontSize: '13px',
  color: tk(theme).text.primary,
  background: 'none',
  colorScheme: 'light dark',
  outline: 'none',
  '&:hover': { backgroundColor: tk(theme).bg.hover },
  '&:focus': { boxShadow: `inset 0 0 0 1px ${tk(theme).borderStrong}` },
}));

const NumberInput = styled(DateInput)({ width: 88 });

const PRIORITIES = [1, 2, 3, 4] as const;

interface Choice {
  key: string;
  label: ReactNode;
  icon?: ReactNode;
  checked?: boolean;
  onPick: () => void;
}

const Picker = ({ label, display, choices, keepOpen = false }: { label: string; display: ReactNode; choices: readonly Choice[]; keepOpen?: boolean }) => {
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  return (
    <>
      <Ghost aria-label={label} aria-haspopup="menu" onClick={(event) => setAnchor(event.currentTarget)}>
        {display}
        <ChevronDown size={14} strokeWidth={1.8} aria-hidden />
      </Ghost>
      <Menu anchorEl={anchor} open={anchor !== null} onClose={() => setAnchor(null)} slotProps={{ list: { 'aria-label': label, dense: true } }}>
        {choices.map((choice) => (
          <MenuItem
            key={choice.key}
            {...(choice.checked === undefined ? {} : { role: 'menuitemcheckbox', 'aria-checked': choice.checked })}
            onClick={() => {
              choice.onPick();
              if (!keepOpen) setAnchor(null);
            }}
          >
            {choice.checked === undefined ? choice.icon === undefined ? null : <ListItemIcon>{choice.icon}</ListItemIcon> : (
              <ListItemIcon><Checkbox size="small" checked={choice.checked} tabIndex={-1} disableRipple sx={{ p: 0 }} /></ListItemIcon>
            )}
            <ListItemText>{choice.label}</ListItemText>
          </MenuItem>
        ))}
      </Menu>
    </>
  );
};

const DateValue = ({ label, value, onEdit, onCommit }: { label: string; value: DueSpec | null; onEdit: () => void; onCommit: (date: string | null) => void }) => {
  const [draft, setDraft] = useState<string | null>(null);
  const shown = value === null ? '' : dateOf(value);
  return (
    <DateInput
      type="date"
      aria-label={label}
      value={draft ?? shown}
      onChange={(event) => {
        if (draft === null) onEdit();
        setDraft(event.target.value);
      }}
      onBlur={(event) => {
        if (draft === null) return;
        setDraft(null);
        if (event.currentTarget.validity.badInput) return;
        if (draft !== shown && (draft === '' || /^\d{4}-\d{2}-\d{2}$/u.test(draft))) onCommit(draft === '' ? null : draft);
      }}
    />
  );
};

const EstimateValue = ({ label, value, onEdit, onCommit }: { label: string; value: number | null; onEdit: () => void; onCommit: (estimate: number | null) => void }) => {
  const [draft, setDraft] = useState<string | null>(null);
  const commit = () => {
    if (draft === null) return;
    setDraft(null);
    const next = draft.trim() === '' ? null : Number(draft);
    if (next !== null && (!Number.isFinite(next) || next < 0)) return;
    if (next !== value) onCommit(next);
  };
  return (
    <NumberInput
      type="number"
      inputMode="decimal"
      min={0}
      step="any"
      aria-label={label}
      value={draft ?? (value === null ? '' : String(value))}
      onChange={(event) => {
        if (draft === null) onEdit();
        setDraft(event.target.value);
      }}
      onBlur={commit}
      onKeyDown={(event) => {
        if (event.key === 'Enter') event.currentTarget.blur();
      }}
    />
  );
};

interface PropertiesProps {
  task: TaskWire;
  meActorId: string | null;
  save: (fields: TaskFields) => void;
  edit: (field: TaskField) => void;
}

export const InspectorProperties = ({ task, meActorId, save, edit }: PropertiesProps) => {
  const { t, f, locale } = useI18n();
  const statuses = useQuery(actions.projectStatuses(task.projectId));
  const labels = useQuery(actions.labels);
  const epics = useQuery(actions.epics);
  const live = (statuses.data?.items ?? []).filter((status) => status.archivedAt === null || status.id === task.statusId);
  const status = live.find((candidate) => candidate.id === task.statusId);
  const allLabels = labels.data?.items ?? [];
  const chosen = new Set(task.labelIds);
  const epic = task.epicId == null ? undefined : epics.data?.items.find((candidate) => candidate.id === task.epicId);
  const pickableEpics = (epics.data?.items ?? []).filter((candidate) => isOpenEpic(candidate.state) || candidate.id === task.epicId);
  const now = new Date();
  const assignee = task.assigneeActorId === null ? t('unassigned') : task.assigneeActorId === meActorId ? t('actorYou') : t('assignedElsewhere');
  const toggleLabel = (id: string) => save({ labelIds: chosen.has(id) ? task.labelIds.filter((label) => label !== id) : [...task.labelIds, id] });

  return (
    <Grid aria-label={t('taskProperties')}>
      <Term>{t('propStatus')}</Term>
      <Value>
        <Picker
          label={t('propStatus')}
          display={<>{status === undefined ? null : <Dot hue={status.color} aria-hidden />}{status?.name ?? t(task.statusCategory)}</>}
          choices={live.map((candidate) => ({ key: candidate.id, label: candidate.name, icon: <Dot hue={candidate.color} />, onPick: () => save({ statusId: candidate.id }) }))}
        />
      </Value>

      <Term>{t('propPriority')}</Term>
      <Value>
        <Picker
          label={t('propPriority')}
          display={f.priorityChip(task.priority)}
          choices={PRIORITIES.map((priority) => ({ key: String(priority), label: f.priorityChip(priority), onPick: () => save({ priority }) }))}
        />
      </Value>

      <Term>{t('due')}</Term>
      <Value>
        <DateValue label={t('due')} value={task.due} onEdit={() => edit('due')} onCommit={(date) => save({ due: date === null ? null : withDate(task.due, date) })} />
      </Value>

      <Term>{t('deadline')}</Term>
      <Value>
        <DateValue label={t('deadline')} value={task.deadline} onEdit={() => edit('deadline')} onCommit={(date) => save({ deadline: date === null ? null : withDate(task.deadline, date) })} />
      </Value>

      <Term>{t('labels')}</Term>
      <Value>
        {allLabels.filter((label) => chosen.has(label.id)).map((label) => <LabelMeta key={label.id} name={label.name} color={label.color} />)}
        <Picker
          label={t('labels')}
          keepOpen
          display={chosen.size === 0 ? t('noLabels') : <Plus size={14} strokeWidth={1.8} aria-hidden />}
          choices={allLabels.map((label) => ({ key: label.id, label: label.name, checked: chosen.has(label.id), onPick: () => toggleLabel(label.id) }))}
        />
      </Value>

      <Term>{t('propEpic')}</Term>
      <Value>
        {epic === undefined ? null : (
          <>
            <EpicChip epic={epic} />
            <EpicProgress progress={epic.progress} color={epic.color} />
            {epic.targetOn === null ? null : <span>{formatCalendarDate(epic.targetOn, now, locale)}</span>}
          </>
        )}
        {task.parentId !== null ? (
          <Meta>{epic === undefined ? `${t('noEpic')} · ${t('epicFromParent')}` : t('epicFromParent')}</Meta>
        ) : (
          <Picker
            label={t('propEpic')}
            display={epic === undefined ? t('noEpic') : null}
            choices={[
              { key: 'none', label: t('noEpic'), onPick: () => save({ epicId: null }) },
              ...pickableEpics.map((candidate) => ({ key: candidate.id, label: candidate.name, icon: <Dot hue={candidate.color} />, onPick: () => save({ epicId: candidate.id }) })),
            ]}
          />
        )}
      </Value>

      <Term>{t('propAssignee')}</Term>
      <Value>
        <Picker
          label={t('propAssignee')}
          display={assignee}
          choices={[
            ...(meActorId === null ? [] : [{ key: 'me', label: t('assignToMe'), onPick: () => save({ assigneeActorId: meActorId }) }]),
            { key: 'none', label: t('unassign'), onPick: () => save({ assigneeActorId: null }) },
          ]}
        />
      </Value>

      <Term>{t('propEstimate')}</Term>
      <Value>
        <EstimateValue label={t('propEstimate')} value={task.estimate} onEdit={() => edit('estimate')} onCommit={(estimate) => save({ estimate })} />
      </Value>
    </Grid>
  );
};
