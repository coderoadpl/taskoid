import { ThemeProvider } from '@mui/material/styles';
import { createMemoryHistory, createRootRoute, createRoute, createRouter, Outlet, RouterProvider } from '@tanstack/react-router';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { Overview, Portfolio } from '@taskoid/contract';

import { ProjectCover, projectCoverPreset } from '../../components/ui/ProjectCover.js';
import { ProjectDialogContext, type ProjectDialogValue } from '../../components/ui/project-dialog-context.js';
import { TaskInspectorContext, type TaskInspectorValue } from '../../components/ui/task-inspector-context.js';
import { renderWithProviders } from '../../test/render.js';
import { server } from '../../test/server.js';
import { createTaskoidTheme } from '../../theme/taskoid-theme.js';
import { OverviewPage } from './OverviewPage.js';
import {
  EDGE_OVERVIEW, EMPTY_OVERVIEW, EMPTY_PORTFOLIO, GARDEN, INBOX, INBOX_PORTFOLIO, LIFE, ONLY_INBOX, OVERVIEW, PORTFOLIO, PROJECTS, prj, THREAD_URL,
} from './overview.fixture.js';

const ok = (data: unknown) => HttpResponse.json({ ok: true, data });

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], shouldAdvanceTime: true });
  vi.setSystemTime(new Date(2026, 11, 14, 12));
});

afterEach(() => vi.useRealTimers());

const serve = (overview: Overview, portfolio: Portfolio | 'error', projects: readonly unknown[]) => {
  const portfolioQueries: URLSearchParams[] = [];
  server.use(
    http.get('/api/v1/overview', () => ok(overview)),
    http.get('/api/v1/portfolio', ({ request }) => {
      portfolioQueries.push(new URL(request.url).searchParams);
      return portfolio === 'error'
        ? HttpResponse.json({ ok: false, error: { code: 'internal', message: 'boom' } }, { status: 500 })
        : ok(portfolio);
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
  it('starts expanded, focuses one pillar and restores all details with either control', async () => {
    const projects = PROJECTS.map((project) => ({ ...project, parentId: null }));
    serve(OVERVIEW, PORTFOLIO, projects);
    await renderOverview();
    const life = await screen.findByRole('button', { name: /Pillar 01 .*Life/u });
    expect(screen.getByRole('region', { name: 'Garden' })).toBeVisible();
    expect(screen.getByRole('region', { name: 'Life' })).toBeVisible();
    await userEvent.click(life);
    expect(life).toHaveAttribute('aria-pressed', 'true');
    expect(screen.queryByRole('region', { name: 'Garden' })).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'All pillars' }));
    expect(screen.getByRole('region', { name: 'Garden' })).toBeVisible();
    await userEvent.click(life);
    await userEvent.click(life);
    expect(life).toHaveAttribute('aria-pressed', 'false');
    expect(screen.getByRole('region', { name: 'Garden' })).toBeVisible();
  });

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
    expect(queries[0]?.get('from')).toBe('2021-12-20');
    expect(queries[0]?.get('to')).toBe('2031-12-08');
    expect(screen.queryByRole('region', { name: 'Epics outside the timeline' })).not.toBeInTheDocument();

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

  it('lists a task that is blocked and needs a decision once with both tags', async () => {
    serve(EDGE_OVERVIEW, INBOX_PORTFOLIO, PROJECTS);
    const errors = vi.spyOn(console, 'error');
    await renderOverview();

    const attention = await screen.findByRole('region', { name: 'Needs attention' });
    const rows = within(attention).getAllByRole('button', { name: /LIF-2/u });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toHaveTextContent('Agent review');
    expect(rows[0]).toHaveTextContent('Blocked');
    expect(within(attention).getAllByRole('button')).toHaveLength(2);
    expect(errors.mock.calls.flat().join(' ')).not.toMatch(/same key/u);
    errors.mockRestore();
  });

  it('shows Inbox epics and epics outside the portfolio window instead of dropping them', async () => {
    serve(EDGE_OVERVIEW, INBOX_PORTFOLIO, PROJECTS);
    await renderOverview();

    const inbox = await screen.findByRole('region', { name: 'Inbox' });
    expect(within(inbox).getByRole('link', { name: 'Sort the attic' })).toHaveAttribute('href', '/app/epics/E-3');
    expect(within(inbox).getByRole('link', { name: 'Inbox' })).toHaveAttribute('href', `/app/tasks?project=${prj(INBOX)}`);
    const outside = screen.getByRole('region', { name: 'Epics outside the timeline' });
    expect(within(outside).getByRole('link', { name: 'Ancient plan' })).toHaveAttribute('href', '/app/epics/E-9');
    expect(within(outside).queryByText('Sort the attic')).not.toBeInTheDocument();
    expect(kpi('Epics')).toHaveTextContent('4');
  });

  it('keeps the overview visible with a warning and every epic listed when the portfolio fails', async () => {
    serve(OVERVIEW, 'error', PROJECTS);
    await renderOverview();

    expect(await screen.findByText('Epics could not be loaded. Projects, tasks and agent sessions below are current.')).toBeInTheDocument();
    const life = screen.getByRole('region', { name: 'Life' });
    expect(within(life).getByRole('link', { name: 'Garden' })).toBeInTheDocument();
    const outside = screen.getByRole('region', { name: 'Epics outside the timeline' });
    expect(within(outside).getAllByRole('link').map((link) => link.textContent)).toEqual(['Launch garden', 'Write memoir']);
    expect(screen.getByRole('region', { name: 'Agent sessions' })).toBeInTheDocument();
  });

  it('invites the first project and reports a quiet day when nothing is set up', async () => {
    serve(EMPTY_OVERVIEW, EMPTY_PORTFOLIO, ONLY_INBOX);
    const { dialog } = await renderOverview();

    await userEvent.click(await screen.findByRole('button', { name: 'Create first project' }));
    expect(dialog.create).toHaveBeenCalledWith();
    expect(screen.getByText('No projects yet')).toBeInTheDocument();
    expect(screen.getByText('Nothing needs you right now')).toBeInTheDocument();
    expect(screen.queryByRole('region', { name: 'Agent sessions' })).not.toBeInTheDocument();
    expect(screen.queryByText('Active agents')).not.toBeInTheDocument();
    expect(kpi('Blocked')).toHaveTextContent('0');
    expect(screen.getByRole('link', { name: 'Portfolio' })).toHaveAttribute('href', '/app/portfolio');
  });
});

