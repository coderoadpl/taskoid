import type { QueryClient } from '@tanstack/react-query';

import { actions } from '../../api.js';
import { newerOf } from '../../lib/versioned-overlay.js';
import type { EpicItem } from './parts.js';

export const writeConfirmedEpic = (queryClient: QueryClient, detailRef: string, epic: EpicItem) => {
  queryClient.setQueryData(actions.epic(detailRef).queryKey, (cached: EpicItem | undefined) => newerOf(cached, epic));
};
