import { useI18n } from './i18n/locale.js';
import { useSyncExternalStore } from 'react';
import { IconButton, Snackbar } from '@mui/material';
import { X } from 'lucide-react';

import { refreshToastStore } from './lib/refresh-toast.js';

/** Renders the QueryCache refresh-failure notice while stale data stays on screen. */
export const RefreshSnackbar = () => {
  const { t, f } = useI18n();
  const toast = useSyncExternalStore(refreshToastStore.subscribe, refreshToastStore.snapshot);

  return (
    <Snackbar
      open={toast !== null}
      autoHideDuration={6000}
      onClose={() => refreshToastStore.dismiss()}
      anchorOrigin={{ vertical: 'bottom', horizontal: 'center' }}
      sx={{ bottom: 24, left: { md: 'calc(50% + var(--taskoid-sidebar-width, 0px) / 2)' } }}
      message={toast === null ? '' : f.refreshFailure(t(toast.message))}
      slotProps={{ content: { role: 'status', 'aria-live': 'polite' } }}
      action={
        <IconButton size="small" aria-label={t('dismiss')} onClick={() => refreshToastStore.dismiss()}>
          <X size={16} strokeWidth={1.8} aria-hidden />
        </IconButton>
      }
    />
  );
};