describe('ProjectCover', () => {
  it.each([
    ['blue', 'PRODA', 'mountains'], ['indigo', 'A', 'mountains'], ['violet', 'A', 'mountains'],
    ['green', 'B', 'forest'], ['emerald', 'B', 'forest'], ['teal', 'B', 'forest'],
    ['rose', 'AI', 'waves'], ['red', 'C', 'waves'], ['orange', 'A', 'dunes'], ['amber', 'B', 'waves'],
    ['cyan', 'A', 'horizon'], ['cyan', 'B', 'waves'], ['slate', 'A', 'mountains'], ['gray', 'B', 'horizon'],
  ])('selects a stable landscape for %s / %s', (color, key, scene) => {
    expect(projectCoverPreset(color, key).scene).toEqual(scene);
  });

  it('uses the scheme variables for every scene and keeps decorative SVGs out of accessible names', () => {
    const { container } = renderWithProviders(
      <ThemeProvider theme={createTaskoidTheme()} storageManager={null}>
        {['blue', 'green', 'rose', 'amber', 'cyan'].map((color) => <ProjectCover key={color} color={color} projectKey="A" />)}
      </ThemeProvider>,
    );
    expect(container.querySelectorAll('svg[aria-hidden="true"]')).toHaveLength(5);
    for (const sky of container.querySelectorAll('rect')) {
      expect(sky.getAttribute('fill')).toMatch(/^var\(--mui-palette-taskoid-cover-/u);
    }
  });
});
