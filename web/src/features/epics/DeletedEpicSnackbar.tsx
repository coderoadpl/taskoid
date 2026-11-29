import { useEffect, useState, useSyncExternalStore } from 'react';
import { Button, IconButton, Snackbar } from '@mui/material';
import { X } from 'lucide-react';

import { errorMessage } from '../../i18n/errors.js';
import { useI18n } from '../../i18n/locale.js';
import { epicsSelectors, send, subscribe, UNDO_WINDOW_MS } from './index.web.js';

export const DeletedEpicSnackbar = () => {
  const { t, f } = useI18n();
  const state = useSyncExternalStore(subscribe, epicsSelectors.snapshot);
  const [now, setNow] = useState(() => Date.now());
  const deadline = state.deleted === null ? null : state.deleted.at + UNDO_WINDOW_MS;
  const offer = epicsSelectors.undoOffer(now);

  useEffect(() => {
    if (deadline === null) return;
    const timer = setTimeout(() => setNow(Date.now()), Math.max(0, deadline - Date.now()));
    return () => clearTimeout(timer);
  }, [deadline]);

  const message = offer === null ? '' : offer.failure === null ? f.epicDeleted(offer.name) : t(errorMessage(offer.failure.error));

  return (
    <Snackbar
      open={offer !== null}
      onClose={(_event, reason) => {
        if (reason !== 'clickaway') send({ type: 'undoClosed' });
      }}
      anchorOrigin={{ vertical: 'bottom', horizontal: 'center' }}
      sx={{ bottom: 24, left: { md: 'calc(50% + var(--taskoid-sidebar-width, 0px) / 2)' } }}
      message={message}
      slotProps={{ content: { role: 'status', 'aria-live': 'polite' } }}
      action={
        <>
          <Button size="small" disabled={!(offer?.canUndo ?? false)} onClick={() => send({ type: 'undoRequested', at: Date.now() })}>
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
