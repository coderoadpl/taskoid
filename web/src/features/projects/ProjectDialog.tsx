import { useEffect, useId, useRef, useState } from 'react';
import { Alert, Box, Button, Dialog, DialogActions, DialogContent, DialogTitle, MenuItem, Stack, TextField, Typography } from '@mui/material';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ApiError } from '@taskoid/client';
import { z } from 'zod';

import { actions } from '../../api.js';
import { HuePicker } from '../../components/ui/HuePicker.js';
import { errorMessage } from '../../i18n/errors.js';
import { useI18n } from '../../i18n/locale.js';
import type { Message } from '../../lib/copy.js';
import {
  canSubmit, changedFields, createParentOptions, editParentOptions, emptyDraft, keyChanged, nameChanged,
  type ParentOption, type ProjectDraft,
} from './core/index.js';

export type ProjectDialogMode = { readonly kind: 'create'; readonly parentId: string | null } | { readonly kind: 'edit'; readonly projectId: string };

interface ProjectSummary { readonly id: string; readonly name: string }

interface ProjectDialogProps {
  readonly mode: ProjectDialogMode;
  readonly onClose: () => void;
  readonly onCreated: (id: string) => void;
  readonly onArchived: (project: ProjectSummary) => void;
  readonly onDeleted: (id: string) => void;
}

const NO_PARENT = '';

const paperSx = { m: { xs: 2, sm: 4 }, width: { xs: 'calc(100% - 32px)', sm: 'calc(100% - 64px)' } };

const ParentField = ({ value, options, onChange }: { value: string | null; options: readonly ParentOption[]; onChange: (parentId: string | null) => void }) => {
  const { t } = useI18n();
  return (
    <TextField select size="small" label={t('projectParent')} value={value ?? NO_PARENT} onChange={(event) => onChange(event.target.value === NO_PARENT ? null : event.target.value)}>
      <MenuItem value={NO_PARENT}>{t('projectNoParent')}</MenuItem>
      {options.map((option) => (
        <MenuItem key={option.id} value={option.id} sx={{ pl: 2 + (option.depth - 1) * 2 }}>{option.name}</MenuItem>
      ))}
    </TextField>
  );
};

const DraftFields = ({ draft, setDraft, taken, parents }: {
  draft: ProjectDraft;
  setDraft: (draft: ProjectDraft) => void;
  taken: ReadonlySet<string>;
  parents: readonly ParentOption[];
}) => {
  const { t } = useI18n();
  const nameRef = useRef<HTMLInputElement>(null);
  useEffect(() => nameRef.current?.focus(), []);
  return (
    <>
      <TextField size="small" inputRef={nameRef} label={t('projectName')} value={draft.name} onChange={(event) => setDraft(nameChanged(draft, event.target.value, taken))} slotProps={{ htmlInput: { maxLength: 120 } }} />
      <TextField size="small" label={t('projectKey')} value={draft.key} helperText={t('projectKeyHint')} onChange={(event) => setDraft(keyChanged(draft, event.target.value))}
        slotProps={{ htmlInput: { autoCapitalize: 'characters', spellCheck: false } }} />
      <ParentField value={draft.parentId} options={parents} onChange={(parentId) => setDraft({ ...draft, parentId })} />
      <Box>
        <Typography variant="caption" component="p" color="text.secondary" sx={{ mb: 0.5 }}>{t('projectColor')}</Typography>
        <HuePicker label={t('projectColor')} value={draft.color} onChange={(color) => setDraft({ ...draft, color })} />
      </Box>
    </>
  );
};

const useProjectWrites = () => {
  const client = useQueryClient();
  return () => Promise.all(actions.projectWriteInvalidates().map((filter) => client.invalidateQueries(filter)));
};

const CreateProject = ({ parentId, projects, onClose, onCreated }: { parentId: string | null; projects: ProjectNodeList; onClose: () => void; onCreated: (id: string) => void }) => {
  const { t } = useI18n();
  const refresh = useProjectWrites();
  const [draft, setDraft] = useState(() => emptyDraft(parentId));
  const create = useMutation({
    ...actions.createProject,
    onSuccess: async (data) => {
      await refresh();
      onCreated('dryRun' in data ? data.result.id : data.id);
    },
  });
  const taken = new Set(projects.map((project) => project.key));
  return (
    <DialogForm
      onSubmit={() => {
        if (!canSubmit(draft) || create.isPending) return;
        create.mutate({ name: draft.name.trim(), key: draft.key, color: draft.color, parentId: draft.parentId });
      }}
      error={create.error === null ? null : writeErrorMessage(create.error)}
      actions={<>
        <Button onClick={onClose}>{t('cancel')}</Button>
        <Button type="submit" variant="contained" disabled={!canSubmit(draft) || create.isPending}>{t('createProject')}</Button>
      </>}
    >
      <DraftFields draft={draft} setDraft={setDraft} taken={taken} parents={createParentOptions(projects)} />
    </DialogForm>
  );
};

type ProjectNodeList = readonly { id: string; key: string; name: string; color: string; parentId: string | null; isInbox: boolean; version: number }[];

const writeErrorMessage = (error: unknown): Message => errorMessage(error, { conflict: 'projectKeyTaken', precondition_failed: 'projectChangedElsewhere' });

const currentVersionOf = (error: unknown): number | null => {
  if (!(error instanceof ApiError) || error.code !== 'precondition_failed') return null;
  const parsed = z.object({ current: z.object({ version: z.number().int().positive() }) }).safeParse(error.details);
  return parsed.success ? parsed.data.current.version : null;
};

