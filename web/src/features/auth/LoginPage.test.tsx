import { createMemoryHistory, createRootRoute, createRouter, RouterProvider } from '@tanstack/react-router';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { delay, http, HttpResponse } from 'msw';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { renderWithProviders } from '../../test/render.js';
import { server } from '../../test/server.js';
import { LocaleProvider } from '../../i18n/locale.js';
import { LoginPage } from './LoginPage.js';
import type * as TogetherSignIn from './together-sign-in.js';
import { leaveForIssuer } from './together-sign-in.js';

vi.mock('./together-sign-in.js', async (importOriginal) => ({
  ...(await importOriginal<typeof TogetherSignIn>()),
  leaveForIssuer: vi.fn(),
}));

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

const signInConfig = (policy: 'open' | 'together-only', together: boolean) =>
  http.get('*/api/config', () =>
    HttpResponse.json({ ok: true, data: { googleEnabled: false, signIn: { policy, together } } }),
  );

describe('LoginPage — closed registration (ADR-0023)', () => {
  const closed = (emailEnabled: boolean) =>
    http.get('*/api/config', () =>
      HttpResponse.json({ ok: true, data: { googleEnabled: false, emailEnabled, signIn: { policy: 'closed-registration', together: false } } }),
    );

  it('offers password and passkey only, with no sign-up, mail or demo account', async () => {
    server.use(closed(false));
    await renderLoginPage();

    await waitFor(() => expect(screen.queryByRole('button', { name: 'email me a sign-in link' })).not.toBeInTheDocument());
    expect(screen.getByLabelText('password')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'continue with a passkey' })).toBeInTheDocument();
    expect(screen.queryAllByRole('link')).toEqual([]);
    expect(screen.queryByText(/demo-taskoid-1234/)).not.toBeInTheDocument();
  });

  it('keeps the mailed links once a transport is configured, still without sign-up', async () => {
    server.use(closed(true));
    await renderLoginPage();

    await waitFor(() => expect(screen.queryByText(/demo-taskoid-1234/)).not.toBeInTheDocument());
    expect(screen.getByRole('button', { name: 'email me a sign-in link' })).toBeInTheDocument();
    const hrefs = screen.getAllByRole('link').map((link) => link.getAttribute('href'));
    expect(hrefs).toContain('/forgot-password');
    expect(hrefs).not.toContain('/register');
  });
});

const captureTogetherStart = (reply: () => Response) => {
  const bodies: unknown[] = [];
  server.use(
    http.post('*/sign-in/together', async ({ request }) => {
      bodies.push(await request.json());
      return reply();
    }),
  );
  return bodies;
};

const visit = (url: string) => window.history.replaceState(null, '', url);

