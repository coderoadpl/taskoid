import { createMemoryHistory, createRootRoute, createRoute, createRouter, Outlet, RouterProvider } from '@tanstack/react-router';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { Portfolio } from '@taskoid/contract';

import { localDate } from '../../lib/due.js';
import { renderWithProviders } from '../../test/render.js';
import { server } from '../../test/server.js';
import { defaultWindow, shiftWindow } from './core/index.js';
import { EMPTY_PORTFOLIO, GARDEN, LIFE, PORTFOLIO, PROJECTS, prj, THREAD_URL } from './overview.fixture.js';
import { PortfolioPage } from './PortfolioPage.js';

const ok = (data: unknown) => HttpResponse.json({ ok: true, data });

const serve = (portfolio: Portfolio) => {
  const queries: URLSearchParams[] = [];
  server.use(
    http.get('/api/v1/portfolio', ({ request }) => {
      queries.push(new URL(request.url).searchParams);
      return ok(portfolio);
    }),
    http.get('/api/v1/projects', () => ok({ items: PROJECTS, nextCursor: null })),
  );
  return queries;
};

const desktop = (matches: boolean) => vi.stubGlobal('matchMedia', (query: string) => ({
  matches, media: query, onchange: null,
  addListener: () => undefined, removeListener: () => undefined, addEventListener: () => undefined, removeEventListener: () => undefined, dispatchEvent: () => false,
}));

const renderPortfolio = async () => {
  const rootRoute = createRootRoute({ component: Outlet });
  const routes = ['/app/portfolio', '/app/overview', '/app/tasks', '/app/epics/$epicRef'].map((path) =>
    createRoute({ getParentRoute: () => rootRoute, path, component: path === '/app/portfolio' ? PortfolioPage : () => <p>{`page ${path}`}</p> }));
  const router = createRouter({ routeTree: rootRoute.addChildren(routes), history: createMemoryHistory({ initialEntries: ['/app/portfolio'] }) });
  await router.load();
  renderWithProviders(<RouterProvider router={router} />);
  return router;
};

afterEach(() => vi.unstubAllGlobals());

describe('PortfolioPage', () => {
  it('draws the tree beside clickable bars, ticks and a today line on desktop', async () => {
    desktop(true);
    serve(PORTFOLIO);
    const router = await renderPortfolio();

    const bar = await screen.findByRole('link', { name: /^E-1 Launch garden, 40% done, ends .*, projected, Blocked$/u });
    expect(bar).toHaveAttribute('href', '/app/epics/E-1');
    expect(bar).toHaveTextContent('target');
    expect(screen.getByRole('link', { name: 'Life' })).toHaveAttribute('href', `/app/tasks?project=${prj(LIFE)}`);
    expect(screen.getByRole('link', { name: 'Garden' })).toHaveAttribute('href', `/app/tasks?project=${prj(GARDEN)}`);
    expect(screen.getByText('Epics without a project')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /^E-2 Write memoir/u })).toHaveAttribute('href', '/app/epics/E-2');

    const [web, other] = screen.getAllByLabelText(/^Claude Code on elitedesk/u);
    expect(web).toHaveAttribute('href', THREAD_URL);
    expect(web).toHaveAttribute('rel', 'noopener noreferrer');
    expect(other).not.toHaveAttribute('href');

    await userEvent.click(bar);
    await waitFor(() => expect(router.state.location.pathname).toBe('/app/epics/E-1'));
  });

  it('stacks epic cards on a phone with the span, projection, progress and sessions', async () => {
    desktop(false);
    serve(PORTFOLIO);
    await renderPortfolio();

    const card = await screen.findByRole('article', { name: 'E-1 Launch garden' });
    expect(within(card).getByRole('link', { name: 'Launch garden' })).toHaveAttribute('href', '/app/epics/E-1');
    expect(card).toHaveTextContent('→');
    expect(card).toHaveTextContent('(projected)');
    expect(card).toHaveTextContent('Blocked');
    expect(card).toHaveTextContent('1 agent session');
    expect(within(card).getByRole('progressbar')).toHaveAttribute('aria-valuenow', '40');
    expect(within(card).getByRole('button', { name: 'Copy link' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Garden' })).toBeInTheDocument();
    expect(screen.getByRole('article', { name: 'E-2 Write memoir' })).not.toHaveTextContent('(projected)');
  });

  it('moves the window with presets, arrows, dates and the closed toggle', async () => {
    const queries = serve(EMPTY_PORTFOLIO);
    await renderPortfolio();

    expect(await screen.findByText('Nothing on the timeline in this window')).toBeInTheDocument();
    const today = localDate(new Date());
    const year = defaultWindow(today);
    expect(queries.at(-1)?.get('from')).toBe(year.from);
    expect(queries.at(-1)?.get('to')).toBe(year.to);
    expect(queries.at(-1)?.get('includeClosed')).toBe('false');

    await userEvent.click(screen.getByRole('button', { name: 'Quarter' }));
    const quarter = defaultWindow(today, 'quarter');
    await waitFor(() => expect(queries.at(-1)?.get('to')).toBe(quarter.to));
    expect(screen.getByRole('button', { name: 'Quarter' })).toHaveAttribute('aria-pressed', 'true');

    await userEvent.click(screen.getByRole('button', { name: 'Next period' }));
    await waitFor(() => expect(queries.at(-1)?.get('from')).toBe(shiftWindow(quarter, 1).from));
    await userEvent.click(screen.getByRole('button', { name: 'Previous period' }));
    await userEvent.click(screen.getByRole('button', { name: 'Previous period' }));
    await waitFor(() => expect(queries.at(-1)?.get('from')).toBe(shiftWindow(quarter, -1).from));
    await userEvent.click(screen.getByRole('button', { name: 'Today' }));
    await waitFor(() => expect(queries.at(-1)?.get('from')).toBe(quarter.from));

    const from = screen.getByLabelText('From');
    await userEvent.clear(from);
    await userEvent.type(from, '2030-02-03{Enter}');
    await waitFor(() => expect(queries.at(-1)?.get('to')).toBe('2030-02-03'));
    expect(queries.at(-1)?.get('from')).toBe(quarter.to);

    await userEvent.click(screen.getByRole('switch', { name: 'Include closed' }));
    await waitFor(() => expect(queries.at(-1)?.get('includeClosed')).toBe('true'));
    expect(screen.getByRole('link', { name: 'Overview' })).toHaveAttribute('href', '/app/overview');
  });
});
