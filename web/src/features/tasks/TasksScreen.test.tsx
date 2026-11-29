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
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { describe, expect, it } from 'vitest';

import { renderWithProviders } from '../../test/render.js';
import { server } from '../../test/server.js';
import { TasksScreen } from './TasksScreen.js';

const renderTasksScreen = async () => {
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
    history: createMemoryHistory({ initialEntries: ['/app/tasks'] }),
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
});
