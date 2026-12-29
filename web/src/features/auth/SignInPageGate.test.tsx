import { createMemoryHistory, createRootRoute, createRoute, createRouter, RouterProvider } from '@tanstack/react-router';
import { screen } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { describe, expect, it } from 'vitest';

import type { SignInPolicy } from '@taskoid/contract';

import { renderWithProviders } from '../../test/render.js';
import { server } from '../../test/server.js';
import { SignInPageGate } from './SignInPageGate.js';

const renderAt = async (needs: 'registration' | 'email' | 'password', policy: SignInPolicy, emailEnabled: boolean) => {
  server.use(
    http.get('*/api/config', () =>
      HttpResponse.json({
        ok: true,
        data: { googleEnabled: false, emailEnabled, signIn: { policy, together: policy === 'together-only' } },
      }),
    ),
  );
  const rootRoute = createRootRoute();
  const login = createRoute({ getParentRoute: () => rootRoute, path: '/login', component: () => <p>login page</p> });
  const gated = createRoute({
    getParentRoute: () => rootRoute,
    path: '/gated',
    component: () => <SignInPageGate needs={needs}><p>gated page</p></SignInPageGate>,
  });
  const router = createRouter({
    routeTree: rootRoute.addChildren([login, gated]),
    history: createMemoryHistory({ initialEntries: ['/gated'] }),
  });
  await router.load();
  renderWithProviders(<RouterProvider router={router} />);
  return router;
};

describe('SignInPageGate', () => {
  it.each([
    ['registration', 'open', true],
    ['email', 'open', true],
    ['email', 'closed-registration', true],
    ['password', 'closed-registration', false],
  ] as const)('renders a page that needs %s under %s with email=%s', async (needs, policy, emailEnabled) => {
    await renderAt(needs, policy, emailEnabled);
    expect(await screen.findByText('gated page')).toBeInTheDocument();
  });

  it.each([
    ['registration', 'closed-registration', true],
    ['registration', 'together-only', true],
    ['email', 'closed-registration', false],
    ['email', 'together-only', true],
    ['password', 'together-only', true],
  ] as const)('sends a page that needs %s to the login page under %s with email=%s', async (needs, policy, emailEnabled) => {
    const router = await renderAt(needs, policy, emailEnabled);
    expect(await screen.findByText('login page')).toBeInTheDocument();
    expect(screen.queryByText('gated page')).not.toBeInTheDocument();
    expect(router.state.location.pathname).toBe('/login');
  });
});
