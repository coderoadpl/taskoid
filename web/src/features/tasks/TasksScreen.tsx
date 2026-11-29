import { createLink, useLocation, useNavigate, useSearch } from '@tanstack/react-router';
import { Button, ToggleButton, ToggleButtonGroup } from '@mui/material';
import { LayoutList, SquareKanban } from 'lucide-react';

import { EpicChipLink } from '../../components/ui/EpicChip.js';
import { useI18n } from '../../i18n/locale.js';
import { tasksSearchSchema, tasksViewSchema, type TasksView } from './tasks-search.js';
import { TasksPage, type EpicSummary } from './TasksPage.js';

const NEW_TASK_HASH = 'new-task';

const EpicLink = createLink(EpicChipLink);

const renderEpic = (epic: EpicSummary) => (
  <EpicLink to="/app/epics/$epicRef" params={{ epicRef: epic.ref }} epic={epic} />
);

// The hash is cleared when the editor closes, so the next "Add task" link is a
// real navigation that opens the editor again.
export const TasksScreen = () => {
  const { t } = useI18n();
  const navigate = useNavigate();
  const addRequested = useLocation({ select: (location) => location.hash === NEW_TASK_HASH });
  const search = useSearch({ strict: false, select: (raw) => tasksSearchSchema.parse(raw) });
  const view: TasksView = search.view ?? 'list';
  const pick = (next: TasksView) => {
    void navigate({ to: '.', search: { ...search, view: next === 'list' ? undefined : next } });
  };
  return (
    <TasksPage
      key={`${search.project ?? 'all'}:${search.epic ?? 'all'}`}
      projectId={search.project}
      epicId={search.epic}
      view={view}
      addRequested={addRequested}
      renderEpic={renderEpic}
      headerActions={
        <>
          {search.epic === undefined ? null : (
            <Button variant="text" onClick={() => void navigate({ to: '.', search: { ...search, epic: undefined } })}>
              {t('showAllTasks')}
            </Button>
          )}
          <ToggleButtonGroup
            exclusive
            size="small"
            value={view}
            aria-label={t('viewSwitcher')}
            onChange={(_event, next: unknown) => {
              const parsed = tasksViewSchema.safeParse(next);
              if (parsed.success) pick(parsed.data);
            }}
          >
            <ToggleButton value="list">
              <LayoutList size={15} strokeWidth={1.8} aria-hidden />
              {t('listView')}
            </ToggleButton>
            <ToggleButton value="board">
              <SquareKanban size={15} strokeWidth={1.8} aria-hidden />
              {t('boardView')}
            </ToggleButton>
          </ToggleButtonGroup>
        </>
      }
      onAddClose={() => {
        if (addRequested) void navigate({ to: '.', search, hash: '', replace: true });
      }}
    />
  );
};
