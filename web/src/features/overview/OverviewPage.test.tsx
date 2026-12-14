import { createMemoryHistory, createRootRoute, createRoute, createRouter, Outlet, RouterProvider } from '@tanstack/react-router';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { describe, expect, it, vi } from 'vitest';

import type { Overview, Portfolio } from '@taskoid/contract';

import { ProjectDialogContext, type ProjectDialogValue } from '../../components/ui/project-dialog-context.js';
import { TaskInspectorContext, type TaskInspectorValue } from '../../components/ui/task-inspector-context.js';
import { renderWithProviders } from '../../test/render.js';
import { server } from '../../test/server.js';
import { OverviewPage } from './OverviewPage.js';
import { EMPTY_OVERVIEW, EMPTY_PORTFOLIO, GARDEN, LIFE, ONLY_INBOX, OVERVIEW, PORTFOLIO, PROJECTS, prj, THREAD_URL } from './overview.fixture.js';

const ok = (data: unknown) => HttpResponse.json({ ok: true, data });

const serve = (overview: Overview, portfolio: Portfolio, projects: readonly unknown[]) => {
  const portfolioQueries: URLSearchParams[] = [];
  server.use(
    http.get('/api/v1/overview', () => ok(overview)),
    http.get('/api/v1/portfolio', ({ request }) => {
      portfolioQueries.push(new URL(request.url).searchParams);
      return ok(portfolio);
    }),
    http.get('/api/v1/projects', () => ok({ items: projects, nextCursor: null })),
  );
  return portfolioQueries;
};

const renderOverview = async () => {
  const dialog: ProjectDialogValue = {
    create: vi.fn(), edit: vi.fn(),
    capabilities: () => ({ canEdit: true, canAddSubproject: true }),
  };
  const inspector: TaskInspectorValue = { openRef: null, open: vi.fn(), publishList: () => () => undefined };
  const rootRoute = createRootRoute({
    component: () => (
      <ProjectDialogContext value={dialog}>
        <TaskInspectorContext value={inspector}><Outlet /></TaskInspectorContext>
      </ProjectDialogContext>
    ),
  });
  const routes = ['/app/overview', '/app/portfolio', '/app/tasks', '/app/epics/$epicRef'].map((path) =>
    createRoute({ getParentRoute: () => rootRoute, path, component: path === '/app/overview' ? OverviewPage : () => <p>{`page ${path}`}</p> }));
  const router = createRouter({ routeTree: rootRoute.addChildren(routes), history: createMemoryHistory({ initialEntries: ['/app/overview'] }) });
  await router.load();
  renderWithProviders(<RouterProvider router={router} />);
  return { router, dialog, inspector };
};

const kpi = (label: string) => within(screen.getByRole('list', { name: 'Summary' })).getByText(label).closest('li');

describe('OverviewPage', () => {
  it('rolls the hierarchy up into KPIs and pillar cards with subprojects and epics', async () => {
    const queries = serve(OVERVIEW, PORTFOLIO, PROJECTS);
    const { router, dialog } = await renderOverview();

    const life = await screen.findByRole('region', { name: 'Life' });
    expect(kpi('Projects')).toHaveTextContent('2');
    expect(kpi('Open tasks')).toHaveTextContent('5');
    expect(kpi('Open tasks')).toHaveTextContent('1 in progress');
    expect(kpi('Epics')).toHaveTextContent('avg 40%');
    expect(kpi('Blocked')).toHaveTextContent('1');
    expect(kpi('Needs decision')).toHaveTextContent('1');
    expect(kpi('Active agents')).toHaveTextContent('1');

    expect(within(life).getByText('5 open')).toBeInTheDocument();
    expect(within(life).getByText('3 open')).toBeInTheDocument();
    expect(within(life).getByRole('link', { name: 'Garden' })).toHaveAttribute('href', `/app/tasks?project=${prj(GARDEN)}`);
    expect(within(life).getByRole('link', { name: 'Launch garden' })).toHaveAttribute('href', '/app/epics/E-1');
    expect(within(life).getByText('Blocked')).toBeInTheDocument();
    expect(within(life).getByRole('progressbar')).toHaveAttribute('aria-valuenow', '40');
    expect(screen.getByRole('region', { name: 'Epics without a project' })).toHaveTextContent('Write memoir');
    expect(queries[0]?.get('from')).toMatch(/^\d{4}-\d{2}-\d{2}$/u);

    await userEvent.click(within(life).getByRole('button', { name: 'Add a subproject to Life' }));
    expect(dialog.create).toHaveBeenCalledWith(prj(LIFE));
    await userEvent.click(within(life).getByRole('button', { name: 'Edit Life' }));
    expect(dialog.edit).toHaveBeenCalledWith(prj(LIFE));

    await userEvent.click(within(life).getByRole('button', { name: 'Collapse Life' }));
    expect(within(life).queryByRole('link', { name: 'Garden' })).not.toBeInTheDocument();
    await userEvent.click(within(life).getByRole('button', { name: 'Expand Life' }));

    await userEvent.click(within(life).getByRole('link', { name: 'Life' }));
    await waitFor(() => expect(router.state.location.pathname).toBe('/app/tasks'));
  });

  it('opens attention rows in the inspector and links agent sessions safely', async () => {
    serve(OVERVIEW, PORTFOLIO, PROJECTS);
    const { inspector } = await renderOverview();

    const attention = await screen.findByRole('region', { name: 'Needs attention' });
    const blocked = within(attention).getByRole('button', { name: /LIF-2/u });
    await userEvent.click(blocked);
    expect(inspector.open).toHaveBeenCalledWith('LIF-2', blocked);
    expect(within(attention).getByRole('button', { name: /LIF-3/u })).toHaveTextContent('Agent question');

    const sessions = screen.getByRole('region', { name: 'Agent sessions' });
    const items = within(sessions).getAllByRole('listitem');
    expect(items).toHaveLength(2);
    const [active, unrouted] = items;
    expect(active).toHaveTextContent('Claude Code');
    expect(active).toHaveTextContent('Life');
    expect(within(active ?? sessions).getByRole('link', { name: 'Open thread' })).toHaveAttribute('href', THREAD_URL);
    expect(unrouted).toHaveTextContent('Not linked to a task');
    expect(unrouted).toHaveTextContent('Loose ends');
    expect(within(unrouted ?? sessions).queryByRole('link')).not.toBeInTheDocument();
    expect(within(unrouted ?? sessions).getByRole('button', { name: 'Copy link' })).toBeInTheDocument();
  });

  it('invites the first project and reports a quiet day when nothing is set up', async () => {
    serve(EMPTY_OVERVIEW, EMPTY_PORTFOLIO, ONLY_INBOX);
    const { dialog } = await renderOverview();

    await userEvent.click(await screen.findByRole('button', { name: 'Create first project' }));
    expect(dialog.create).toHaveBeenCalledWith();
    expect(screen.getByText('No projects yet')).toBeInTheDocument();
    expect(screen.getByText('Nothing needs you right now')).toBeInTheDocument();
    expect(screen.getByText('No agent sessions right now')).toBeInTheDocument();
    expect(kpi('Blocked')).toHaveTextContent('0');
    expect(screen.getByRole('link', { name: 'Portfolio' })).toHaveAttribute('href', '/app/portfolio');
  });
});
