import { epicToWire } from '@taskoid/contract';
import { epicProgress, type Epic, type EpicProgress } from '@taskoid/domain';
import { epicFixture } from '@taskoid/domain/epic-fixture.js';
import { projectListItemToWire, projectToWire, toProblem } from '@taskoid/contract';
import { projectSchema } from '@taskoid/domain';
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from '@tanstack/react-router';
import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { delay, http, HttpResponse } from 'msw';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';

import { actions } from './api.js';
import { renderWithProviders } from './test/render.js';
import { server } from './test/server.js';
import { AppLayout } from './AppLayout.js';
import { MembersPage } from './features/members/MembersPage.js';
import { THEME_STORAGE_KEY, ThemeModeProvider } from './theme-mode.js';

const epicWire = (number: number, patch: Partial<Epic> = {}, progress: EpicProgress = epicProgress([])) => epicToWire(epicFixture(number, patch), progress);


const meAcme = {
  userId: 'u1',
  email: 'demo@taskoid.test',
  name: 'Demo',
  emailVerified: true,
  tenant: { id: 't1', slug: 'acme', name: 'Acme Inc', staffRole: 'owner', memberId: null },
};
const acme = { tenant: { id: 't1', slug: 'acme', name: 'Acme Inc' }, staffRole: 'owner' };
const globex = { tenant: { id: 't2', slug: 'globex', name: 'Globex Inc' }, staffRole: 'admin' };

const renderApp = async (initial = '/app', taskHandler = emptyTasks) => {
  server.use(taskHandler);
  const rootRoute = createRootRoute({});
  const loginRoute = createRoute({ getParentRoute: () => rootRoute, path: '/login', component: () => <p>login page</p> });
  const layout = createRoute({ getParentRoute: () => rootRoute, path: '/app', component: AppLayout });
  const index = createRoute({ getParentRoute: () => layout, path: '/', component: () => <p>ledger content</p> });
  const settings = createRoute({ getParentRoute: () => layout, path: 'settings', component: () => <p>settings page</p> });
  const board = createRoute({ getParentRoute: () => layout, path: 'board', component: () => <p>board page</p> });
  const teamBoard = createRoute({ getParentRoute: () => layout, path: 'team-board', component: () => <p>team page</p> });
  const members = createRoute({ getParentRoute: () => layout, path: 'members', component: () => <p>members page</p> });
  const tasks = createRoute({ getParentRoute: () => layout, path: 'tasks', component: () => <p>tasks page</p> });
  const epics = createRoute({ getParentRoute: () => layout, path: 'epics', component: () => <p>epics page</p> });
  const epic = createRoute({ getParentRoute: () => layout, path: 'epics/$epicRef', component: () => <p>epic page</p> });
  const settingsStaff = createRoute({ getParentRoute: () => layout, path: 'settings/staff', component: () => <p>staff page</p> });
  const router = createRouter({
    routeTree: rootRoute.addChildren([
      loginRoute,
      layout.addChildren([index, settings, settingsStaff, board, teamBoard, members, tasks, epics, epic]),
    ]),
    history: createMemoryHistory({ initialEntries: [initial] }),
  });
  await router.load();
  return renderWithProviders(
    <ThemeModeProvider>
      <RouterProvider router={router} />
    </ThemeModeProvider>,
  );
};

const emptyTasks = http.get('/api/v1/tasks', () => HttpResponse.json({ ok: true, data: { items: [], nextCursor: null } }));

const tenantHandlers = (me: unknown = meAcme) => [
  http.get('/api/me', () => HttpResponse.json({ ok: true, data: me })),
  http.get('/api/tenants', () =>
    HttpResponse.json({ ok: true, data: { tenants: [acme, globex], canCreateTenant: true } }),
  ),
];

afterEach(() => vi.unstubAllGlobals());