const EditProject = ({ project, projects, onClose, onArchived, onDeleted }: {
  project: ProjectNodeList[number];
  projects: ProjectNodeList;
  onClose: () => void;
  onArchived: (project: ProjectSummary) => void;
  onDeleted: (id: string) => void;
}) => {
  const { t } = useI18n();
  const refresh = useProjectWrites();
  const [draft, setDraft] = useState<ProjectDraft>({ name: project.name, key: project.key, keyEdited: true, parentId: project.parentId, color: project.color });
  const [version, setVersion] = useState(project.version);
  const [confirming, setConfirming] = useState(false);
  const update = useMutation({
    ...actions.updateProject,
    onSuccess: async () => { await refresh(); onClose(); },
    onError: (error) => {
      const current = currentVersionOf(error);
      if (current !== null) setVersion(current);
    },
  });
  const archive = useMutation({ ...actions.archiveProject, onSuccess: async () => { await refresh(); onArchived({ id: project.id, name: project.name }); } });
  const remove = useMutation({ ...actions.deleteProject, onSuccess: async () => { await refresh(); onDeleted(project.id); } });
  const pending = update.isPending || archive.isPending || remove.isPending;
  const others = new Set(projects.filter((candidate) => candidate.id !== project.id).map((candidate) => candidate.key));
  const reset = () => { update.reset(); archive.reset(); remove.reset(); };
  return (
    <DialogForm
      onSubmit={() => {
        if (!canSubmit(draft) || pending) return;
        const input = changedFields(project, draft);
        if (Object.keys(input).length === 0) {
          onClose();
          return;
        }
        reset();
        update.mutate({ id: project.id, version, input });
      }}
      error={update.error !== null ? writeErrorMessage(update.error) : archive.error !== null ? errorMessage(archive.error) : remove.error !== null ? errorMessage(remove.error) : null}
      actions={confirming ? (
        <>
          <Typography variant="body2" sx={{ mr: 'auto' }}>{t('deleteProjectConfirm')}</Typography>
          <Button onClick={() => setConfirming(false)} disabled={pending}>{t('cancel')}</Button>
          <Button color="error" variant="contained" disabled={pending} onClick={() => { reset(); remove.mutate({ id: project.id }); }}>{t('confirmDeleteProject')}</Button>
        </>
      ) : (
        <>
          {project.isInbox ? null : <>
            <Button color="error" disabled={pending} onClick={() => setConfirming(true)}>{t('deleteProject')}</Button>
            <Button disabled={pending} onClick={() => { reset(); archive.mutate({ id: project.id }); }} sx={{ mr: 'auto' }}>{t('archiveProject')}</Button>
          </>}
          <Button onClick={onClose}>{t('cancel')}</Button>
          <Button type="submit" variant="contained" disabled={!canSubmit(draft) || pending}>{t('saveProject')}</Button>
        </>
      )}
    >
      <DraftFields draft={draft} setDraft={setDraft} taken={others} parents={project.isInbox ? [] : editParentOptions(projects, project.id)} />
    </DialogForm>
  );
};

const DialogForm = ({ onSubmit, error, actions: footer, children }: { onSubmit: () => void; error: Message | null; actions: React.ReactNode; children: React.ReactNode }) => {
  const { t } = useI18n();
  return (
    <Box component="form" noValidate onSubmit={(event: React.FormEvent) => { event.preventDefault(); onSubmit(); }}>
      <DialogContent dividers>
        <Stack spacing={2}>
          {children}
          {error === null ? null : <Alert severity="error">{t(error)}</Alert>}
        </Stack>
      </DialogContent>
      <DialogActions sx={{ flexWrap: 'wrap', gap: 1, px: { xs: 2, sm: 3 }, py: 1.5, '& > :not(style) ~ :not(style)': { ml: 0 } }}>{footer}</DialogActions>
    </Box>
  );
};

export const ProjectDialog = ({ mode, onClose, onCreated, onArchived, onDeleted }: ProjectDialogProps) => {
  const titleId = useId();
  const { t } = useI18n();
  const projects = useQuery(actions.projects);
  const items = projects.data?.items;
  const live = mode.kind === 'edit' ? items?.find((project) => project.id === mode.projectId) : undefined;
  const [editing, setEditing] = useState(live);
  if (editing === undefined && live !== undefined) setEditing(live);
  return (
    <Dialog open onClose={onClose} fullWidth maxWidth="sm" aria-labelledby={titleId} slotProps={{ paper: { sx: paperSx } }}>
      <DialogTitle id={titleId} variant="h2">{t(mode.kind === 'create' ? 'newProject' : 'editProject')}</DialogTitle>
      {mode.kind === 'create' && items !== undefined ? <CreateProject parentId={mode.parentId} projects={items} onClose={onClose} onCreated={onCreated} />
        : editing !== undefined ? <EditProject key={editing.id} project={editing} projects={items ?? []} onClose={onClose} onArchived={onArchived} onDeleted={onDeleted} />
        : projects.isError ? <DialogContent><Alert severity="error">{t(errorMessage(projects.error))}</Alert></DialogContent>
        : projects.isPending ? <DialogContent><Typography variant="body2">{t('loading')}</Typography></DialogContent>
        : <DialogContent><Alert severity="error">{t('projectNotFound')}</Alert></DialogContent>}
    </Dialog>
  );
};
