import { createMemoryHistory, createRootRoute, createRoute, createRouter, RouterProvider } from '@tanstack/react-router';
import { screen } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { describe, expect, it } from 'vitest';

import { renderWithProviders } from '../../test/render.js';
import { server } from '../../test/server.js';
import { OpenSignInOnly } from './OpenSignInOnly.js';

const renderAt = async (policy: 'open' | 'together-only') => {
  server.use(
    http.get('*/api/config', () =>
      HttpResponse.json({ ok: true, data: { googleEnabled: false, signIn: { policy, together: policy === 'together-only' } } }),
    ),
  );
  const rootRoute = createRootRoute();
  const login = createRoute({ getParentRoute: () => rootRoute, path: '/login', component: () => <p>login page</p> });
  const register = createRoute({
    getParentRoute: () => rootRoute,
    path: '/register',
    component: () => <OpenSignInOnly><p>register page</p></OpenSignInOnly>,
  });
  const router = createRouter({
    routeTree: rootRoute.addChildren([login, register]),
    history: createMemoryHistory({ initialEntries: ['/register'] }),
  });
  await router.load();
  renderWithProviders(<RouterProvider router={router} />);
  return router;
};

describe('OpenSignInOnly', () => {
  it('renders the password page under the open policy', async () => {
    await renderAt('open');
    expect(await screen.findByText('register page')).toBeInTheDocument();
  });

  it('sends a visitor to the login page under together-only', async () => {
    const router = await renderAt('together-only');
    expect(await screen.findByText('login page')).toBeInTheDocument();
    expect(screen.queryByText('register page')).not.toBeInTheDocument();
    expect(router.state.location.pathname).toBe('/login');
  });
});
