import { useNavigate, useSearch } from '@tanstack/react-router';
import { Button, ToggleButton, ToggleButtonGroup } from '@mui/material';
import { LayoutList, Pencil, Plus, SquareKanban } from 'lucide-react';

import { useProjectDialog } from '../../components/ui/project-dialog-context.js';

import { useI18n } from '../../i18n/locale.js';
import { tasksSearchSchema, tasksViewSchema, type TasksView } from './tasks-search.js';
import { renderEpicLink } from './epic-link.js';
import { TasksPage } from './TasksPage.js';

const ProjectActions = ({ projectId }: { projectId: string }) => {
  const { t } = useI18n();
  const dialog = useProjectDialog();
  if (dialog === null) return null;
  const { canEdit, canAddSubproject } = dialog.capabilities(projectId);
  return (
    <>
      {canEdit ? (
        <Button variant="text" startIcon={<Pencil size={14} aria-hidden />} onClick={() => dialog.edit(projectId)}>{t('editProject')}</Button>
      ) : null}
      {canAddSubproject ? (
        <Button variant="text" startIcon={<Plus size={15} aria-hidden />} onClick={() => dialog.create(projectId)}>{t('newSubproject')}</Button>
      ) : null}
    </>
  );
};

export const TasksScreen = () => {
  const { t } = useI18n();
  const navigate = useNavigate();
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
      renderEpic={renderEpicLink}
      headerActions={
        <>
          {search.project === undefined ? null : <ProjectActions projectId={search.project} />}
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
    />
  );
};
