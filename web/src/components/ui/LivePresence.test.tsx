import { act, render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import { BoardCard } from './BoardCard.js';
import { LivePresenceContext, type LivePresenceValue } from './live-presence-context.js';
import { TaskList, TaskRow } from './TaskRow.js';

const fakePresence = () => {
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
  const notify = () => act(() => {
    for (const listener of listeners) listener();
  });
  return { value, touched, agents, notify };
};

describe('live presence marks', () => {
  it('flashes a row once per change and shows the agent pulse while the agent is active', () => {
    const presence = fakePresence();
    const { container } = render(
      <LivePresenceContext value={presence.value}>
        <TaskList>
          <TaskRow title="Watched" shortcutId="tsk_1" />
          <TaskRow title="Quiet" shortcutId="tsk_2" />
          <TaskRow title="Ghost" />
        </TaskList>
      </LivePresenceContext>,
    );
    expect(container.querySelector('[data-live-flash]')).toBeNull();

    presence.touched.set('tsk_1', 10);
    presence.agents.add('tsk_1');
    presence.notify();
    const flash = container.querySelector('[data-live-flash]');
    expect(flash).not.toBeNull();
    expect(container.querySelectorAll('[data-agent-pulse]')).toHaveLength(1);
    expect(screen.getByText('Watched').closest('li')?.textContent).toContain('An agent is working here');

    presence.touched.set('tsk_1', 20);
    presence.notify();
    expect(container.querySelector('[data-live-flash]')).not.toBe(flash);

    presence.touched.clear();
    presence.agents.clear();
    presence.notify();
    expect(container.querySelector('[data-live-flash]')).toBeNull();
    expect(container.querySelector('[data-agent-pulse]')).toBeNull();
  });

  it('marks a board card the same way and renders nothing without a live provider', () => {
    const presence = fakePresence();
    presence.touched.set('tsk_3', 1);
    presence.agents.add('tsk_3');
    const live = render(
      <LivePresenceContext value={presence.value}>
        <ul><BoardCard title="Card" shortcutId="tsk_3" /></ul>
      </LivePresenceContext>,
    );
    expect(live.container.querySelector('[data-live-flash]')).not.toBeNull();
    expect(live.container.querySelector('[data-agent-pulse]')).not.toBeNull();
    live.unmount();

    const bare = render(<ul><BoardCard title="Card" shortcutId="tsk_3" /></ul>);
    expect(bare.container.querySelector('[data-live-flash]')).toBeNull();
    expect(bare.container.querySelector('[data-agent-pulse]')).toBeNull();
  });
});
