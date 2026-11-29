import { useI18n } from './i18n/locale.js';
import { Box, Button, Paper, Typography } from '@mui/material';

import { errorHeading } from './i18n/errors.js';

import { useEffect } from 'react';
import type { ErrorComponentProps } from '@tanstack/react-router';

import { activeTraceId, reportError } from './observability.js';

interface RootErrorFallbackProps {
  error: unknown;
  traceId: string | undefined;
}

/**
 * Presentational fallback for the root error boundary. Shows the taxonomy-aware
 * message and, whenever tracing is active, the trace id so a user can paste it
 * into a support request; it is simply absent when tracing is not configured.
 */
export const RootErrorFallback = ({ error, traceId }: RootErrorFallbackProps) => {
  const { t } = useI18n();
  const heading = errorHeading(error);
  return (
    <Box sx={{ minHeight: '100vh', display: 'grid', placeItems: 'center', p: '1.5rem' }}>
      <Paper
        variant="outlined"
        role="alert"
        sx={{ width: '100%', maxWidth: '23rem', px: '1.8rem', pt: '2rem', pb: '1.6rem' }}
      >
        <Typography variant="h1" sx={{ mb: '0.4rem' }}>
          {t(heading)}
        </Typography>
        <Typography variant="body2" sx={{ mb: '1.4rem' }}>
          {t(heading === 'unauthorizedError' ? 'expiredSessionDetail' : heading === 'unexpected' ? 'unexpectedDetail' : 'tryAgainDetail')}
        </Typography>
        {traceId === undefined ? null : (
          <Typography variant="caption" component="p" sx={{ mb: '1.4rem' }}>
            {t('traceId')} <code>{traceId}</code>
          </Typography>
        )}
        <Button variant="contained" fullWidth onClick={() => window.location.reload()}>
          {t('reload')}
        </Button>
      </Paper>
    </Box>
  );
};

/** Render-prop entry for the boundary: binds the live trace id. */
export const renderRootErrorFallback = (error: unknown) => (
  <RootErrorFallback error={error} traceId={activeTraceId()} />
);

export const RouteErrorFallback = ({ error }: ErrorComponentProps) => {
  useEffect(() => reportError(error), [error]);
  return renderRootErrorFallback(error);
};
