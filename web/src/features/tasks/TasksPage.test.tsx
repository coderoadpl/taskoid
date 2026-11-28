import { taskFixture } from '@taskoid/domain/task-fixture.js';
import { taskToWire } from '@taskoid/contract';
import { toProblem } from '@taskoid/contract';
import { fireEvent, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { describe, expect, it } from 'vitest';

import { TasksPage } from './TasksPage.js';
import { renderWithProviders } from '../../test/render.js';
import { server } from '../../test/server.js';

const makeTask = (id: string, title: string) => taskToWire(taskFixture({ id, title }));

describe('TasksPage', () => {
  it('surfaces a failed task read', async () => {
    server.use(http.get('/api/v1/tasks', () => HttpResponse.json(toProblem({ code: 'forbidden', message: 'Task access denied' }, { instance: '/api/test', requestId: 'test-request' }), { ...{ status: 403 }, headers: { 'content-type': 'application/problem+json' } })));
    renderWithProviders(<TasksPage />);
    expect(await screen.findByText('Task access denied')).toBeInTheDocument();
  });

  it('creates a task, clears the input and invalidates the task list', async () => {
    const tasks = [makeTask('3f0c2a52-7d1e-4c8b-9a10-5b6d7e8f9a01', 'First task')];
    server.use(
      http.get('/api/v1/tasks', () => HttpResponse.json({ ok: true, data: { items: tasks, nextCursor: null } })),
      http.post('/api/v1/tasks', async ({ request }) => {
        expect(request.headers.get('Taskoid-Source')).toBe('web');
        expect(await request.json()).toEqual({ title: 'Second task' });
        const task = makeTask('3f0c2a52-7d1e-4c8b-9a10-5b6d7e8f9a02', 'Second task');
        tasks.push(task);
        return HttpResponse.json({ ok: true, data: { task } });
      }),
    );
    renderWithProviders(<TasksPage />);
    expect(await screen.findByText('First task')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Add task' }));
    await userEvent.type(screen.getByLabelText('New task title'), 'Second task');
    await userEvent.click(screen.getByRole('button', { name: 'Add task' }));
    expect(await screen.findByText('Second task')).toBeInTheDocument();
    await waitFor(() => expect(screen.getByLabelText('New task title')).toHaveValue(''));
  });

  it('does not submit blank titles', async () => {
    let writes = 0;
    server.use(
      http.get('/api/v1/tasks', () => HttpResponse.json({ ok: true, data: { items: [], nextCursor: null } })),
      http.post('/api/v1/tasks', () => {
        writes += 1;
        return HttpResponse.json({ ok: true, data: { task: makeTask('3f0c2a52-7d1e-4c8b-9a10-5b6d7e8f9a01', 'Unexpected') } });
      }),
    );
    renderWithProviders(<TasksPage addOpen />);
    const input = screen.getByLabelText('New task title');
    await userEvent.type(input, '   ');
    const form = input.closest('form');
    expect(form).not.toBeNull();
    if (form) fireEvent.submit(form);
    expect(writes).toBe(0);
    expect(input).toHaveValue('   ');
  });

  it('pages forward and back through the task list', async () => {
    server.use(http.get('/api/v1/tasks', ({ request }) => {
      const cursor = new URL(request.url).searchParams.get('cursor');
      return HttpResponse.json(cursor === 'page-2'
        ? { ok: true, data: { items: [makeTask('3f0c2a52-7d1e-4c8b-9a10-5b6d7e8f9a02', 'Task on page two')], nextCursor: null } }
        : { ok: true, data: { items: [makeTask('3f0c2a52-7d1e-4c8b-9a10-5b6d7e8f9a01', 'Task on page one')], nextCursor: 'page-2' } });
    }));
    renderWithProviders(<TasksPage />);
    expect(await screen.findByText('Task on page one')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'previous page' })).toBeDisabled();
    await userEvent.click(screen.getByRole('button', { name: 'next page' }));
    expect(await screen.findByText('Task on page two')).toBeInTheDocument();
    expect(screen.queryByText('Task on page one')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'next page' })).toBeDisabled();
    await userEvent.click(screen.getByRole('button', { name: 'previous page' }));
    expect(await screen.findByText('Task on page one')).toBeInTheDocument();
  });

  it('groups tasks by status category with priority, due and deadline meta', async () => {
    const now = new Date();
    const today = now.toISOString().slice(0, 10);
    const yesterday = new Date(now.getTime() - 86_400_000).toISOString().slice(0, 10);
    server.use(http.get('/api/v1/tasks', () => HttpResponse.json({
      ok: true,
      data: {
        items: [
          taskToWire(taskFixture({ id: '3f0c2a52-7d1e-4c8b-9a10-5b6d7e8f9a01', title: 'Urgent one', priority: 1, ref: 'INB-1', due: { kind: 'date', date: today }, deadline: { kind: 'date', date: yesterday } })),
          taskToWire(taskFixture({ id: '3f0c2a52-7d1e-4c8b-9a10-5b6d7e8f9a02', title: 'Running one', statusCategory: 'started', ref: 'INB-2' })),
          taskToWire(taskFixture({ id: '3f0c2a52-7d1e-4c8b-9a10-5b6d7e8f9a03', title: 'Finished one', statusCategory: 'completed', ref: 'INB-3', due: { kind: 'date', date: today } })),
        ],
        nextCursor: null,
      },
    })));
    renderWithProviders(<TasksPage />);

    expect(await screen.findByText('Urgent one')).toBeInTheDocument();
    expect(screen.getAllByRole('heading', { level: 2 }).map((heading) => heading.textContent)).toEqual([
      'In progress',
      'To do',
      'Done',
    ]);
    expect(screen.getByRole('img', { name: 'Priority 1' })).toBeInTheDocument();
    expect(screen.getByRole('img', { name: 'Priority 4, completed' })).toBeInTheDocument();
    expect(screen.getByText('Today')).toBeInTheDocument();
    expect(screen.getByText('Deadline')).toBeInTheDocument();
    expect(screen.getByText('INB-2')).toBeInTheDocument();
  });

  it('shows the empty state for a workspace without tasks', async () => {
    server.use(http.get('/api/v1/tasks', () => HttpResponse.json({ ok: true, data: { items: [], nextCursor: null } })));
    renderWithProviders(<TasksPage />);

    expect(await screen.findByText('No tasks yet.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Add task' })).toBeInTheDocument();
  });

  it('closes the editor on Cancel and on Escape', async () => {
    server.use(http.get('/api/v1/tasks', () => HttpResponse.json({ ok: true, data: { items: [], nextCursor: null } })));
    renderWithProviders(<TasksPage addOpen />);

    expect(screen.getByLabelText('New task title')).toHaveFocus();
    await userEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByLabelText('New task title')).not.toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', { name: 'Add task' }));
    await userEvent.keyboard('{Escape}');
    expect(screen.queryByLabelText('New task title')).not.toBeInTheDocument();
  });

  it('shows no pager when everything fits on one page', async () => {
    server.use(http.get('/api/v1/tasks', () => HttpResponse.json({
      ok: true,
      data: { items: [makeTask('3f0c2a52-7d1e-4c8b-9a10-5b6d7e8f9a01', 'Only task')], nextCursor: null },
    })));
    renderWithProviders(<TasksPage />);
    expect(await screen.findByText('Only task')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'next page' })).not.toBeInTheDocument();
  });
});