describe('AppLayout', () => {
  it('shows open counts and restores both project and group collapse from browser storage', async () => {
    const store = new Map<string, string>();
    vi.stubGlobal('localStorage', { getItem: (key: string) => store.get(key) ?? null, setItem: (key: string, value: string) => store.set(key, value) });
    const rootId = '018f1234-5678-7000-8000-000000000003';
    const childId = '018f1234-5678-7000-8000-000000000009';
    const root = projectSchema.parse({
      tenantId: 't1', id: rootId, parentId: null, key: 'WEB', name: 'Website', color: 'orange',
      description: '', icon: null, sensitivity: 'normal', estimateScheme: 'count', isInbox: false, version: 1,
      archivedAt: null, deletedAt: null, createdAt: '2026-11-24T00:00:00.000Z', updatedAt: '2026-11-24T00:00:00.000Z',
    });
    const child = { ...root, id: childId, parentId: rootId, key: 'COPY', name: 'Copywriting', color: 'unknown-color' };
    server.use(...tenantHandlers(), http.get('/api/v1/projects', () => HttpResponse.json({ ok: true, data: {
      items: [projectListItemToWire({ ...root, openTaskCount: 1 }), projectListItemToWire({ ...child, openTaskCount: 0 })], nextCursor: null,
    } })));

    const first = await renderApp('/app', emptyTasks);
    const rootLink = await screen.findByRole('link', { name: /^Website/ });
    expect(rootLink).toHaveAttribute('href', `/app/tasks?project=${projectToWire(root).id}`);
    expect(await screen.findByLabelText('Open tasks: 1')).toBeInTheDocument();
    expect(within(await screen.findByRole('link', { name: /^Copywriting/ })).getByLabelText('Open tasks: 0')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Collapse Website' }));
    expect(screen.queryByRole('link', { name: /^Copywriting/ })).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Projects' }));
    expect(screen.queryByRole('link', { name: /^Website/ })).not.toBeInTheDocument();
    first.unmount();

    await renderApp('/app', emptyTasks);
    const group = await screen.findByRole('button', { name: 'Projects' });
    expect(group).toHaveAttribute('aria-expanded', 'false');
    await userEvent.click(group);
    const node = await screen.findByRole('button', { name: 'Expand Website' });
    expect(node).toHaveAttribute('aria-expanded', 'false');
    await userEvent.click(node);
    expect(await screen.findByRole('link', { name: /^Copywriting/ })).toBeInTheDocument();
  });
  it('renders the boot splash and no navigation while the session is unresolved', async () => {
    server.use(
      http.get('/api/me', async () => {
        await delay('infinite');
        return HttpResponse.json({ ok: true, data: meAcme });
      }),
    );

    await renderApp();

    expect(await screen.findByRole('status', { name: 'opening taskoid' })).toBeInTheDocument();
    expect(screen.queryByRole('navigation')).not.toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'ledger' })).not.toBeInTheDocument();
    expect(screen.queryByText('ledger content')).not.toBeInTheDocument();
  });

  it('renders the active child and a tenant switcher listing my tenants', async () => {
    server.use(
      http.get('/api/me', () => HttpResponse.json({ ok: true, data: meAcme })),
      http.get('/api/tenants', () =>
        HttpResponse.json({ ok: true, data: { tenants: [acme, globex], canCreateTenant: true } }),
      ),
    );

    await renderApp();

    expect(await screen.findByText('ledger content')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Switch tenant' }));
    expect(await screen.findByText('Globex Inc')).toBeInTheDocument();
  });

  it('lists the existing routes in the sidebar and marks the active one', async () => {
    server.use(...tenantHandlers());

    await renderApp('/app/board');

    expect(await screen.findByText('board page')).toBeInTheDocument();
    const nav = screen.getByRole('navigation', { name: 'Main' });
    expect(within(nav).getAllByRole('link').map((link) => link.textContent)).toEqual([
      'Overview',
      'Portfolio',
      'Inbox',
      'Today',
      'Upcoming',
      'Epics',
      'Tasks',
      'Ledger',
      'Members',
      'Board',
      'Team board',
    ]);
    expect(within(nav).getByRole('button', { name: 'Legacy' })).toHaveAttribute('aria-expanded', 'true');
    expect(within(nav).getByRole('link', { name: 'Board' })).toHaveAttribute('aria-current', 'page');
    expect(within(nav).getByRole('link', { name: 'Ledger' })).not.toHaveAttribute('aria-current');
    expect(within(nav).getByRole('link', { name: 'Today' })).toHaveAttribute('href', '/app/today');
    expect(within(nav).getByRole('link', { name: 'Overview' })).toHaveAttribute('href', '/app/overview');
    expect(within(nav).getByRole('link', { name: 'Portfolio' })).toHaveAttribute('href', '/app/portfolio');
    expect(within(nav).getByRole('button', { name: 'Add task' })).toBeInTheDocument();
    expect(screen.getByRole('navigation', { name: 'Breadcrumb' })).toHaveTextContent('Acme Inc');
  });

  it('keeps the pre-M2 boards in a collapsed Legacy section away from their pages', async () => {
    server.use(...tenantHandlers());

    await renderApp('/app');

    expect(await screen.findByText('ledger content')).toBeInTheDocument();
    const nav = screen.getByRole('navigation', { name: 'Main' });
    const legacy = within(nav).getByRole('button', { name: 'Legacy' });
    expect(legacy).toHaveAttribute('aria-expanded', 'false');
    expect(within(nav).queryByRole('link', { name: 'Board' })).not.toBeInTheDocument();
    await userEvent.click(legacy);
    expect(within(nav).getByRole('link', { name: 'Team board' })).toHaveAttribute('href', '/app/team-board');
    await userEvent.click(legacy);
    expect(within(nav).queryByRole('link', { name: 'Team board' })).not.toBeInTheDocument();
  });

  it('opens Legacy on a legacy page and lets its toggle close it there without storing the choice', async () => {
    const store = new Map<string, string>();
    vi.stubGlobal('localStorage', { getItem: (key: string) => store.get(key) ?? null, setItem: (key: string, value: string) => store.set(key, value) });
    server.use(...tenantHandlers());

    await renderApp('/app/board');

    expect(await screen.findByText('board page')).toBeInTheDocument();
    const nav = screen.getByRole('navigation', { name: 'Main' });
    const legacy = within(nav).getByRole('button', { name: 'Legacy' });
    expect(legacy).toHaveAttribute('aria-expanded', 'true');
    await userEvent.click(legacy);
    expect(legacy).toHaveAttribute('aria-expanded', 'false');
    expect(within(nav).queryByRole('link', { name: 'Board' })).not.toBeInTheDocument();
    expect([...store.values()].join()).not.toContain('legacy:open');
    await userEvent.click(legacy);
    expect(legacy).toHaveAttribute('aria-expanded', 'true');
    expect([...store.values()].join()).not.toContain('legacy:open');
  });

  it('shows the open-epic count on the Epics entry and crumbs an epic page', async () => {
    server.use(...tenantHandlers(), http.get('/api/v1/epics', () => HttpResponse.json({ ok: true, data: {
      items: [epicWire(1, { state: 'active' }), epicWire(2), epicWire(3, { state: 'completed' })],
      nextCursor: null,
    } })));

    await renderApp('/app/epics/E-1');

    expect(await screen.findByText('epic page')).toBeInTheDocument();
    const link = within(screen.getByRole('navigation', { name: 'Main' })).getByRole('link', { name: /^Epics/ });
    expect(link).toHaveAttribute('href', '/app/epics');
    expect(await within(link).findByLabelText('Open epics: 2')).toHaveTextContent('2');
    const crumbs = within(screen.getByRole('navigation', { name: 'Breadcrumb' }));
    expect(crumbs.getByText('Acme Inc')).toBeVisible();
    expect(crumbs.getByText('Epics')).toBeVisible();
  });

  it('opens quick add from the sidebar entry where no list editor is on screen', async () => {
    server.use(...tenantHandlers());

    await renderApp('/app/board');

    expect(await screen.findByText('board page')).toBeInTheDocument();
    await userEvent.click(within(screen.getByRole('navigation', { name: 'Main' })).getByRole('button', { name: 'Add task' }));
    const dialog = await screen.findByRole('dialog', { name: 'Quick add' });
    expect(within(dialog).getByLabelText('New task title')).toHaveFocus();
    await userEvent.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Quick add' })).not.toBeInTheDocument());
  });

  it('hides members from a caller without a staff role and crumbs settings sub-pages', async () => {
    server.use(...tenantHandlers({ ...meAcme, tenant: { ...meAcme.tenant, staffRole: null } }));

    await renderApp('/app/settings/staff');

    expect(await screen.findByText('staff page')).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Members' })).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Settings' })).toHaveAttribute('aria-current', 'page');
    const crumbs = within(screen.getByRole('navigation', { name: 'Breadcrumb' }));
    expect(crumbs.getByText('Acme Inc')).toBeVisible();
    expect(crumbs.getByText('Settings')).toBeVisible();
  });

  it('switches the appearance and signs out from the workspace menu', async () => {
    const storage = new Map<string, string>();
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => storage.get(key) ?? null,
      setItem: (key: string, value: string) => storage.set(key, value),
    });
    let signedOut = false;
    server.use(
      ...tenantHandlers(),
      http.post('*/sign-out', () => {
        signedOut = true;
        return HttpResponse.json({ success: true });
      }),
    );

    const { queryClient } = await renderApp();
    const previousSession = ['previous-session-fixture'];
    queryClient.setQueryDefaults(previousSession, { gcTime: Infinity });
    queryClient.setQueryData(previousSession, 'cached before sign-out');
    await screen.findByText('ledger content');
    await userEvent.click(screen.getByRole('button', { name: 'Switch tenant' }));
    const menu = await screen.findByRole('menu');
    expect(within(menu).getByText('demo@taskoid.test')).toBeInTheDocument();

    await userEvent.click(within(menu).getByRole('menuitemradio', { name: 'Logbook' }));
    expect(JSON.parse(storage.get(THEME_STORAGE_KEY) ?? '')).toEqual({ mode: 'logbook', scheme: 'system', density: 'comfortable' });
    expect(screen.getByRole('menu')).toBe(menu);
    expect(screen.getByText('ledger content')).toBeInTheDocument();

    await userEvent.click(within(menu).getByRole('menuitem', { name: 'Sign out' }));

    expect(await screen.findByText('login page')).toBeInTheDocument();
    expect(signedOut).toBe(true);
    expect(queryClient.getQueryData(previousSession)).toBeUndefined();
  });

  it('shows the create-tenant onboarding when the caller has no tenant on this host', async () => {
    server.use(
      http.get('/api/me', () => HttpResponse.json({ ok: true, data: { ...meAcme, tenant: null } })),
      http.get('/api/tenants', () =>
        HttpResponse.json({ ok: true, data: { tenants: [], canCreateTenant: true } }),
      ),
    );

    await renderApp();

    expect(await screen.findByLabelText('New tenant name')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'create tenant' })).toBeInTheDocument();
    expect(screen.queryByText('ledger content')).not.toBeInTheDocument();
  });

  it('does not offer tenant creation when the server authorization decision denies it', async () => {
    server.use(
      http.get('/api/me', () => HttpResponse.json({ ok: true, data: { ...meAcme, tenant: null } })),
      http.get('/api/tenants', () =>
        HttpResponse.json({ ok: true, data: { tenants: [], canCreateTenant: false } }),
      ),
    );

    await renderApp();

    expect(await screen.findByText('no tenant is available on this host')).toBeInTheDocument();
    expect(screen.queryByLabelText('New tenant name')).not.toBeInTheDocument();
  });

  it('treats a forbidden tenant host as onboarding, not an error', async () => {
    server.use(
      http.get('/api/me', () =>
        HttpResponse.json(toProblem({ code: 'forbidden', message: 'no access' }, { instance: '/api/test', requestId: 'test-request' }), { ...{ status: 403 }, headers: { 'content-type': 'application/problem+json' } }),
      ),
      http.get('/api/tenants', () =>
        HttpResponse.json({ ok: true, data: { tenants: [acme], canCreateTenant: true } }),
      ),
    );

    await renderApp();

    expect(await screen.findByLabelText('New tenant name')).toBeInTheDocument();
  });

  it('onboarding lists my existing tenants as switch links', async () => {
    server.use(
      http.get('/api/me', () => HttpResponse.json({ ok: true, data: { ...meAcme, tenant: null } })),
      http.get('/api/tenants', () =>
        HttpResponse.json({ ok: true, data: { tenants: [globex], canCreateTenant: true } }),
      ),
    );

    await renderApp();

    expect(await screen.findByRole('link', { name: /Globex Inc/ })).toBeInTheDocument();
  });

  it('surfaces an unexpected error rather than onboarding when me fails internally', async () => {
    server.use(
      http.get('/api/me', () =>
        HttpResponse.json(toProblem({ code: 'internal', message: 'boom' }, { instance: '/api/test', requestId: 'test-request' }), { ...{ status: 500 }, headers: { 'content-type': 'application/problem+json' } }),
      ),
    );

    await renderApp();

    expect(await screen.findByText('Something went wrong')).toBeInTheDocument();
    expect(screen.queryByLabelText('New tenant name')).not.toBeInTheDocument();
  });

  it('keeps the workspace and an open quick-add draft when a refetch of me fails internally', async () => {
    server.use(...tenantHandlers());
    const { queryClient } = await renderApp('/app/board');
    expect(await screen.findByText('board page')).toBeInTheDocument();
    await userEvent.click(within(screen.getByRole('navigation', { name: 'Main' })).getByRole('button', { name: 'Add task' }));
    const dialog = await screen.findByRole('dialog', { name: 'Quick add' });
    await userEvent.type(within(dialog).getByLabelText('New task title'), 'Half-written task');

    let refetched = false;
    server.use(
      http.get('/api/me', () => {
        refetched = true;
        return HttpResponse.json(toProblem({ code: 'internal', message: 'boom' }, { instance: '/api/test', requestId: 'test-request' }), { status: 500, headers: { 'content-type': 'application/problem+json' } });
      }),
    );
    await act(async () => {
      await queryClient.refetchQueries({ queryKey: actions.me.queryKey });
      await new Promise((flushed) => setTimeout(flushed, 0));
    });

    expect(queryClient.getQueryState(actions.me.queryKey)?.status).toBe('error');

    expect(refetched).toBe(true);
    expect(screen.queryByText('Something went wrong')).not.toBeInTheDocument();
    expect(screen.getByText('board page')).toBeInTheDocument();
    expect(within(screen.getByRole('dialog', { name: 'Quick add' })).getByLabelText('New task title')).toHaveValue('Half-written task');
  });

  it('redirects an anonymous visitor to /login', async () => {
    server.use(
      http.get('/api/me', () =>
        HttpResponse.json(toProblem({ code: 'unauthorized', message: 'login' }, { instance: '/api/test', requestId: 'test-request' }), { ...{ status: 401 }, headers: { 'content-type': 'application/problem+json' } }),
      ),
    );

    await renderApp();

    expect(await screen.findByText('login page')).toBeInTheDocument();
    expect(screen.queryByText('ledger content')).not.toBeInTheDocument();
    expect(screen.queryByRole('navigation')).not.toBeInTheDocument();
    expect(screen.queryByRole('banner')).not.toBeInTheDocument();
  });
});

