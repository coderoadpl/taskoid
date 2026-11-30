import { useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { liveInvalidates } from '@taskoid/client';

import { actions, ownWrites } from '../../api.js';
import { LivePresenceContext, type LivePresenceValue } from '../../components/ui/live-presence-context.js';
import { createLive } from './index.web.js';

export const LiveProvider = ({ enabled, children }: { enabled: boolean; children: ReactNode }) => {
  const queryClient = useQueryClient();
  const ownActorId = useRef<string | null>(null);
  const [core] = useState(() => createLive({
    invalidate: (entityTypes) => {
      for (const filter of liveInvalidates(entityTypes)) void queryClient.invalidateQueries(filter);
    },
    isOwn: (change) => ownWrites.isOwn(change, ownActorId.current),
  }));
  const phase = useSyncExternalStore(core.subscribe, core.liveSelectors.phase);
  const me = useQuery({ ...actions.currentMe, enabled: enabled && (phase === 'live' || phase === 'polling') });
  useEffect(() => {
    ownActorId.current = me.data?.actor.id ?? null;
  }, [me.data]);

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
