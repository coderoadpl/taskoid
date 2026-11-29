import { useEffect, useState, useSyncExternalStore } from 'react';
import { Button, IconButton, Snackbar } from '@mui/material';
import { useQueryClient } from '@tanstack/react-query';
import { X } from 'lucide-react';

import { errorMessage } from '../../i18n/errors.js';
import { useI18n } from '../../i18n/locale.js';
import { epicsSelectors, send, subscribe } from './index.web.js';

export const DeletedEpicSnackbar = () => {
  const { t, f } = useI18n();
  const queryClient = useQueryClient();
  const state = useSyncExternalStore(subscribe, epicsSelectors.snapshot);
  const [mountedAt] = useState(() => Date.now());
  const offer = epicsSelectors.undoOffer(mountedAt);

  useEffect(() => {
    if (state.committedRev === 0) return;
    for (const filter of epicsSelectors.invalidates()) void queryClient.invalidateQueries(filter);
  }, [state.committedRev, queryClient]);

  const message = offer === null ? '' : offer.failure === null ? f.epicDeleted(offer.name) : t(errorMessage(offer.failure.error));

  return (
    <Snackbar
      open={offer !== null}
      autoHideDuration={offer?.remainingMs ?? null}
      onClose={(_event, reason) => {
        if (reason !== 'clickaway') send({ type: 'undoClosed' });
      }}
      anchorOrigin={{ vertical: 'bottom', horizontal: 'center' }}
      sx={{ bottom: 24, left: { md: 'calc(50% + var(--taskoid-sidebar-width, 0px) / 2)' } }}
      message={message}
      slotProps={{ content: { role: 'status', 'aria-live': 'polite' } }}
      action={
        <>
          <Button size="small" disabled={offer?.restoring ?? true} onClick={() => send({ type: 'undoRequested' })}>
            {t('undoAction')}
          </Button>
          <IconButton size="small" aria-label={t('dismiss')} onClick={() => send({ type: 'undoClosed' })}>
            <X size={16} strokeWidth={1.8} aria-hidden />
          </IconButton>
        </>
      }
    />
  );
};