interface TestMember {
  id: string;
  tenantId: string;
  userId: string | null;
  email: string;
  displayName: string | null;
  tags: string[];
  marketingConsents: never[];
  externalCustomerIds: never[];
  createdAt: string;
  lastSeenAt: string | null;
}

const member: TestMember = {
  id: 'member-1',
  tenantId: 'tenant-1',
  userId: 'user-1',
  email: 'alice@example.com',
  displayName: 'Alice Example',
  tags: ['vip'],
  marketingConsents: [],
  externalCustomerIds: [],
  createdAt: '2026-07-28T00:00:00.000Z',
  lastSeenAt: null,
};

describe('MembersPage states and mutations', () => {
  it('renders the loading state while the roster request is pending', () => {
    server.use(
      http.get('/api/members', async () => {
        await delay('infinite');
        return HttpResponse.json({ ok: true, data: { members: [] } });
      }),
    );

    renderWithProviders(<MembersPage />);

    expect(screen.getByText('reading the roster…')).toBeInTheDocument();
  });

  it('renders roster errors', async () => {
    server.use(
      http.get('/api/members', () =>
        HttpResponse.json(
          toProblem({ code: 'internal', message: 'Roster unavailable' }, { instance: '/api/test', requestId: 'test-request' }),
          { ...{ status: 500 }, headers: { 'content-type': 'application/problem+json' } },
        ),
      ),
    );

    renderWithProviders(<MembersPage />);

    expect(await screen.findByText('Something went wrong')).toBeInTheDocument();
  });

  it('renders empty and populated rosters', async () => {
    let members = [member];
    server.use(
      http.get('/api/members', () => HttpResponse.json({ ok: true, data: { members } })),
    );
    const populated = renderWithProviders(<MembersPage />);

    expect(await screen.findByText('Alice Example')).toBeInTheDocument();
    expect(screen.getByText('alice@example.com')).toBeInTheDocument();
    expect(screen.getByText('vip')).toBeInTheDocument();

    populated.unmount();
    members = [];
    renderWithProviders(<MembersPage />);

    expect(await screen.findByText('— no members yet —')).toBeInTheDocument();
  });

  it('clears the form and invalidates the roster after a successful ensure', async () => {
    const members = [member];
    let listCalls = 0;
    server.use(
      http.get('/api/members', () => {
        listCalls += 1;
        return HttpResponse.json({ ok: true, data: { members } });
      }),
      http.post('/api/members', async ({ request }) => {
        const input = z
          .object({ email: z.string(), displayName: z.string().optional() })
          .parse(await request.json());
        const created = {
          ...member,
          id: 'member-2',
          userId: null,
          email: input.email,
          displayName: input.displayName ?? null,
          tags: [],
        };
        members.push(created);
        return HttpResponse.json({ ok: true, data: { member: created, created: true } });
      }),
    );
    renderWithProviders(<MembersPage />);
    const email = await screen.findByLabelText('Member email');
    const name = screen.getByLabelText('Member display name');

    await userEvent.type(email, 'new@example.com');
    await userEvent.type(name, 'New Member');
    await userEvent.click(screen.getByRole('button', { name: 'ensure' }));

    expect(await screen.findByText('New Member')).toBeInTheDocument();
    expect(email).toHaveValue('');
    expect(name).toHaveValue('');
    expect(listCalls).toBe(2);
  });

  it('retains the form, shows the error, and invalidates after a failed ensure', async () => {
    let listCalls = 0;
    server.use(
      http.get('/api/members', () => {
        listCalls += 1;
        return HttpResponse.json({ ok: true, data: { members: [] } });
      }),
      http.post('/api/members', () =>
        HttpResponse.json(
          toProblem({ code: 'validation', message: 'Email is rejected' }, { instance: '/api/test', requestId: 'test-request' }),
          { ...{ status: 400 }, headers: { 'content-type': 'application/problem+json' } },
        ),
      ),
    );
    renderWithProviders(<MembersPage />);
    const email = await screen.findByLabelText('Member email');
    const name = screen.getByLabelText('Member display name');

    await userEvent.type(email, 'bad@example.com');
    await userEvent.type(name, 'Still Here');
    await userEvent.click(screen.getByRole('button', { name: 'ensure' }));

    expect(await screen.findByText('That request was invalid')).toBeInTheDocument();
    expect(email).toHaveValue('bad@example.com');
    expect(name).toHaveValue('Still Here');
    expect(listCalls).toBe(2);
  });
});
