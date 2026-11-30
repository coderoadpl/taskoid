import { projectListItemToWire, taskToWire } from '@taskoid/contract';
import { projectSchema, type Task } from '@taskoid/domain';
import { taskFixture } from '@taskoid/domain/task-fixture.js';
import { createMemoryHistory, createRootRoute, createRoute, createRouter, Outlet, RouterProvider } from '@tanstack/react-router';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';

import { renderWithProviders } from '../../test/render.js';
import { server } from '../../test/server.js';
import { InboxPage, TodayPage, UpcomingPage } from './DayViews.js';
import { previewFor } from './quick-add.fixture.js';

const task = (number: number, title: string, patch: Partial<Task> = {}) =>
  taskToWire(taskFixture({ id: `018f1234-5678-7000-8000-0000000001${String(number).padStart(2, '0')}`, ref: `INB-${number}`, title, ...patch }));
const onDay = (date: string) => ({ kind: 'date' as const, date });

const inbox = projectSchema.parse({
  tenantId: 't1', id: '018f1234-5678-7000-8000-000000000003', parentId: null, key: 'INB', name: 'Inbox', color: 'gray', description: '', icon: null,
  sensitivity: 'normal', estimateScheme: 'count', isInbox: true, version: 1, archivedAt: null, deletedAt: null,
  createdAt: '2026-11-24T00:00:00.000Z', updatedAt: '2026-11-24T00:00:00.000Z',
});
const inboxWire = projectListItemToWire({ ...inbox, openTaskCount: 1 });

const serveTasks = (pick: (query: URLSearchParams) => ReturnType<typeof task>[]) => {
  const queries: string[] = [];
  server.use(http.get('/api/v1/tasks', ({ request }) => {
    const query = new URL(request.url).searchParams;
    queries.push(query.toString());
    return HttpResponse.json({ ok: true, data: { items: pick(query), nextCursor: null } });
  }));
  return queries;
};

const quickBody = z.object({ mode: z.enum(['preview', 'create']), text: z.string() }).loose();

const serveQuickAdd = () => {
  const sent: z.infer<typeof quickBody>[] = [];
  server.use(http.post('/api/v1/tasks/quick', async ({ request }) => {
    const body = quickBody.parse(await request.json());
    sent.push(body);
    const preview = previewFor(body.text);
    if (body.mode === 'preview') return HttpResponse.json({ ok: true, data: { mode: 'preview', preview } });
    return HttpResponse.json({ ok: true, data: { mode: 'create', task: task(9, preview.task.title), preview } });
  }));
  return sent;
};

const renderAt = async (path: string) => {
  const root = createRootRoute({ component: Outlet });
  const routes = [
    createRoute({ getParentRoute: () => root, path: '/app/today', component: TodayPage }),
    createRoute({ getParentRoute: () => root, path: '/app/upcoming', component: UpcomingPage }),
    createRoute({ getParentRoute: () => root, path: '/app/inbox', component: InboxPage }),
  ];
  const router = createRouter({ routeTree: root.addChildren(routes), history: createMemoryHistory({ initialEntries: [path] }) });
  await router.load();
  renderWithProviders(<RouterProvider router={router} />);
  return router;
};

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], shouldAdvanceTime: true });
  vi.setSystemTime(new Date('2026-11-29T12:00:00Z'));
});
afterEach(() => vi.useRealTimers());

