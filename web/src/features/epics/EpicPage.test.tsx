import { epicToWire } from '@taskoid/contract';
import { epicProgress, type Epic, type EpicProgress } from '@taskoid/domain';
import { epicFixture } from '@taskoid/domain/epic-fixture.js';
import { createMemoryHistory, createRootRoute, createRoute, createRouter, Outlet, RouterProvider, useParams } from '@tanstack/react-router';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { afterEach, describe, expect, it } from 'vitest';

import { projectListItemToWire, taskListItem, toProblem } from '@taskoid/contract';
import { taskFixture } from '@taskoid/domain/task-fixture.js';

import { renderWithProviders } from '../../test/render.js';
import { server } from '../../test/server.js';
import { deletedEpicStore } from './deleted-epic.js';
import { EpicPage } from './EpicPage.js';

const epicWire = (number: number, patch: Partial<Epic> = {}, progress: EpicProgress = epicProgress([])) => epicToWire(epicFixture(number, patch), progress);


const EpicRoute = () => {
  const epicRef = useParams({ strict: false, select: (params) => params.epicRef ?? '' });
  return <EpicPage epicRef={epicRef} />;
};

const renderEpic = async (ref = 'E-1') => {
  const rootRoute = createRootRoute({ component: Outlet });
  const epicsRoute = createRoute({ getParentRoute: () => rootRoute, path: '/app/epics', component: () => <p>epics index</p> });
  const epicRoute = createRoute({ getParentRoute: () => rootRoute, path: '/app/epics/$epicRef', component: EpicRoute });
  const router = createRouter({
    routeTree: rootRoute.addChildren([epicsRoute, epicRoute]),
    history: createMemoryHistory({ initialEntries: [`/app/epics/${ref}`] }),
  });
  await router.load();
  renderWithProviders(<RouterProvider router={router} />);
  return router;
};

const ok = (data: unknown, init?: ResponseInit) => HttpResponse.json({ ok: true, data }, init);
const problem = (code: 'conflict' | 'not_found', details?: Record<string, unknown>) =>
  HttpResponse.json(
    toProblem({ code, message: code, ...(details === undefined ? {} : { details }) }, { instance: '/api/test', requestId: 'test-request' }),
    { status: code === 'conflict' ? 409 : 404, headers: { 'content-type': 'application/problem+json' } },
  );

const project = projectListItemToWire({
  id: taskFixture().projectId, tenantId: 't-acme', parentId: null, key: 'TKD', name: 'Taskoid', description: '', color: 'cyan', icon: null,
  sensitivity: 'normal', estimateScheme: 'count', isInbox: false, archivedAt: null, deletedAt: null,
  createdAt: '2026-11-01T00:00:00.000Z', updatedAt: '2026-11-01T00:00:00.000Z', version: 1,
});

const linked = (n: number, patch: Parameters<typeof taskFixture>[0]) =>
  taskListItem(taskFixture({ id: `3f0c2a52-7d1e-4c8b-9a10-5b6d7e8f9a0${n}`, ref: `TKD-${n}`, epicId: '018f1234-5678-7000-8000-000000000101', ...patch }));

afterEach(() => deletedEpicStore.dismiss());

