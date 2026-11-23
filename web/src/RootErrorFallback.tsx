import { Box, Button, Paper, Typography } from '@mui/material';

import { ApiError } from '@taskoid/client';

import { activeTraceId } from './observability.js';

const headingFor = (error: unknown): string => {
  if (!(error instanceof ApiError)) return 'Something went wrong';
  switch (error.appError.code) {
    case 'auth_required':
    case 'unauthorized':
      return 'Your session has ended';
    case 'insufficient_scope':
    case 'forbidden':
      return 'You do not have access';
    case 'not_found':
      return 'Nothing here';
    case 'workspace_not_found':
      return 'Unknown workspace';
    case 'payload_too_large':
    case 'idempotency_key_reused':
    case 'validation':
      return 'That request was invalid';
    case 'idempotency_in_progress':
    case 'precondition_failed':
    case 'cursor_expired':
    case 'conflict':
      return 'A conflicting change happened';
    case 'rate_limited':
    case 'unavailable':
      return 'The service is temporarily unavailable';
    case 'proposal_required':
      return 'A proposal is required';
    case 'sensitive_content_rejected':
      return 'Sensitive content was rejected';
    case 'quota_exceeded':
      return 'The workspace quota was exceeded';
    case 'internal':
      return 'Something went wrong';
  }
};

const detailFor = (error: unknown): string =>
  error instanceof ApiError ? error.detail : 'An unexpected error interrupted the page.';

interface RootErrorFallbackProps {
  error: unknown;
  traceId: string | undefined;
}

/**
 * Presentational fallback for the root error boundary. Shows the taxonomy-aware
 * message and, whenever tracing is active, the trace id so a user can paste it
 * into a support request; it is simply absent when tracing is not configured.
 */
export const RootErrorFallback = ({ error, traceId }: RootErrorFallbackProps) => (
  <Box sx={{ minHeight: '100vh', display: 'grid', placeItems: 'center', p: '1.5rem' }}>
    <Paper
      variant="outlined"
      role="alert"
      sx={{ width: '100%', maxWidth: '23rem', px: '1.8rem', pt: '2rem', pb: '1.6rem' }}
    >
      <Typography variant="h1" sx={{ mb: '0.4rem' }}>
        {headingFor(error)}
      </Typography>
      <Typography variant="body2" sx={{ mb: '1.4rem' }}>
        {detailFor(error)}
      </Typography>
      {traceId === undefined ? null : (
        <Typography variant="caption" component="p" sx={{ mb: '1.4rem' }}>
          Trace ID: <code>{traceId}</code>
        </Typography>
      )}
      <Button variant="contained" fullWidth onClick={() => window.location.reload()}>
        reload
      </Button>
    </Paper>
  </Box>
);

/** Render-prop entry for the boundary: binds the live trace id. */
export const renderRootErrorFallback = (error: unknown) => (
  <RootErrorFallback error={error} traceId={activeTraceId()} />
);
