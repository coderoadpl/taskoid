import { act, waitFor } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { describe, expect, it, vi } from 'vitest';
import { API_PATHS } from '@taskoid/contract';

import { actions, ownWrites } from '../../api.js';
import { TaskList, TaskRow } from '../../components/ui/TaskRow.js';
import { renderWithProviders } from '../../test/render.js';
import { server } from '../../test/server.js';
import { LiveCount } from './LiveCount.js';
import { LiveProvider } from './LiveProvider.js';

const ME = 'act_01kc000000e008000000000001';
const AGENT = 'act_01kc000000e008000000000002';
const PROJECT = 'prj_01kc000000e008000000000001';
const AGENT_TASK = 'tsk_01kc000000e008000000000001';
const MY_TASK = 'tsk_01kc000000e008000000000002';
const OTHER_TAB_TASK = 'tsk_01kc000000e008000000000003';

class ControlledSource {
  static last: ControlledSource | null = null;
  readyState = 1;
  onerror: ((event: Event) => void) | null = null;
  readonly listeners = new Map<string, (event: MessageEvent) => void>();
  constructor(readonly url: string) {
    ControlledSource.last = this;
  }
  addEventListener(type: string, listener: (event: MessageEvent) => void) {
    this.listeners.set(type, listener);
  }
  close() {
    this.readyState = 2;
  }
  emit(type: string, data: unknown) {
    act(() => {
      this.listeners.get(type)?.(new MessageEvent(type, { data: JSON.stringify(data) }));
    });
  }
}

const change = (seq: string, entityId: string, actorId: string, actorKind: 'human' | 'agent') => ({
  seq, entityType: 'task', entityId, action: 'update', at: new Date().toISOString(), actorId, actorKind, projectId: PROJECT, taskIds: [],
});

describe('LiveProvider', () => {
  it('streams changes into invalidations, flashes everything this tab did not write, pulses agents and closes on unmount', async () => {
    vi.stubGlobal('EventSource', ControlledSource);
    let meReads = 0;
    let releaseMe: () => void = () => undefined;
    const meHeld = new Promise<void>((resolve) => {
      releaseMe = resolve;
    });
    server.use(http.get('*/api/v1/me', async () => {
      meReads += 1;
      await meHeld;
      return HttpResponse.json({ ok: true, data: {
        user: { id: 'u1' }, email: 'me@taskoid.test', name: 'Me', emailVerified: true,
        actor: { id: ME, kind: 'human', displayName: 'Mira Owner' },
        workspace: { id: 'wsp_01kc000000e008000000000001', name: 'Acme', slug: 'acme', timezone: 'UTC', weekStart: 1, locale: 'en' },
        inboxProjectId: PROJECT, scopes: [],
      } });
    }), http.patch('*/api/v1/tasks/:id', () => HttpResponse.json({ ok: true, data: {} })));
    const view = renderWithProviders(
      <LiveProvider enabled>
        <LiveCount id={PROJECT}><span>3</span></LiveCount>
        <TaskList>
          <TaskRow title="Agent task" shortcutId={AGENT_TASK} />
          <TaskRow title="My task" shortcutId={MY_TASK} />
          <TaskRow title="Other tab task" shortcutId={OTHER_TAB_TASK} />
        </TaskList>
      </LiveProvider>,
    );
    const invalidate = vi.spyOn(view.queryClient, 'invalidateQueries');
    const source = ControlledSource.last;
    if (source === null) throw new Error('Expected a live stream');
    expect(source.url).toBe(API_PATHS.eventsStream);
    expect(meReads).toBe(0);

    source.emit('ready', { seq: '5' });
    await waitFor(() => expect(invalidate).toHaveBeenCalledWith({ queryKey: [] }));
    releaseMe();
    await waitFor(() => expect(view.queryClient.getQueryState(actions.currentMe.queryKey)?.status).toBe('success'));
    expect(meReads).toBe(1);

    await ownWrites.fetch(`/api/v1/tasks/${MY_TASK}`, { method: 'PATCH', body: JSON.stringify({ title: 'Mine' }) });
    source.emit('change', change('6', MY_TASK, ME, 'human'));
    source.emit('change', change('7', AGENT_TASK, AGENT, 'agent'));
    source.emit('change', change('8', OTHER_TAB_TASK, ME, 'human'));
    const agentRow = view.getByText('Agent task').closest('li');
    const myRow = view.getByText('My task').closest('li');
    const otherTabRow = view.getByText('Other tab task').closest('li');
    await waitFor(() => expect(agentRow?.querySelector('[data-live-flash]')).not.toBeNull());
    expect(otherTabRow?.querySelector('[data-live-flash]')).not.toBeNull();
    expect(myRow?.querySelector('[data-live-flash]')).toBeNull();
    expect(view.container.querySelectorAll('[data-agent-pulse]')).toHaveLength(2);
    await waitFor(() => expect(invalidate).toHaveBeenCalled());

    view.unmount();
    expect(source.readyState).toBe(2);
  });

  it('stays closed while the workspace is unknown', () => {
    vi.stubGlobal('EventSource', ControlledSource);
    ControlledSource.last = null;
    renderWithProviders(<LiveProvider enabled={false}><LiveCount id={PROJECT}><span>3</span></LiveCount></LiveProvider>);
    expect(ControlledSource.last).toBeNull();
  });
});
