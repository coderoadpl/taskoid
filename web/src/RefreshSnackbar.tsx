import { useSyncExternalStore } from 'react';
import { IconButton, Snackbar } from '@mui/material';
import { X } from 'lucide-react';

import { refreshToastStore } from './refresh-toast.js';

/** Renders the QueryCache refresh-failure notice while stale data stays on screen. */
export const RefreshSnackbar = () => {
  const toast = useSyncExternalStore(refreshToastStore.subscribe, refreshToastStore.snapshot);

  return (
    <Snackbar
      open={toast !== null}
      autoHideDuration={6000}
      onClose={() => refreshToastStore.dismiss()}
      anchorOrigin={{ vertical: 'bottom', horizontal: 'center' }}
      sx={{ bottom: 24, left: { md: 'calc(50% + var(--taskoid-sidebar-width, 0px) / 2)' } }}
      message={toast === null ? '' : `couldn't refresh — ${toast.message}`}
      slotProps={{ content: { role: 'status', 'aria-live': 'polite' } }}
      action={
        <IconButton size="small" aria-label="Dismiss" onClick={() => refreshToastStore.dismiss()}>
          <X size={16} strokeWidth={1.8} aria-hidden />
        </IconButton>
      }
    />
  );
};
