import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { liveInvalidates } from '@taskoid/client';

import { ownWrites } from '../../api.js';
import { LivePresenceContext, type LivePresenceValue } from '../../components/ui/live-presence-context.js';
import { createLive } from './index.web.js';

export const LiveProvider = ({ enabled, children }: { enabled: boolean; children: ReactNode }) => {
  const queryClient = useQueryClient();
  const [core] = useState(() => createLive({
    invalidate: (entityTypes) => {
      for (const filter of liveInvalidates(entityTypes)) void queryClient.invalidateQueries(filter);
    },
    isOwn: (change) => ownWrites.isOwn(change),
  }));
  useEffect(() => {
    if (!enabled) return undefined;
    const onVisibility = () => {
      core.send({ type: 'visibilityChanged', visible: document.visibilityState === 'visible', at: Date.now() });
    };
    core.send({ type: 'startRequested' });
    onVisibility();
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      document.removeEventListener('visibilitychange', onVisibility);
      core.send({ type: 'stopRequested' });
    };
  }, [core, enabled]);

  const presence = useMemo<LivePresenceValue>(() => ({
    subscribe: core.subscribe,
    touchedAt: core.liveSelectors.touchedAt,
    agentActive: core.liveSelectors.agentActive,
  }), [core]);

  return <LivePresenceContext value={presence}>{children}</LivePresenceContext>;
};