describe('TodayPage', () => {
  it('lists overdue tasks apart from today, merges deadline-today tasks once and never moves overdue onto today', async () => {
    const overdue = task(1, 'Late invoice', { due: onDay('2026-11-26') });
    const today = task(2, 'Call the garage', { due: onDay('2026-11-29') });
    const deadline = task(3, 'Send the report', { deadline: onDay('2026-11-29') });
    const queries = serveTasks((query) => query.has('deadlineFrom') ? [deadline, today] : [overdue, today]);
    await renderAt('/app/today');

    const late = await screen.findByRole('region', { name: 'Overdue' });
    expect(within(late).getByText('Late invoice')).toBeInTheDocument();
    expect(within(late).getByText('26 Nov')).toBeInTheDocument();
    const due = screen.getByRole('region', { name: 'Today · Sun 29 Nov' });
    expect(within(due).getAllByRole('listitem')).toHaveLength(2);
    expect(within(due).getByText('Call the garage')).toBeInTheDocument();
    expect(within(due).getByText('Send the report')).toBeInTheDocument();
    expect(queries.sort()).toEqual([
      'limit=200&deadlineFrom=2026-11-29&deadlineTo=2026-11-29&open=true',
      'limit=200&dueTo=2026-11-29&open=true',
    ]);
  });

  it('shows the empty state with a way to Upcoming, and a quick add that starts empty', async () => {
    serveTasks(() => []);
    const router = await renderAt('/app/today');

    expect(await screen.findByText('Nothing due today.')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Add task' }));
    expect(screen.getByLabelText('New task title')).toHaveValue('');
    expect(screen.getByRole('button', { name: 'Add task' })).toBeDisabled();
    await userEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    await userEvent.click(screen.getByRole('link', { name: 'See upcoming' }));
    expect(router.state.location.pathname).toBe('/app/upcoming');
  });

  it('dates a quick add today only when the text names no date of its own', async () => {
    serveTasks(() => []);
    const sent = serveQuickAdd();
    await renderAt('/app/today');
    await userEvent.click(await screen.findByRole('button', { name: 'Add task' }));

    await userEvent.type(screen.getByLabelText('New task title'), 'Call Sam tomorrow');
    const chips = screen.getByRole('group', { name: 'Recognized details' });
    await waitFor(() => expect(sent.at(-1)).toMatchObject({ mode: 'preview', text: 'Call Sam tomorrow' }));
    expect(within(chips).getByText('Tomorrow')).toBeInTheDocument();
    expect(within(chips).queryByText(/^Ignored/u)).not.toBeInTheDocument();
    expect(screen.getByLabelText('New task title')).toHaveValue('Call Sam tomorrow');
    await userEvent.keyboard('{Enter}');
    await waitFor(() => expect(sent.filter((request) => request.mode === 'create').at(-1)?.text).toBe('Call Sam tomorrow'));

    await waitFor(() => expect(screen.getByLabelText('New task title')).toHaveValue(''));
    await userEvent.type(screen.getByLabelText('New task title'), 'Call');
    expect(within(screen.getByRole('group', { name: 'Recognized details' })).getByText('Today')).toBeInTheDocument();
    await userEvent.keyboard('{Enter}');
    await waitFor(() => expect(sent.filter((request) => request.mode === 'create').at(-1)?.text).toBe('Call today'));

    await waitFor(() => expect(screen.getByLabelText('New task title')).toHaveValue(''));
    await userEvent.type(screen.getByLabelText('New task title'), 'Call Sam start:');
    expect(within(screen.getByRole('group', { name: 'Recognized details' })).getByText('Today')).toBeInTheDocument();
    await userEvent.keyboard('{Enter}');
    await waitFor(() => expect(sent.filter((request) => request.mode === 'create').at(-1)?.text).toBe('Call Sam start: due:today'));
  });

  it('lets the default due chip be removed for the current draft only', async () => {
    serveTasks(() => []);
    const sent = serveQuickAdd();
    await renderAt('/app/today');
    await userEvent.click(await screen.findByRole('button', { name: 'Add task' }));

    await userEvent.type(screen.getByLabelText('New task title'), 'Call Sam');
    await userEvent.click(screen.getByRole('button', { name: 'Remove Today' }));
    expect(within(screen.getByRole('group', { name: 'Recognized details' })).queryByText('Today')).not.toBeInTheDocument();
    expect(screen.getByLabelText('New task title')).toHaveValue('Call Sam');
    await userEvent.type(screen.getByLabelText('New task title'), ' now');
    expect(within(screen.getByRole('group', { name: 'Recognized details' })).queryByText('Today')).not.toBeInTheDocument();
    await userEvent.keyboard('{Enter}');
    await waitFor(() => expect(sent.filter((request) => request.mode === 'create').at(-1)?.text).toBe('Call Sam now'));

    await waitFor(() => expect(screen.getByLabelText('New task title')).toHaveValue(''));
    await userEvent.type(screen.getByLabelText('New task title'), 'Next');
    expect(within(screen.getByRole('group', { name: 'Recognized details' })).getByText('Today')).toBeInTheDocument();
  });

  it('removes the default due chip of a draft that ends in several spaces, keeping the typed text', async () => {
    serveTasks(() => []);
    const sent = serveQuickAdd();
    await renderAt('/app/today');
    await userEvent.click(await screen.findByRole('button', { name: 'Add task' }));

    await userEvent.type(screen.getByLabelText('New task title'), 'Call Sam  ');
    await userEvent.click(screen.getByRole('button', { name: 'Remove Today' }));
    expect(within(screen.getByRole('group', { name: 'Recognized details' })).queryByText('Today')).not.toBeInTheDocument();
    expect(screen.getByLabelText('New task title')).toHaveValue('Call Sam  ');
    await userEvent.type(screen.getByLabelText('New task title'), '{Enter}');
    await waitFor(() => expect(sent.filter((request) => request.mode === 'create').at(-1)?.text).toBe('Call Sam  '));
  });
});

describe('UpcomingPage', () => {
  it('groups the next seven days by day, today and tomorrow named', async () => {
    const queries = serveTasks(() => [
      task(4, 'Plan the route', { due: onDay('2026-12-01') }),
      task(5, 'Buy a seal', { due: onDay('2026-11-30') }),
      task(6, 'Check the gas', { due: onDay('2026-11-30') }),
    ]);
    await renderAt('/app/upcoming');

    const tomorrow = await screen.findByRole('region', { name: 'Tomorrow · Mon 30 Nov' });
    expect(within(tomorrow).getAllByRole('listitem')).toHaveLength(2);
    expect(within(screen.getByRole('region', { name: 'Tue 1 Dec' })).getByText('Plan the route')).toBeInTheDocument();
    expect(screen.getAllByRole('heading', { level: 2 }).map((heading) => heading.textContent)).toEqual([
      'Today · Sun 29 Nov', 'Tomorrow · Mon 30 Nov', 'Tue 1 Dec', 'Wed 2 Dec', 'Thu 3 Dec', 'Fri 4 Dec', 'Sat 5 Dec',
    ]);
    expect(queries).toEqual(['limit=200&dueFrom=2026-11-29&dueTo=2026-12-05&open=true']);
  });

  it('says so when nothing is planned', async () => {
    serveTasks(() => []);
    await renderAt('/app/upcoming');
    expect(await screen.findByText('Nothing planned for the next 7 days.')).toBeInTheDocument();
    expect(screen.queryByRole('heading', { level: 2 })).not.toBeInTheDocument();
  });
});

describe('InboxPage', () => {
  it('reads the Inbox project under its catalog name and shows its empty state', async () => {
    server.use(http.get('/api/v1/projects', () => HttpResponse.json({ ok: true, data: { items: [inboxWire], nextCursor: null } })));
    const queries = serveTasks(() => []);
    await renderAt('/app/inbox');

    expect(await screen.findByRole('heading', { name: 'Inbox', level: 1 })).toBeInTheDocument();
    expect(await screen.findByText('Inbox zero. Capture with Q.')).toBeInTheDocument();
    expect(queries).toEqual([`projectId=${inboxWire.id}`]);
  });
});
