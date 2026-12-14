import { useMemo, useRef, useState, type ReactNode } from 'react';
import { Button, IconButton, Snackbar } from '@mui/material';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useNavigate, useRouterState } from '@tanstack/react-router';
import { X } from 'lucide-react';

import { actions } from '../../api.js';
import { ProjectDialogContext, useProjectDialog, type ProjectDialogValue } from '../../components/ui/project-dialog-context.js';
import { errorMessage } from '../../i18n/errors.js';
import { useI18n } from '../../i18n/locale.js';
import { canHaveSubproject } from './core/index.js';
import { ProjectDialog, type ProjectDialogMode } from './ProjectDialog.js';

interface Archived { readonly id: string; readonly name: string }

interface Opened { readonly mode: ProjectDialogMode; readonly instance: number }

const ArchivedSnackbar = ({ archived, onClose }: { archived: Archived | null; onClose: () => void }) => {
  const { t, f } = useI18n();
  const client = useQueryClient();
  const restore = useMutation({
    ...actions.unarchiveProject,
    onSuccess: async () => {
      await Promise.all(actions.projectWriteInvalidates().map((filter) => client.invalidateQueries(filter)));
      onClose();
    },
  });
  const message = restore.error ? t(errorMessage(restore.error)) : archived === null ? '' : f.projectArchivedNamed(archived.name);
  return (
    <Snackbar
      open={archived !== null}
      autoHideDuration={8000}
      onClose={(_event, reason) => {
        if (reason !== 'clickaway') onClose();
      }}
      anchorOrigin={{ vertical: 'bottom', horizontal: 'center' }}
      sx={{ bottom: 24, left: { md: 'calc(50% + var(--taskoid-sidebar-width, 0px) / 2)' } }}
      message={message}
      slotProps={{ content: { role: 'status', 'aria-live': 'polite' } }}
      action={
        <>
          <Button size="small" disabled={archived === null || restore.isPending} onClick={() => { if (archived !== null) restore.mutate({ id: archived.id }); }}>
            {t('undoAction')}
          </Button>
          <IconButton size="small" aria-label={t('dismiss')} onClick={onClose}>
            <X size={16} strokeWidth={1.8} aria-hidden />
          </IconButton>
        </>
      }
    />
  );
};

export const ProjectDialogHost = ({ children }: { children: ReactNode }) => {
  const navigate = useNavigate();
  const shownProject = useRouterState({ select: (router) => (router.location.pathname === '/app/tasks' && typeof router.location.search.project === 'string' ? router.location.search.project : null) });
  const [opened, setOpened] = useState<Opened | null>(null);
  const [archived, setArchived] = useState<Archived | null>(null);
  const instances = useRef(0);
  const projects = useQuery(actions.projects).data?.items;
  const value = useMemo<ProjectDialogValue>(() => {
    const open = (mode: ProjectDialogMode) => {
      instances.current += 1;
      setOpened({ mode, instance: instances.current });
    };
    return {
      create: (parentId = null) => open({ kind: 'create', parentId }),
      edit: (projectId) => open({ kind: 'edit', projectId }),
      capabilities: (projectId) => {
        const known = projects ?? [];
        const project = known.find((candidate) => candidate.id === projectId);
        return { canEdit: project !== undefined && !project.isInbox, canAddSubproject: canHaveSubproject(known, projectId) };
      },
    };
  }, [projects]);
  const closeIfCurrent = (instance: number) => {
    if (instance !== instances.current) return false;
    instances.current += 1;
    setOpened(null);
    return true;
  };
  const leaveIfShown = (id: string) => {
    if (id === shownProject) void navigate({ to: '/app/tasks', search: {} });
  };
  return (
    <ProjectDialogContext value={value}>
      {children}
      {opened === null ? null : (
        <ProjectDialog
          key={opened.instance}
          mode={opened.mode}
          onClose={() => closeIfCurrent(opened.instance)}
          onCreated={(id) => {
            if (closeIfCurrent(opened.instance)) void navigate({ to: '/app/tasks', search: { project: id } });
          }}
          onArchived={(project) => {
            closeIfCurrent(opened.instance);
            setArchived(project);
            leaveIfShown(project.id);
          }}
          onDeleted={(id) => {
            closeIfCurrent(opened.instance);
            leaveIfShown(id);
          }}
        />
      )}
      <ArchivedSnackbar key={archived?.id ?? 'none'} archived={archived} onClose={() => setArchived(null)} />
    </ProjectDialogContext>
  );
};

export const useProjectNavHandlers = () => {
  const dialog = useProjectDialog();
  if (dialog === null) return { onAddProject: undefined, onEditProject: undefined };
  return { onAddProject: () => dialog.create(), onEditProject: (project: { readonly id: string }) => dialog.edit(project.id) };
};
