import { useEffect, useRef, useSyncExternalStore } from 'react';
import { useQueryClient } from '@tanstack/react-query';

import { epicsSelectors, subscribe } from './index.web.js';

export const EpicRestoreSync = () => {
  const queryClient = useQueryClient();
  const { committedRev } = useSyncExternalStore(subscribe, epicsSelectors.snapshot);
  const seenRev = useRef(committedRev);

  useEffect(() => {
    if (committedRev === seenRev.current) return;
    seenRev.current = committedRev;
    for (const filter of epicsSelectors.invalidates()) void queryClient.invalidateQueries(filter);
  }, [committedRev, queryClient]);

  return null;
};
