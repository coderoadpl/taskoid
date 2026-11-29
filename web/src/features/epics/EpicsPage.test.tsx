import { epicToWire, toProblem } from '@taskoid/contract';
import { epicProgress, type Epic, type EpicProgress } from '@taskoid/domain';
import { epicFixture } from '@taskoid/domain/epic-fixture.js';
import { createMemoryHistory, createRootRoute, createRoute, createRouter, Outlet, RouterProvider } from '@tanstack/react-router';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { useQuery } from '@tanstack/react-query';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { renderWithProviders } from '../../test/render.js';
import { server } from '../../test/server.js';
import { taskoidLight } from '../../theme/taskoid-tokens.js';
import { actions } from '../../api.js';
import { EpicRestoreSync } from './EpicRestoreSync.js';
import { epicsSelectors, send } from './index.web.js';
import { EpicsPage } from './EpicsPage.js';

const TasksStub = () => {
  const tasks = useQuery(actions.tasks());
  return <p>{tasks.data === undefined ? 'tasks loading' : `tasks: ${tasks.data.items.length}`}</p>;
};

const Root = () => (
  <>
    <Outlet />
    <EpicRestoreSync />
  </>
);

const epicWire = (number: number, patch: Partial<Epic> = {}, progress: EpicProgress = epicProgress([])) => epicToWire(epicFixture(number, patch), progress);


const renderEpics = async () => {
  const rootRoute = createRootRoute({ component: Root });
  const epicsRoute = createRoute({ getParentRoute: () => rootRoute, path: '/app/epics', component: EpicsPage });
  const epicRoute = createRoute({ getParentRoute: () => rootRoute, path: '/app/epics/$epicRef', component: () => <p>epic page</p> });
  const tasksRoute = createRoute({ getParentRoute: () => rootRoute, path: '/app/tasks', component: TasksStub });
  const router = createRouter({
    routeTree: rootRoute.addChildren([epicsRoute, epicRoute, tasksRoute]),
    history: createMemoryHistory({ initialEntries: ['/app/epics'] }),
  });
  await router.load();
  renderWithProviders(<RouterProvider router={router} />);
  return router;
};

const page = (items: unknown[]) => HttpResponse.json({ ok: true, data: { items, nextCursor: null } });

afterEach(() => send({ type: 'undoClosed' }));

