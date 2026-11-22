import { fireEvent, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { describe, expect, it } from 'vitest';

import { TasksPage } from './TasksPage.js';
import { renderWithProviders } from '../../test/render.js';
import { server } from '../../test/server.js';

const makeTask = (id: string, title: string) => ({
  id,
  tenantId: 't1',
  title,
  createdBy: 'u1',
  createdAt: '2026-07-11T00:00:00.000Z',
});

describe('TasksPage', () => {
  it('surfaces a failed task read', async () => {
    server.use(http.get('/api/v1/tasks', () => HttpResponse.json({
      ok: false,
      error: { code: 'forbidden', message: 'Task access denied' },
    }, { status: 403 })));
    renderWithProviders(<TasksPage />);
    expect(await screen.findByText('Task access denied')).toBeInTheDocument();
  });

  it('creates a task, clears the input and invalidates the task list', async () => {
    const tasks = [makeTask('3f0c2a52-7d1e-4c8b-9a10-5b6d7e8f9a01', 'First task')];
    server.use(
      http.get('/api/v1/tasks', () => HttpResponse.json({ ok: true, data: { items: tasks, nextCursor: null } })),
      http.post('/api/v1/tasks', async ({ request }) => {
        expect(await request.json()).toEqual({ title: 'Second task' });
        const task = makeTask('3f0c2a52-7d1e-4c8b-9a10-5b6d7e8f9a02', 'Second task');
        tasks.push(task);
        return HttpResponse.json({ ok: true, data: { task } });
      }),
    );
    renderWithProviders(<TasksPage />);
    expect(await screen.findByText('First task')).toBeInTheDocument();
    await userEvent.type(screen.getByLabelText('New task title'), 'Second task');
    await userEvent.click(screen.getByRole('button', { name: 'add' }));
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
    renderWithProviders(<TasksPage />);
    const input = screen.getByLabelText('New task title');
    await userEvent.type(input, '   ');
    const form = input.closest('form');
    expect(form).not.toBeNull();
    if (form) fireEvent.submit(form);
    expect(writes).toBe(0);
    expect(input).toHaveValue('   ');
  });

  it('says when more tasks exist beyond the first page', async () => {
    server.use(http.get('/api/v1/tasks', () => HttpResponse.json({
      ok: true,
      data: { items: [makeTask('3f0c2a52-7d1e-4c8b-9a10-5b6d7e8f9a01', 'First task')], nextCursor: 'next' },
    })));
    renderWithProviders(<TasksPage />);
    expect(await screen.findByText('Showing the first 1 tasks.')).toBeInTheDocument();
  });
});
