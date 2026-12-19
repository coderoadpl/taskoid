import { createMemoryHistory, createRootRoute, createRouter, RouterProvider } from '@tanstack/react-router';
import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { delay, http, HttpResponse } from 'msw';
import { describe, expect, it } from 'vitest';

import { renderWithProviders } from '../../test/render.js';
import { server } from '../../test/server.js';
import { LocaleProvider } from '../../i18n/locale.js';
import { LoginPage } from './LoginPage.js';

const renderLoginPage = async (locale: 'en' | 'pl' = 'en') => {
  const rootRoute = createRootRoute({ component: LoginPage });
  const router = createRouter({
    routeTree: rootRoute,
    history: createMemoryHistory({ initialEntries: ['/login'] }),
  });
  await router.load();
  return renderWithProviders(<LocaleProvider workspaceLocale={locale}><RouterProvider router={router} /></LocaleProvider>);
};

const fillCredentials = async () => {
  await userEvent.type(screen.getByLabelText('email'), 'demo@taskoid.test');
  await userEvent.type(screen.getByLabelText('password'), 'wrong-password');
};

describe('LoginPage', () => {
  it('renders labeled login inputs', async () => {
    await renderLoginPage();

    expect(screen.getByLabelText('email')).toBeInTheDocument();
    expect(screen.getByLabelText('password')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'sign in' })).toBeInTheDocument();
    expect(screen.getByTestId('build-stamp')).toBeInTheDocument();
  });

  it('validates email and password in the app locale without native validation', async () => {
    await renderLoginPage('pl');
    const email = screen.getByLabelText('E-mail');
    expect(email.closest('form')).toHaveAttribute('novalidate');
    await userEvent.type(email, 'niepoprawny');
    await userEvent.click(screen.getByRole('button', { name: 'Zaloguj się' }));

    expect(email).toHaveAccessibleDescription('Wpisz poprawny adres e-mail');
    expect(screen.getByLabelText('Hasło')).toHaveAccessibleDescription('Wpisz hasło');
  });

  it('offers the password-reset route to a member who cannot sign in', async () => {
    await renderLoginPage();

    expect(screen.getByRole('link', { name: 'forgot password?' })).toHaveAttribute(
      'href',
      '/forgot-password',
    );
  });

  it('renders the AppError from a failed sign-in mutation', async () => {
    server.use(
      http.post('*', () =>
        HttpResponse.json({ message: 'Invalid email or password' }, { status: 401 }),
      ),
    );

    await renderLoginPage();
    await fillCredentials();
    await userEvent.click(screen.getByRole('button', { name: 'sign in' }));

    expect(await screen.findByRole('alert')).toBeInTheDocument();
  });

  it('disables submit while the sign-in mutation is pending', async () => {
    server.use(
      http.post('*', async () => {
        await delay('infinite');
        return HttpResponse.json({});
      }),
    );

    await renderLoginPage();
    await fillCredentials();
    await userEvent.click(screen.getByRole('button', { name: 'sign in' }));

    expect(await screen.findByRole('button', { name: 'signing in…' })).toBeDisabled();
  });

  it('keeps a two-factor password sign-in on the login page and accepts a backup code', async () => {
    let submittedBackupCode = '';
    server.use(
      http.post('*/sign-in/email', () =>
        HttpResponse.json({ twoFactorRedirect: true, twoFactorMethods: ['totp'] }),
      ),
      http.post('*/two-factor/verify-backup-code', async ({ request }) => {
        const payload: unknown = await request.json();
        if (typeof payload === 'object' && payload !== null && 'code' in payload) {
          submittedBackupCode = String(payload.code);
        }
        return HttpResponse.json({ token: 'session-token' });
      }),
    );

    await renderLoginPage();
    await fillCredentials();
    await userEvent.click(screen.getByRole('button', { name: 'sign in' }));

    const code = await screen.findByLabelText('two-factor code');
    expect(screen.queryByLabelText('email')).not.toBeInTheDocument();
    await userEvent.type(code, 'recovery-1234');
    await userEvent.click(screen.getByRole('button', { name: 'use backup code' }));

    expect(submittedBackupCode).toBe('recovery-1234');
  });

  it('requests a passwordless magic link and confirms delivery (US-026)', async () => {
    server.use(http.post('*/sign-in/magic-link', () => HttpResponse.json({ status: true })));

    await renderLoginPage();
    await userEvent.type(screen.getByLabelText('email'), 'mag@example.com');
    await userEvent.click(screen.getByRole('button', { name: 'email me a sign-in link' }));

    expect(await screen.findByText(/captured by mailpit/i)).toBeInTheDocument();
  });

  it('hides the Google button when the provider is not configured', async () => {
    await renderLoginPage();
    expect(screen.queryByRole('button', { name: /continue with Google/i })).not.toBeInTheDocument();
  });

  it('shows the Google button only when the server reports it enabled (FR-26)', async () => {
    server.use(
      http.get('*/api/config', () => HttpResponse.json({ ok: true, data: { googleEnabled: true, signIn: { policy: 'open', together: false } } })),
    );

    await renderLoginPage();
    expect(await screen.findByRole('button', { name: /continue with Google/i })).toBeInTheDocument();
  });
});
