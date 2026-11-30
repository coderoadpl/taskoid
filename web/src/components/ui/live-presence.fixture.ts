import type { LivePresenceValue } from './live-presence-context.js';

export const fakePresence = () => {
  const listeners = new Set<() => void>();
  const touched = new Map<string, number>();
  const agents = new Set<string>();
  const value: LivePresenceValue = {
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    touchedAt: (id) => touched.get(id) ?? null,
    agentActive: (id) => agents.has(id),
  };
  const notify = () => {
    for (const listener of listeners) listener();
  };
  return { value, touched, agents, notify };
};