describe('LoginPage — Together sign-in (ADR-0022)', () => {
  afterEach(() => {
    visit('/');
    vi.mocked(leaveForIssuer).mockReset();
  });

  it('keeps the dormant default free of any Together action', async () => {
    await renderLoginPage();

    expect(await screen.findByRole('button', { name: 'continue with a passkey' })).toBeInTheDocument();
    expect(screen.getByLabelText('password')).toBeInTheDocument();
    expect(screen.getByText(/demo-taskoid-1234/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /together/i })).not.toBeInTheDocument();
  });

  it('offers Together beside every existing method under the open policy', async () => {
    server.use(signInConfig('open', true));
    const bodies = captureTogetherStart(() => HttpResponse.json({ url: 'https://together.example/authorize?state=s' }));

    await renderLoginPage();
    await userEvent.click(await screen.findByRole('button', { name: 'continue with Together' }));

    expect(screen.getByLabelText('password')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'sign in' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'email me a sign-in link' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'forgot password?' })).toBeInTheDocument();
    await vi.waitFor(() => expect(leaveForIssuer).toHaveBeenCalledWith('https://together.example/authorize?state=s'));
    expect(bodies).toEqual([{ callbackURL: '/app' }]);
  });

  it('renders Together as the only action under together-only', async () => {
    server.use(signInConfig('together-only', true));

    await renderLoginPage('pl');

    expect(await screen.findByRole('button', { name: 'Zaloguj się przez Together' })).toBeInTheDocument();
    expect(screen.getAllByRole('button')).toHaveLength(1);
    expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
    expect(document.querySelector('input[type="password"]')).toBeNull();
    expect(screen.queryByRole('link')).not.toBeInTheDocument();
    expect(screen.queryByText(/demo-taskoid-1234/)).not.toBeInTheDocument();
  });

  it('keeps the second-factor step under together-only', async () => {
    server.use(signInConfig('together-only', true));
    visit('/login?twoFactor=required');

    await renderLoginPage();

    expect(await screen.findByLabelText('two-factor code')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'continue with Together' })).not.toBeInTheDocument();
  });

  it('explains a denied sign-in and shows only the caller’s own subject', async () => {
    server.use(signInConfig('together-only', true));
    visit('/login?error=sign_in_denied#subject=user-7f3a%7Cabc');

    await renderLoginPage();

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('This Together account cannot sign in to this instance.');
    expect(alert).toHaveTextContent('Your Together account id: user-7f3a|abc');
  });

  it('drops a subject that is not a plain printable identifier', async () => {
    visit(`/login?error=sign_in_denied#subject=${encodeURIComponent('<img src=x onerror=alert(1)>')}`);

    await renderLoginPage();

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('This Together account cannot sign in to this instance.');
    expect(alert).not.toHaveTextContent(/account id|img|onerror/);
    expect(document.querySelector('img')).toBeNull();
  });

  it.each([
    ['sign_in_failed', 'Sign-in with Together did not complete. Try again.'],
    ['sign_in_unavailable', 'Sign-in with Together is unavailable right now. Try again in a moment.'],
  ])('maps the %s callback state to a fixed message', async (error, message) => {
    visit(`/login?error=${error}#subject=leaked-subject`);

    await renderLoginPage();

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent(message);
    expect(alert).not.toHaveTextContent('leaked-subject');
  });

  it('never reflects an unknown error parameter', async () => {
    visit('/login?error=%3Cb%3Eid_token%3Deyj%3C%2Fb%3E');

    await renderLoginPage();

    await screen.findByRole('button', { name: 'sign in' });
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(document.body).not.toHaveTextContent('id_token');
  });

  it('shows the unavailable message without leaking server detail when the start fails', async () => {
    server.use(signInConfig('together-only', true));
    captureTogetherStart(() =>
      HttpResponse.json({ code: 'SIGN_IN_UNAVAILABLE', message: 'discovery failed: ECONNREFUSED 10.0.0.4' }, { status: 503 }),
    );

    await renderLoginPage();
    await userEvent.click(await screen.findByRole('button', { name: 'continue with Together' }));

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Sign-in with Together is unavailable right now. Try again in a moment.');
    expect(alert).not.toHaveTextContent(/ECONNREFUSED|discovery/);
    expect(leaveForIssuer).not.toHaveBeenCalled();
  });

  it('sends only the fixed return path whatever the login URL carries (SEC-25)', async () => {
    server.use(signInConfig('together-only', true));
    visit('/login?callbackURL=https%3A%2F%2Fevil.example%2F&redirect=%2F%2Fevil.example&returnTo=%2F%5Cevil.example');
    const bodies = captureTogetherStart(() => HttpResponse.json({ url: 'https://together.example/authorize' }));

    await renderLoginPage();
    await userEvent.click(await screen.findByRole('button', { name: 'continue with Together' }));

    await vi.waitFor(() => expect(leaveForIssuer).toHaveBeenCalledOnce());
    expect(bodies).toEqual([{ callbackURL: '/app' }]);
  });

  it.each(['javascript:alert(1)', 'data:text/html,hi', '//evil.example/authorize', 'not a url'])(
    'refuses to navigate to a non-http authorization URL: %s',
    async (url) => {
      server.use(signInConfig('together-only', true));
      captureTogetherStart(() => HttpResponse.json({ url }));

      await renderLoginPage();
      await userEvent.click(await screen.findByRole('button', { name: 'continue with Together' }));

      expect(await screen.findByRole('alert')).toHaveTextContent('Sign-in with Together is unavailable right now.');
      expect(leaveForIssuer).not.toHaveBeenCalled();
    },
  );
});
