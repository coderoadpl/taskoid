import { createContext, useContext, useSyncExternalStore } from 'react';

export interface LivePresenceValue {
  subscribe(listener: () => void): () => void;
  touchedAt(id: string): number | null;
  agentActive(id: string): boolean;
}

export const LivePresenceContext = createContext<LivePresenceValue | null>(null);

const NEVER = () => () => undefined;

export const useLivePresence = (id: string | undefined) => {
  const live = useContext(LivePresenceContext);
  const subscribe = live?.subscribe ?? NEVER;
  const touchedAt = useSyncExternalStore(subscribe, () => (id === undefined || live === null ? null : live.touchedAt(id)));
  const agent = useSyncExternalStore(subscribe, () => id !== undefined && live !== null && live.agentActive(id));
  return { touchedAt, agent };
};
