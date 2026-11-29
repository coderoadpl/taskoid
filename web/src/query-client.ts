import { MutationCache, QueryCache, QueryClient } from '@tanstack/react-query';

import { ApiError } from '@taskoid/client';

import { errorMessage } from './i18n/errors.js';
import { reportError } from './observability.js';
import { refreshToastStore } from './lib/refresh-toast.js';

const MAX_RETRIES = 3;

const queryCache = new QueryCache({
  onError: (error, query) => {
    reportError(error);
    if (query.state.data === undefined) return;
    refreshToastStore.show(errorMessage(error));
  },
});

/**
 * The one QueryClient, created at module scope. Application code reaches it via
 * `useQueryClient()`; only the composition root imports this singleton.
 */
export const queryClient = new QueryClient({
  queryCache,
  mutationCache: new MutationCache({ onError: (error) => reportError(error) }),
  defaultOptions: {
    queries: {
      staleTime: 30_000,
      gcTime: 5 * 60_000,
      retry: (failureCount, error) => {
        if (failureCount >= MAX_RETRIES) return false;
        if (error instanceof ApiError) return error.appError.code === 'internal';
        return true;
      },
    },
  },
});
