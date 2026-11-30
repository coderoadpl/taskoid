import { toProblem } from '@taskoid/contract';
import { createMemoryHistory, createRootRoute, createRouter, RouterProvider } from '@tanstack/react-router';
import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { describe, expect, it } from 'vitest';

import { LivePresenceContext, type LivePresenceValue } from '../../components/ui/live-presence-context.js';
import { fakePresence } from '../../components/ui/live-presence.fixture.js';
import { renderWithProviders } from '../../test/render.js';
import { server } from '../../test/server.js';
import { TodosPage } from './TodosPage.js';

const meWithTenant = {
  userId: 'u1',
  email: 'demo@taskoid.test',
  name: 'Demo',
  emailVerified: true,
  tenant: { id: 't1', slug: 'acme', name: 'Acme', staffRole: 'owner', memberId: null },
};

const tenantsBody = {
  tenants: [{ tenant: { id: 't1', slug: 'acme', name: 'Acme' }, staffRole: 'owner' }],
  canCreateTenant: true,
};

const makeTodo = (id: string, title: string) => ({
  id,
  tenantId: 't1',
  title,
  createdBy: 'u1',
  createdAt: '2026-07-11T00:00:00.000Z',
});

const renderTodosPage = async (presence: LivePresenceValue | null = null) => {
  const rootRoute = createRootRoute({ component: TodosPage });
  const router = createRouter({
    routeTree: rootRoute,
    history: createMemoryHistory({ initialEntries: ['/'] }),
  });
  await router.load();
  return renderWithProviders(<LivePresenceContext value={presence}><RouterProvider router={router} /></LivePresenceContext>);
};

describe('TodosPage', () => {
  it('surfaces a non-2xx todos response as an error', async () => {
    server.use(
      http.get('/api/me', () => HttpResponse.json({ ok: true, data: meWithTenant })),
      http.get('/api/tenants', () => HttpResponse.json({ ok: true, data: tenantsBody })),
      http.get('/api/todos', () =>
        HttpResponse.json(
          toProblem({ code: 'unauthorized', message: 'Please sign in again' }, { instance: '/api/test', requestId: 'test-request' }),
          { ...{ status: 401 }, headers: { 'content-type': 'application/problem+json' } },
        ),
      ),
    );

    await renderTodosPage();

    expect(await screen.findByText('Your session has ended')).toBeInTheDocument();
  });

  it('refetches the list after an add-todo mutation settles', async () => {
    const todos = [makeTodo('1', 'first entry')];
    server.use(
      http.get('/api/me', () => HttpResponse.json({ ok: true, data: meWithTenant })),
      http.get('/api/tenants', () => HttpResponse.json({ ok: true, data: tenantsBody })),
      http.get('/api/todos', () => HttpResponse.json({ ok: true, data: { todos } })),
      http.post('/api/todos', () => {
        const created = makeTodo('2', 'second entry');
        todos.push(created);
        return HttpResponse.json({ ok: true, data: { todo: created } });
      }),
    );

    await renderTodosPage();

    expect(await screen.findByText('first entry')).toBeInTheDocument();
    expect(screen.queryByText('second entry')).not.toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', { name: 'Add entry' }));
    await userEvent.type(screen.getByLabelText('New todo title'), 'second entry');
    await userEvent.click(screen.getByRole('button', { name: /add/i }));

    expect(await screen.findByText('second entry')).toBeInTheDocument();
    expect(screen.getByLabelText('New todo title')).toHaveValue('');
  });

  it('flashes a todo row changed live, keyed by the todo id', async () => {
    server.use(
      http.get('/api/me', () => HttpResponse.json({ ok: true, data: meWithTenant })),
      http.get('/api/tenants', () => HttpResponse.json({ ok: true, data: tenantsBody })),
      http.get('/api/todos', () => HttpResponse.json({ ok: true, data: { todos: [makeTodo('1', 'first entry'), makeTodo('2', 'second entry')] } })),
    );
    const presence = fakePresence();
    presence.touched.set('2', 1);
    await renderTodosPage(presence.value);

    expect((await screen.findByText('second entry')).closest('li')?.querySelector('[data-live-flash]')).not.toBeNull();
    expect(screen.getByText('first entry').closest('li')?.querySelector('[data-live-flash]')).toBeNull();
  });

  it('shows the empty state for a tenant without entries', async () => {
    server.use(
      http.get('/api/me', () => HttpResponse.json({ ok: true, data: meWithTenant })),
      http.get('/api/tenants', () => HttpResponse.json({ ok: true, data: tenantsBody })),
      http.get('/api/todos', () => HttpResponse.json({ ok: true, data: { todos: [] } })),
    );

    await renderTodosPage();

    expect(await screen.findByText('No entries yet for Acme.')).toBeInTheDocument();
  });

  it('surfaces a failed add and keeps the typed title', async () => {
    server.use(
      http.get('/api/me', () => HttpResponse.json({ ok: true, data: meWithTenant })),
      http.get('/api/tenants', () => HttpResponse.json({ ok: true, data: tenantsBody })),
      http.get('/api/todos', () => HttpResponse.json({ ok: true, data: { todos: [makeTodo('1', 'first entry')] } })),
      http.post('/api/todos', () =>
        HttpResponse.json(
          toProblem({ code: 'validation', message: 'Title rejected' }, { instance: '/api/test', requestId: 'test-request' }),
          { ...{ status: 400 }, headers: { 'content-type': 'application/problem+json' } },
        ),
      ),
    );

    await renderTodosPage();
    await screen.findByText('first entry');
    await userEvent.click(screen.getByRole('button', { name: 'Add entry' }));
    await userEvent.type(screen.getByLabelText('New todo title'), 'rejected entry');
    await userEvent.click(screen.getByRole('button', { name: 'Add entry' }));

    expect(await screen.findByText('That request was invalid')).toBeInTheDocument();
    expect(screen.getByLabelText('New todo title')).toHaveValue('rejected entry');
  });
});
