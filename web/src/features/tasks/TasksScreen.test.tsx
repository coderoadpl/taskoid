import { epicToWire } from '@taskoid/contract';
import { epicProgress, type Epic, type EpicProgress } from '@taskoid/domain';
import { epicFixture } from '@taskoid/domain/epic-fixture.js';
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Link,
  Outlet,
  RouterProvider,
} from '@tanstack/react-router';
import { screen, waitFor } from '@testing-library/react';
import { taskToWire } from '@taskoid/contract';
import { taskFixture } from '@taskoid/domain/task-fixture.js';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { describe, expect, it } from 'vitest';

import { renderWithProviders } from '../../test/render.js';
import { server } from '../../test/server.js';
import { TasksScreen } from './TasksScreen.js';

const epicWire = (number: number, patch: Partial<Epic> = {}, progress: EpicProgress = epicProgress([])) => epicToWire(epicFixture(number, patch), progress);


const renderTasksScreen = async (initial = '/app/tasks') => {
  const rootRoute = createRootRoute({
    component: () => (
      <>
        <Link to="/app/tasks" hash="new-task">
          Add task link
        </Link>
        <Link to="/app/tasks">Tasks link</Link>
        <Outlet />
      </>
    ),
  });
  const tasksRoute = createRoute({ getParentRoute: () => rootRoute, path: '/app/tasks', component: TasksScreen });
  const router = createRouter({
    routeTree: rootRoute.addChildren([tasksRoute]),
    history: createMemoryHistory({ initialEntries: [initial] }),
  });
  await router.load();
  renderWithProviders(<RouterProvider router={router} />);
  return router;
};

describe('TasksScreen', () => {
  it('opens the editor from the add link every time, also after it was closed', async () => {
    server.use(http.get('/api/v1/tasks', () => HttpResponse.json({ ok: true, data: { items: [], nextCursor: null } })));
    const router = await renderTasksScreen();
    await screen.findByText('No tasks yet.');

    await userEvent.click(screen.getByRole('link', { name: 'Add task link' }));
    expect(await screen.findByLabelText('New task title')).toHaveFocus();

    await userEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByLabelText('New task title')).not.toBeInTheDocument();
    await expect.poll(() => router.state.location.hash).toBe('');

    await userEvent.click(screen.getByRole('link', { name: 'Add task link' }));
    expect(await screen.findByLabelText('New task title')).toHaveFocus();

    await userEvent.keyboard('{Escape}');
    await expect.poll(() => router.state.location.hash).toBe('');
    await userEvent.click(screen.getByRole('link', { name: 'Add task link' }));
    expect(await screen.findByLabelText('New task title')).toBeInTheDocument();
  });

  it('closes the editor when navigation drops the add hash', async () => {
    server.use(http.get('/api/v1/tasks', () => HttpResponse.json({ ok: true, data: { items: [], nextCursor: null } })));
    const router = await renderTasksScreen();
    await screen.findByText('No tasks yet.');

    await userEvent.click(screen.getByRole('link', { name: 'Add task link' }));
    expect(await screen.findByLabelText('New task title')).toBeInTheDocument();
    router.history.back();
    await expect.poll(() => router.state.location.hash).toBe('');
    await waitFor(() => expect(screen.queryByLabelText('New task title')).not.toBeInTheDocument());
    expect(screen.getByRole('button', { name: 'Add task' })).not.toHaveFocus();

    await userEvent.click(screen.getByRole('link', { name: 'Add task link' }));
    expect(await screen.findByLabelText('New task title')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('link', { name: 'Tasks link' }));
    await waitFor(() => expect(screen.queryByLabelText('New task title')).not.toBeInTheDocument());
    expect(screen.getByRole('link', { name: 'Tasks link' })).toHaveFocus();
  });

  it('links epic chips to the epic page, switches to the board and clears the epic filter', async () => {
    const epic = epicWire(1, { name: 'Launch', state: 'active' });
    const filters: (string | null)[] = [];
    server.use(
      http.get('/api/v1/epics', () => HttpResponse.json({ ok: true, data: { items: [epic], nextCursor: null } })),
      http.get('/api/v1/tasks', ({ request }) => {
        filters.push(new URL(request.url).searchParams.get('epicId'));
        return HttpResponse.json({ ok: true, data: { items: [taskToWire(taskFixture({ title: 'Linked', epicId: '018f1234-5678-7000-8000-000000000101' }))], nextCursor: null } });
      }),
    );
    const router = await renderTasksScreen(`/app/tasks?epic=${epic.id}`);

    expect(await screen.findByRole('link', { name: 'Launch' })).toHaveAttribute('href', '/app/epics/E-1');
    await userEvent.click(screen.getByRole('button', { name: 'Board' }));
    await waitFor(() => expect(router.state.location.search).toEqual({ epic: epic.id, view: 'board' }));
    expect(await screen.findByRole('region', { name: 'To do' })).toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', { name: 'Show all tasks' }));
    await waitFor(() => expect(router.state.location.search).toEqual({ view: 'board' }));
    await waitFor(() => expect(filters).toContain(null));
    expect(filters[0]).toBe(epic.id);
  });
});