describe('EpicPage', () => {
  it('shows the header, progress and the linked root tasks grouped by status category', async () => {
    server.use(
      http.get('/api/v1/epics/:id', () => ok(epicWire(1, { name: 'Launch hosted beta', state: 'active', startedAt: '2026-11-29T00:00:00.000Z', targetOn: '2026-12-12' }, {
        total: 2, notStarted: 1, started: 0, completed: 1, cancelled: 0, percent: 50, points: null,
      }))),
      http.get('/api/v1/tasks', () => ok({ items: [
        linked(1, { title: 'Pricing page', statusCategory: 'completed' }),
        linked(2, { title: 'Billing API' }),
        linked(3, { title: 'A subtask', parentId: '3f0c2a52-7d1e-4c8b-9a10-5b6d7e8f9a02' }),
      ], nextCursor: null })),
      http.get('/api/v1/projects', () => ok({ items: [project], nextCursor: null })),
    );
    await renderEpic();

    expect(await screen.findByLabelText('Epic name')).toHaveValue('Launch hosted beta');
    expect(screen.getByText('Active')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /Epics/ })).toHaveAttribute('href', '/app/epics');
    expect(screen.getByRole('progressbar', { name: 'Progress: 1 of 2 tasks done' })).toHaveAttribute('aria-valuenow', '50');
    expect(screen.getByLabelText('Target')).toHaveValue('2026-12-12');
    expect(screen.queryByRole('button', { name: 'Start' })).not.toBeInTheDocument();
    expect(await screen.findByText('Billing API')).toBeInTheDocument();
    expect(screen.queryByText('A subtask')).not.toBeInTheDocument();
    expect(screen.getAllByRole('heading', { level: 2 }).map((heading) => heading.textContent)).toEqual(['To do', 'Done']);
    expect(await screen.findAllByText('Taskoid')).toHaveLength(2);
  });

  it('asks whether to keep or detach open tasks when completing answers open_epic_tasks', async () => {
    const closes: unknown[] = [];
    let state: 'active' | 'completed' = 'active';
    server.use(
      http.get('/api/v1/epics/:id', () => ok(epicWire(1, { state, name: 'Launch' }))),
      http.get('/api/v1/tasks', () => ok({ items: [], nextCursor: null })),
      http.post('/api/v1/epics/:id/complete', async ({ request }) => {
        const body = await request.json();
        closes.push([request.headers.get('If-Match'), body]);
        if (closes.length === 1) return problem('conflict', { reason: 'open_epic_tasks', openCount: 3 });
        state = 'completed';
        return ok({ epic: epicWire(1, { state, name: 'Launch', version: 2 }), tasks: [] });
      }),
    );
    await renderEpic();

    await userEvent.click(await screen.findByRole('button', { name: 'Complete' }));
    const dialog = await screen.findByRole('dialog', { name: 'Complete “Launch”?' });
    expect(dialog).toHaveTextContent('3 tasks in this epic are still open.');
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    await userEvent.click(within(dialog).getByRole('button', { name: 'Keep them linked' }));

    expect(await screen.findByRole('button', { name: 'Reopen' })).toBeInTheDocument();
    expect(closes).toEqual([['"1"', {}], ['"1"', { openTasks: 'keep' }]]);
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  });

  it('saves edited fields with If-Match, deletes with an Undo toast and starts a planned epic', async () => {
    const patches: unknown[] = [];
    let version = 1;
    let state: 'planned' | 'active' = 'planned';
    server.use(
      http.get('/api/v1/epics/:id', () => ok(epicWire(1, { name: 'Draft', version, state }))),
      http.get('/api/v1/tasks', () => ok({ items: [], nextCursor: null })),
      http.patch('/api/v1/epics/:id', async ({ request }) => {
        patches.push([request.headers.get('If-Match'), await request.json()]);
        version += 1;
        return ok({ epic: epicWire(1, { name: 'Draft', version }), tasks: [] });
      }),
      http.post('/api/v1/epics/:id/start', () => {
        state = 'active';
        version += 1;
        return ok({ epic: epicWire(1, { state, version }), tasks: [] });
      }),
      http.delete('/api/v1/epics/:id', () => ok({ epic: epicWire(1, { version }), tasks: [] })),
    );
    const router = await renderEpic();

    const name = await screen.findByLabelText('Epic name');
    await userEvent.clear(name);
    await userEvent.type(name, 'Renamed{Enter}');
    await waitFor(() => expect(patches).toEqual([['"1"', { name: 'Renamed' }]]));
    await userEvent.click(await screen.findByRole('radio', { name: 'Rose' }));
    await waitFor(() => expect(patches).toHaveLength(2));
    const description = await screen.findByLabelText('Description');
    await userEvent.type(description, 'Why it matters');
    fireEvent.blur(description);
    await waitFor(() => expect(patches.at(-1)).toEqual(['"3"', { description: 'Why it matters' }]));
    await userEvent.click(await screen.findByRole('button', { name: 'Start' }));
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Start' })).not.toBeInTheDocument());

    await userEvent.click(screen.getByRole('button', { name: 'Delete' }));
    await waitFor(() => expect(router.state.location.pathname).toBe('/app/epics'));
    expect(deletedEpicStore.snapshot()).toEqual({ id: epicWire(1).id, name: 'Draft' });
  });

  it('tells a missing epic apart from other read errors', async () => {
    server.use(http.get('/api/v1/epics/:id', () => problem('not_found')));
    await renderEpic('E-9');
    expect(await screen.findByText('This epic does not exist or was deleted.')).toBeInTheDocument();
  });
});