describe('EpicsPage', () => {
  it('groups epics by state with closed groups collapsed and links each row to its page', async () => {
    server.use(http.get('/api/v1/epics', () => page([
      epicWire(1, { state: 'completed', name: 'Shipped beta' }),
      epicWire(2, { state: 'active', name: 'Launch hosted beta', targetOn: '2020-01-01' }, {
        total: 4, notStarted: 1, started: 1, completed: 2, cancelled: 0, percent: 50, points: null,
      }),
      epicWire(3, { name: 'Docs site', targetOn: '2999-01-01' }),
    ])));
    const router = await renderEpics();

    expect(await screen.findByText('Launch hosted beta')).toBeInTheDocument();
    expect(screen.getAllByRole('heading', { level: 2 }).map((heading) => heading.textContent)).toEqual(['Active', 'Planned', 'Completed']);
    expect(screen.queryByText('Shipped beta')).not.toBeInTheDocument();
    expect(screen.getByRole('progressbar', { name: 'Progress: 2 of 4 tasks done' })).toHaveAttribute('aria-valuenow', '50');
    expect(screen.getByText('target 1 Jan 2020')).toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', { name: 'Expand Completed' }));
    expect(screen.getByText('Shipped beta')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Collapse Active' }));
    expect(screen.queryByText('Launch hosted beta')).not.toBeInTheDocument();

    await userEvent.click(screen.getByRole('link', { name: 'Docs site' }));
    await waitFor(() => expect(router.state.location.pathname).toBe('/app/epics/E-3'));
  });

  it('shows completed over total points on an index row when the epic is estimated', async () => {
    server.use(http.get('/api/v1/epics', () => page([
      epicWire(1, { state: 'active', name: 'Estimated epic' }, {
        total: 3, notStarted: 1, started: 0, completed: 2, cancelled: 0, percent: 67, points: { total: 8, completed: 5, unestimated: 0 },
      }),
    ])));
    await renderEpics();

    const bar = await screen.findByRole('progressbar', { name: 'Progress: 2 of 3 tasks done' });
    expect(bar.parentElement).toHaveTextContent('5 / 8 pts');
  });

  it('turns a target date overdue once midnight passes without a refetch', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'], shouldAdvanceTime: true });
    try {
      vi.setSystemTime(new Date(2026, 10, 15, 23, 59, 30));
      let reads = 0;
      server.use(http.get('/api/v1/epics', () => {
        reads += 1;
        return page([epicWire(1, { state: 'active', name: 'Due tonight', targetOn: '2026-11-15' })]);
      }));
      await renderEpics();
      const target = await screen.findByText(/^target /);
      expect(target).not.toHaveStyle({ color: taskoidLight.due.overdue });

      await act(() => vi.advanceTimersByTimeAsync(60_000));

      expect(screen.getByText(/^target /)).toHaveStyle({ color: taskoidLight.due.overdue });
      expect(reads).toBe(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('shows the empty state and creates an epic with its color and dates', async () => {
    const bodies: unknown[] = [];
    let created = false;
    server.use(
      http.get('/api/v1/epics', () => page(created ? [epicWire(1, { name: 'Launch', color: 'violet' })] : [])),
      http.post('/api/v1/epics', async ({ request }) => {
        bodies.push(await request.json());
        created = true;
        return HttpResponse.json({ ok: true, data: { epic: epicWire(1, { name: 'Launch' }), tasks: [] } });
      }),
    );
    await renderEpics();

    expect(await screen.findByText(/No epics yet/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'New epic' }));
    await userEvent.type(screen.getByLabelText('Epic name'), 'Launch');
    await userEvent.click(screen.getByRole('radio', { name: 'Violet' }));
    await userEvent.type(screen.getByLabelText('Target'), '2026-12-12');
    await userEvent.click(screen.getByRole('button', { name: 'New epic' }));

    expect(await screen.findByRole('link', { name: 'Launch' })).toBeInTheDocument();
    expect(bodies).toEqual([{ name: 'Launch', color: 'violet', startOn: null, targetOn: '2026-12-12' }]);
    await waitFor(() => expect(screen.getByLabelText('Epic name')).toHaveValue(''));
  });

  it('restores a deleted epic from the Undo toast', async () => {
    let restored = false;
    server.use(
      http.get('/api/v1/epics', () => page(restored ? [epicWire(4, { name: 'Back again' })] : [])),
      http.post('/api/v1/epics/:id/restore', () => {
        restored = true;
        return HttpResponse.json({ ok: true, data: { epic: epicWire(4, { name: 'Back again' }), tasks: [] } });
      }),
    );
    await renderEpics();
    act(() => send({ type: 'epicRemoveSucceeded', id: epicWire(4).id, name: 'Back again', at: Date.now() }));

    const toast = await screen.findByRole('status');
    expect(toast).toHaveTextContent('Deleted “Back again”');
    await userEvent.click(within(toast.parentElement ?? toast).getByRole('button', { name: 'Undo' }));
    expect(await screen.findByRole('link', { name: 'Back again' })).toBeInTheDocument();
    await waitFor(() => expect(epicsSelectors.snapshot().deleted).toBeNull());
  });

  it('closes the Undo toast at the 10 s deadline even while it is hovered', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'], shouldAdvanceTime: true });
    try {
      server.use(http.get('/api/v1/epics', () => page([])));
      await renderEpics();
      act(() => send({ type: 'epicRemoveSucceeded', id: epicWire(4).id, name: 'Hovered', at: Date.now() }));

      const toast = await screen.findByRole('status');
      fireEvent.mouseEnter(toast);
      await act(() => vi.advanceTimersByTimeAsync(10_000));
      await waitFor(() => expect(screen.queryByRole('status')).not.toBeInTheDocument());
    } finally {
      vi.useRealTimers();
    }
  });

  it('refreshes the task lists when a restore finishes after the user has left the index', async () => {
    let taskReads = 0;
    let releaseRestore: () => void = () => undefined;
    const restoreHeld = new Promise<void>((resolve) => {
      releaseRestore = resolve;
    });
    server.use(
      http.get('/api/v1/epics', () => page([])),
      http.get('/api/v1/tasks', () => {
        taskReads += 1;
        return HttpResponse.json({ ok: true, data: { items: [], nextCursor: null } });
      }),
      http.post('/api/v1/epics/:id/restore', async () => {
        await restoreHeld;
        return HttpResponse.json({ ok: true, data: { epic: epicWire(4, { name: 'Back again' }), tasks: [] } });
      }),
    );
    const router = await renderEpics();
    act(() => send({ type: 'epicRemoveSucceeded', id: epicWire(4).id, name: 'Back again', at: Date.now() }));

    const toast = await screen.findByRole('status');
    await userEvent.click(within(toast.parentElement ?? toast).getByRole('button', { name: 'Undo' }));
    await act(() => router.navigate({ to: '/app/tasks' }));
    expect(await screen.findByText('tasks: 0')).toBeInTheDocument();
    expect(taskReads).toBe(1);
    releaseRestore();

    await waitFor(() => expect(taskReads).toBe(2));
  });

  it('offers no Undo when the index opens after the 10 s window has run out', async () => {
    server.use(http.get('/api/v1/epics', () => page([epicWire(1, { name: 'Still here' })])));
    send({ type: 'epicRemoveSucceeded', id: epicWire(4).id, name: 'Gone for good', at: Date.now() - 10_001 });
    await renderEpics();

    expect(await screen.findByText('Still here')).toBeInTheDocument();
    expect(screen.queryByText('Deleted “Gone for good”')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Undo' })).not.toBeInTheDocument();
  });

  it('keeps the toast open with the failure when Undo cannot restore the epic', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'], shouldAdvanceTime: true });
    try {
      server.use(
        http.get('/api/v1/epics', () => page([])),
        http.post('/api/v1/epics/:id/restore', () => HttpResponse.json(
          toProblem({ code: 'conflict', message: 'conflict' }, { instance: '/api/test', requestId: 'test-request' }),
          { status: 409, headers: { 'content-type': 'application/problem+json' } },
        )),
      );
      await renderEpics();
      act(() => send({ type: 'epicRemoveSucceeded', id: epicWire(4).id, name: 'Stuck', at: Date.now() }));

      const toast = await screen.findByRole('status');
      await userEvent.click(within(toast.parentElement ?? toast).getByRole('button', { name: 'Undo' }));
      await waitFor(() => expect(toast).toHaveTextContent('A conflicting change happened'));
      await act(() => vi.advanceTimersByTimeAsync(15_000));
      expect(screen.getByRole('status')).toHaveTextContent('A conflicting change happened');

      await userEvent.click(screen.getByRole('button', { name: 'Dismiss' }));
      await waitFor(() => expect(screen.queryByRole('status')).not.toBeInTheDocument());
    } finally {
      vi.useRealTimers();
    }
  });
});
