import { createMemoryHistory, createRootRoute, createRoute, createRouter, Outlet, RouterProvider } from '@tanstack/react-router';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { delay, http, HttpResponse } from 'msw';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { Portfolio } from '@taskoid/contract';

import { renderWithProviders } from '../../test/render.js';
import { server } from '../../test/server.js';
import { defaultWindow, shiftWindow } from './core/index.js';
import { EMPTY_PORTFOLIO, GARDEN, INBOX, INBOX_PORTFOLIO, LIFE, PORTFOLIO, PROJECTS, prj, RESUME_COMMAND, SESSION_ID, THREAD_URL } from './overview.fixture.js';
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

const TODAY = '2026-12-14';

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], shouldAdvanceTime: true });
  vi.setSystemTime(new Date(2026, 11, 14, 12));
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const expectAllSessions = (scope: HTMLElement) => {
  const sessions = within(scope).getAllByRole('listitem', { name: 'Agent session' });
  expect(sessions).toHaveLength(3);
  const [antigravity, codex, claude] = sessions;
  expect(claude).toHaveTextContent('Claude Code');
  expect(within(claude ?? scope).getByRole('link', { name: 'Open thread' })).toHaveAttribute('href', THREAD_URL);
  expect(codex).toHaveTextContent('Codex');
  expect(codex).toHaveTextContent('mac-pro');
  expect(within(codex ?? scope).getByRole('button', { name: 'Copy resume command' })).toHaveAttribute('title', RESUME_COMMAND);
  expect(antigravity).toHaveTextContent('Antigravity');
  expect(within(antigravity ?? scope).getByRole('button', { name: 'Copy session id' })).toHaveAttribute('title', SESSION_ID);
};

describe('PortfolioPage', () => {
  it('groups target and end dates into calendar quarters and updates with the window', async () => {
    desktop(true);
    serve(PORTFOLIO);
    await renderPortfolio();
    const summary = await screen.findByRole('list', { name: 'Milestones' });
    const quarters = within(summary).getAllByRole('listitem');
    expect(quarters).toHaveLength(4);
    expect(quarters[1]).toHaveTextContent('Q2Milestones: 2');
    expect(within(summary).getByRole('link', { name: 'E-1' })).toHaveAttribute('href', '/app/epics/E-1');
    expect(within(summary).getByRole('link', { name: 'E-2' })).toHaveAttribute('href', '/app/epics/E-2');
    await userEvent.click(screen.getByRole('button', { name: 'Quarter' }));
    const updated = await screen.findByRole('list', { name: 'Milestones' });
    expect(within(updated).queryByRole('link')).not.toBeInTheDocument();
  });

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

    await userEvent.click(bar);
    await waitFor(() => expect(router.state.location.pathname).toBe('/app/epics/E-1'));
  });

  it('groups same-day sessions into one tick whose popover reaches every session', async () => {
    desktop(true);
    serve(PORTFOLIO);
    await renderPortfolio();

    const tick = await screen.findByRole('button', { name: '3 agent sessions, 2027-01-05' });
    expect(tick).toHaveTextContent('3');
    expect(tick).toHaveAttribute('aria-expanded', 'false');
    await userEvent.click(tick);
    const popover = await screen.findByRole('dialog', { name: '3 agent sessions, 2027-01-05' });
    expectAllSessions(popover);
    expect(within(popover).getByRole('link', { name: 'Open thread' })).toHaveAttribute('rel', 'noopener noreferrer');

    const writeText = vi.fn(() => Promise.resolve());
    vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText } });
    await userEvent.click(within(popover).getByRole('button', { name: 'Copy resume command' }));
    expect(await within(popover).findByText('Copied')).toBeInTheDocument();
    expect(writeText).toHaveBeenCalledWith(RESUME_COMMAND);
    await userEvent.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  });

  it('keeps Inbox epics on the timeline under their own group', async () => {
    desktop(true);
    serve(INBOX_PORTFOLIO);
    await renderPortfolio();

    expect(await screen.findByRole('link', { name: /^E-3 Sort the attic/u })).toHaveAttribute('href', '/app/epics/E-3');
    expect(screen.getByRole('link', { name: 'Inbox' })).toHaveAttribute('href', `/app/tasks?project=${prj(INBOX)}`);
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
    expect(card).toHaveTextContent('3 agent sessions');
    expect(within(card).getByRole('progressbar')).toHaveAttribute('aria-valuenow', '40');
    expectAllSessions(card);
    expect(screen.getByRole('heading', { name: 'Garden' })).toBeInTheDocument();
    expect(screen.getByRole('article', { name: 'E-2 Write memoir' })).not.toHaveTextContent('(projected)');
  });

  it('lists Inbox epics as cards on a phone', async () => {
    desktop(false);
    serve(INBOX_PORTFOLIO);
    await renderPortfolio();

    expect(await screen.findByRole('article', { name: 'E-3 Sort the attic' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Inbox' })).toBeInTheDocument();
  });

  it('keeps presets on the real date while the first portfolio is still loading', async () => {
    const queries: URLSearchParams[] = [];
    server.use(
      http.get('/api/v1/portfolio', async ({ request }) => {
        queries.push(new URL(request.url).searchParams);
        await delay('infinite');
        return ok(EMPTY_PORTFOLIO);
      }),
      http.get('/api/v1/projects', () => ok({ items: PROJECTS, nextCursor: null })),
    );
    await renderPortfolio();

    expect(await screen.findByText('Loading portfolio')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Quarter' }));
    await waitFor(() => expect(queries.at(-1)?.get('to')).toBe('2027-02-28'));
    expect(queries.at(-1)?.get('from')).toBe('2026-12-01');
  });

  it('moves the window with presets, arrows, dates and the closed toggle', async () => {
    const queries = serve(EMPTY_PORTFOLIO);
    await renderPortfolio();

    expect(await screen.findByText('Nothing on the timeline in this window')).toBeInTheDocument();
    const year = defaultWindow(TODAY);
    expect(year).toEqual({ preset: 'year', from: '2026-12-01', to: '2027-12-31' });
    expect(queries.at(-1)?.get('from')).toBe(year.from);
    expect(queries.at(-1)?.get('to')).toBe(year.to);
    expect(queries.at(-1)?.get('includeClosed')).toBe('false');

    await userEvent.click(screen.getByRole('button', { name: 'Quarter' }));
    const quarter = defaultWindow(TODAY, 'quarter');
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
