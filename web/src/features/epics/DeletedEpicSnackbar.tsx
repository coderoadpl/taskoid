import { useSyncExternalStore } from 'react';
import { Button, IconButton, Snackbar } from '@mui/material';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { X } from 'lucide-react';

import { actions } from '../../api.js';
import { useI18n } from '../../i18n/locale.js';
import { deletedEpicStore } from './deleted-epic.js';

const UNDO_WINDOW_MS = 10_000;

export const DeletedEpicSnackbar = () => {
  const { t, f } = useI18n();
  const queryClient = useQueryClient();
  const deleted = useSyncExternalStore(deletedEpicStore.subscribe, deletedEpicStore.snapshot);
  const restore = useMutation({
    ...actions.restoreEpic,
    onSettled: () => {
      for (const filter of actions.epicWriteInvalidates()) void queryClient.invalidateQueries(filter);
    },
  });

  return (
    <Snackbar
      open={deleted !== null}
      autoHideDuration={UNDO_WINDOW_MS}
      onClose={(_event, reason) => {
        if (reason !== 'clickaway') deletedEpicStore.dismiss();
      }}
      anchorOrigin={{ vertical: 'bottom', horizontal: 'center' }}
      sx={{ bottom: 24, left: { md: 'calc(50% + var(--taskoid-sidebar-width, 0px) / 2)' } }}
      message={deleted === null ? '' : f.epicDeleted(deleted.name)}
      slotProps={{ content: { role: 'status', 'aria-live': 'polite' } }}
      action={
        <>
          <Button
            size="small"
            disabled={restore.isPending}
            onClick={() => {
              if (deleted === null) return;
              restore.mutate({ id: deleted.id }, { onSuccess: () => deletedEpicStore.dismiss() });
            }}
          >
            {t('undoAction')}
          </Button>
          <IconButton size="small" aria-label={t('dismiss')} onClick={() => deletedEpicStore.dismiss()}>
            <X size={16} strokeWidth={1.8} aria-hidden />
          </IconButton>
        </>
      }
    />
  );
};
