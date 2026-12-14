import { useId, useState } from 'react';
import { Alert, Box, Button, Dialog, DialogActions, DialogContent, DialogTitle, IconButton, MenuItem, Stack, TextField, Typography } from '@mui/material';
import { styled } from '@mui/material/styles';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Unlink2 } from 'lucide-react';
import { z } from 'zod';
import { ApiError } from '@taskoid/client';
import { relationKindSchema } from '@taskoid/domain';
import type { TaskRelationCreateInput } from '@taskoid/contract';
import { actions } from '../../api.js';
import { errorMessage } from '../../i18n/errors.js';
import { useI18n } from '../../i18n/locale.js';
import type { Message } from '../../lib/copy.js';
import { tk } from '../../theme/taskoid-theme.js';

const RelationRow = styled('li')(({ theme }) => ({
  display: 'flex', alignItems: 'center', gap: 8, padding: '8px 0',
  borderBottom: '1px solid ' + tk(theme).divider,
}));

const kindLabels: Record<TaskRelationCreateInput['kind'], Message> = {
  blocks: 'relationBlocks', blocked_by: 'relationBlockedBy', relates_to: 'relationRelated', duplicate_of: 'relationDuplicates',
};
const reasonSchema = z.object({ reason: z.string() });
const relationError = (error: unknown): Message => error instanceof ApiError && error.appError.code === 'conflict'
  && reasonSchema.safeParse(error.appError.details).data?.reason === 'relation_cycle' ? 'relationCycle' : errorMessage(error);

export const TaskRelationsDialog = ({ task, onClose }: { task: { id: string; ref: string; title: string }; onClose: () => void }) => {
  const titleId = useId();
  const { t, f } = useI18n();
  const client = useQueryClient();
  const [ref, setRef] = useState('');
  const [kind, setKind] = useState<TaskRelationCreateInput['kind']>('relates_to');
  const relations = useQuery(actions.taskRelations(task.id));
  const refresh = () => Promise.all(actions.taskRelationWriteInvalidates().map((filter) => client.invalidateQueries(filter)));
  const add = useMutation({ ...actions.addTaskRelation, onSuccess: () => { setRef(''); return refresh(); } });
  const remove = useMutation({ ...actions.deleteTaskRelation, onSuccess: refresh });
  const pending = add.isPending || remove.isPending;
  const error = add.error ?? remove.error;
  return (
    <Dialog open onClose={onClose} fullWidth maxWidth="sm" aria-labelledby={titleId} slotProps={{ paper: { sx: { m: { xs: 2, sm: 4 }, width: { xs: 'calc(100% - 32px)', sm: 'calc(100% - 64px)' } } } }}>
      <DialogTitle id={titleId}>{t('taskRelations')}</DialogTitle>
      <DialogContent dividers>
        <Stack spacing={2}>
          <Typography variant="body2" color="text.secondary" sx={{ overflowWrap: 'anywhere' }}>{task.ref} · {task.title}</Typography>
          {relations.isPending ? <Typography variant="body2">{t('loading')}</Typography> : null}
          {relations.isError ? <Alert severity="error">{t(errorMessage(relations.error))}</Alert> : null}
          {relations.data?.relations.length === 0 ? <Typography variant="body2" color="text.secondary">{t('noTaskRelations')}</Typography> : null}
          {relations.data && relations.data.relations.length > 0 ? (
            <Box component="ul" sx={{ listStyle: 'none', p: 0, m: 0 }}>
              {relations.data.relations.map((relation) => {
                const label = t(relation.kind === 'duplicate_of' && relation.direction === 'incoming' ? 'relationDuplicatedBy' : kindLabels[relation.kind]);
                return (
                  <RelationRow key={relation.id}>
                    <Box sx={{ flex: 1, minWidth: 0, overflowWrap: 'anywhere' }}>
                      <Typography variant="body2">{relation.task.ref} · {relation.task.title}</Typography>
                      <Typography variant="caption" color="text.secondary">{label} · {t(relation.task.statusCategory)}</Typography>
                    </Box>
                    <IconButton aria-label={f.removeRelation(relation.task.ref, label)} disabled={pending} onClick={() => {
                      add.reset();
                      remove.mutate({ id: task.id, relationId: relation.id });
                    }}><Unlink2 size={16} aria-hidden /></IconButton>
                  </RelationRow>
                );
              })}
            </Box>
          ) : null}
          {error ? <Alert severity="error">{t(relationError(error))}</Alert> : null}
          <Stack component="form" direction={{ xs: 'column', sm: 'row' }} spacing={1} onSubmit={(event) => {
            event.preventDefault();
            const target = ref.trim();
            if (pending || target === '') return;
            remove.reset();
            add.mutate({ id: task.id, ref: target, kind });
          }}>
            <TextField select size="small" label={t('relationKind')} value={kind} onChange={(event) => {
              const selected = relationKindSchema.safeParse(event.target.value);
              if (selected.success) setKind(selected.data);
            }} sx={{ flex: 1, minWidth: 150 }}>
              {relationKindSchema.options.map((option) => <MenuItem key={option} value={option}>{t(kindLabels[option])}</MenuItem>)}
            </TextField>
            <TextField size="small" label={t('relatedTaskRef')} value={ref} onChange={(event) => setRef(event.target.value)} sx={{ flex: 1, minWidth: 0 }} />
            <Button type="submit" variant="contained" disabled={pending || ref.trim() === ''} sx={{ flexShrink: 0 }}>{t('addRelation')}</Button>
          </Stack>
        </Stack>
      </DialogContent>
      <DialogActions><Button onClick={onClose}>{t('closeRelations')}</Button></DialogActions>
    </Dialog>
  );
};
