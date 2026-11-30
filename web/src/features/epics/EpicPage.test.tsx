import { epicToWire } from '@taskoid/contract';
import { epicProgress, type Epic, type EpicProgress } from '@taskoid/domain';
import { epicFixture } from '@taskoid/domain/epic-fixture.js';
import { createMemoryHistory, createRootRoute, createRoute, createRouter, Outlet, RouterProvider, useParams } from '@tanstack/react-router';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { delay, http, HttpResponse } from 'msw';
import { afterEach, describe, expect, it } from 'vitest';

import { projectListItemToWire, taskListItem, toProblem } from '@taskoid/contract';
import { taskFixture } from '@taskoid/domain/task-fixture.js';

import { actions } from '../../api.js';
import { LivePresenceContext, type LivePresenceValue } from '../../components/ui/live-presence-context.js';
import { fakePresence } from '../../components/ui/live-presence.fixture.js';
import { renderWithProviders } from '../../test/render.js';
import { server } from '../../test/server.js';
import { epicsSelectors, send } from './index.web.js';
import { EpicPage, type EpicTaskAdd } from './EpicPage.js';

const epicWire = (number: number, patch: Partial<Epic> = {}, progress: EpicProgress = epicProgress([])) => epicToWire(epicFixture(number, patch), progress);


const renderAdd = ({ projectId, epicId, label }: EpicTaskAdd) => <button type="button" data-project={projectId} data-epic={epicId}>{label}</button>;

const EpicRoute = () => {
  const epicRef = useParams({ strict: false, select: (params) => params.epicRef ?? '' });
  return <EpicPage epicRef={epicRef} renderAdd={renderAdd} />;
};

const renderEpic = async (ref = 'E-1', presence: LivePresenceValue | null = null) => {
  const rootRoute = createRootRoute({ component: Outlet });
  const epicsRoute = createRoute({ getParentRoute: () => rootRoute, path: '/app/epics', component: () => <p>epics index</p> });
  const epicRoute = createRoute({ getParentRoute: () => rootRoute, path: '/app/epics/$epicRef', component: EpicRoute });
  const router = createRouter({
    routeTree: rootRoute.addChildren([epicsRoute, epicRoute]),
    history: createMemoryHistory({ initialEntries: [`/app/epics/${ref}`] }),
  });
  await router.load();
  const { queryClient } = renderWithProviders(<LivePresenceContext value={presence}><RouterProvider router={router} /></LivePresenceContext>);
  return { router, queryClient };
};

const ok = (data: unknown, init?: ResponseInit) => HttpResponse.json({ ok: true, data }, init);
const STATUS = { validation: 400, conflict: 409, not_found: 404, precondition_failed: 412 } as const;
const problem = (code: keyof typeof STATUS, details?: Record<string, unknown>) =>
  HttpResponse.json(
    toProblem({ code, message: code, ...(details === undefined ? {} : { details }) }, { instance: '/api/test', requestId: 'test-request' }),
    { status: STATUS[code], headers: { 'content-type': 'application/problem+json' } },
  );

const project = projectListItemToWire({
  id: taskFixture().projectId, tenantId: 't-acme', parentId: null, key: 'TKD', name: 'Taskoid', description: '', color: 'cyan', icon: null,
  sensitivity: 'normal', estimateScheme: 'count', isInbox: false, archivedAt: null, deletedAt: null,
  createdAt: '2026-11-01T00:00:00.000Z', updatedAt: '2026-11-01T00:00:00.000Z', version: 1,
});

const linked = (n: number, patch: Parameters<typeof taskFixture>[0]) =>
  taskListItem(taskFixture({ id: `3f0c2a52-7d1e-4c8b-9a10-5b6d7e8f9a0${n}`, ref: `TKD-${n}`, epicId: '018f1234-5678-7000-8000-000000000101', ...patch }));

afterEach(() => send({ type: 'undoClosed' }));

describe('EpicPage', () => {
  it('shows the header, progress and the linked root tasks grouped by status category', async () => {
    server.use(
      http.get('/api/v1/epics/:id', () => ok(epicWire(1, { name: 'Launch hosted beta', state: 'active', startedAt: '2026-11-29T00:00:00.000Z', targetOn: '2026-12-12' }, {
        total: 2, notStarted: 1, started: 0, completed: 1, cancelled: 0, percent: 50, points: null,
      }))),
      http.get('/api/v1/tasks', () => ok({ items: [
        linked(1, { title: 'Pricing page', statusCategory: 'completed' }),
        linked(2, { title: 'Billing API' }),
        linked(3, { title: 'A subtask', parentId: '3f0c2a52-7d1e-4c8b-9a10-5b6d7e8f9a02' }),
      ], nextCursor: null })),
      http.get('/api/v1/projects', () => ok({ items: [project], nextCursor: null })),
    );
    await renderEpic();

    expect(await screen.findByLabelText('Epic name')).toHaveValue('Launch hosted beta');
    expect(screen.getByText('Active')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /Epics/ })).toHaveAttribute('href', '/app/epics');
    expect(screen.getByRole('progressbar', { name: 'Progress: 1 of 2 tasks done' })).toHaveAttribute('aria-valuenow', '50');
    expect(screen.getByLabelText('Target')).toHaveValue('2026-12-12');
    expect(screen.queryByRole('button', { name: 'Start' })).not.toBeInTheDocument();
    expect(await screen.findByText('Billing API')).toBeInTheDocument();
    expect(screen.queryByText('A subtask')).not.toBeInTheDocument();
    expect(screen.getAllByRole('heading', { level: 2 }).map((heading) => heading.textContent)).toEqual(['To do', 'Done']);
    expect(await screen.findAllByText('Taskoid')).toHaveLength(2);
  });

  it('flashes and pulses a linked task row changed live, keyed by the task id', async () => {
    const billing = linked(2, { title: 'Billing API' });
    server.use(
      http.get('/api/v1/epics/:id', () => ok(epicWire(1))),
      http.get('/api/v1/tasks', () => ok({ items: [linked(1, { title: 'Pricing page' }), billing], nextCursor: null })),
      http.get('/api/v1/projects', () => ok({ items: [project], nextCursor: null })),
    );
    const presence = fakePresence();
    presence.touched.set(billing.id, 1);
    presence.agents.add(billing.id);
    await renderEpic('E-1', presence.value);

    const row = (await screen.findByText('Billing API')).closest('li');
    expect(row?.querySelector('[data-live-flash]')).not.toBeNull();
    expect(row?.querySelector('[data-agent-pulse]')).not.toBeNull();
    expect(screen.getByText('Pricing page').closest('li')?.querySelector('[data-live-flash]')).toBeNull();
  });

  it('asks whether to keep or detach open tasks when completing answers open_epic_tasks', async () => {
    const closes: unknown[] = [];
    let state: 'active' | 'completed' = 'active';
    server.use(
      http.get('/api/v1/epics/:id', () => ok(epicWire(1, { state, name: 'Launch' }))),
      http.get('/api/v1/tasks', () => ok({ items: [], nextCursor: null })),
      http.post('/api/v1/epics/:id/complete', async ({ request }) => {
        const body = await request.json();
        closes.push([request.headers.get('If-Match'), body]);
        if (closes.length === 1) return problem('conflict', { reason: 'open_epic_tasks', openCount: 3 });
        state = 'completed';
        return ok({ epic: epicWire(1, { state, name: 'Launch', version: 2 }), tasks: [] });
      }),
    );
    await renderEpic();

    await userEvent.click(await screen.findByRole('button', { name: 'Complete' }));
    const dialog = await screen.findByRole('dialog', { name: 'Complete “Launch”?' });
    expect(dialog).toHaveTextContent('3 tasks in this epic are still open.');
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    await userEvent.click(within(dialog).getByRole('button', { name: 'Keep them linked' }));

    expect(await screen.findByRole('button', { name: 'Reopen' })).toBeInTheDocument();
    expect(closes).toEqual([['"1"', {}], ['"1"', { openTasks: 'keep' }]]);
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  });

  it('saves edited fields with If-Match, deletes with an Undo toast and starts a planned epic', async () => {
    const patches: unknown[] = [];
    let version = 1;
    let state: 'planned' | 'active' = 'planned';
    server.use(
      http.get('/api/v1/epics/:id', () => ok(epicWire(1, { name: 'Draft', version, state }))),
      http.get('/api/v1/tasks', () => ok({ items: [], nextCursor: null })),
      http.patch('/api/v1/epics/:id', async ({ request }) => {
        patches.push([request.headers.get('If-Match'), await request.json()]);
        version += 1;
        return ok({ epic: epicWire(1, { name: 'Draft', version }), tasks: [] });
      }),
      http.post('/api/v1/epics/:id/start', () => {
        state = 'active';
        version += 1;
        return ok({ epic: epicWire(1, { state, version }), tasks: [] });
      }),
      http.delete('/api/v1/epics/:id', () => ok({ epic: epicWire(1, { version }), tasks: [] })),
    );
    const { router } = await renderEpic();

    const name = await screen.findByLabelText('Epic name');
    await userEvent.clear(name);
    await userEvent.type(name, 'Renamed{Enter}');
    await waitFor(() => expect(patches).toEqual([['"1"', { name: 'Renamed' }]]));
    await userEvent.click(await screen.findByRole('radio', { name: 'Rose' }));
    await waitFor(() => expect(patches).toHaveLength(2));
    const description = await screen.findByLabelText('Description');
    await userEvent.type(description, 'Why it matters');
    fireEvent.blur(description);
    await waitFor(() => expect(patches.at(-1)).toEqual(['"3"', { description: 'Why it matters' }]));
    await userEvent.click(await screen.findByRole('button', { name: 'Start' }));
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Start' })).not.toBeInTheDocument());

    await userEvent.click(screen.getByRole('button', { name: 'Delete' }));
    await waitFor(() => expect(router.state.location.pathname).toBe('/app/epics'));
    expect(epicsSelectors.undoOffer(Date.now())).toMatchObject({ id: epicWire(1).id, name: 'Draft', failure: null });
  });

  it('keeps a description draft through the rename refetch and sends the next write with the learned version', async () => {
    const patches: unknown[] = [];
    let version = 1;
    let name = 'Draft';
    let releaseRename: () => void = () => undefined;
    const renameHeld = new Promise<void>((resolve) => {
      releaseRename = resolve;
    });
    server.use(
      http.get('/api/v1/epics/:id', () => ok(epicWire(1, { name, version }))),
      http.get('/api/v1/tasks', () => ok({ items: [], nextCursor: null })),
      http.patch('/api/v1/epics/:id', async ({ request }) => {
        const body = await request.json();
        patches.push([request.headers.get('If-Match'), body]);
        if (patches.length === 1) await renameHeld;
        if (typeof body === 'object' && body !== null && 'name' in body && typeof body.name === 'string') name = body.name;
        version += 1;
        return ok({ epic: epicWire(1, { name, version }), tasks: [] });
      }),
    );
    await renderEpic();

    const nameInput = await screen.findByLabelText('Epic name');
    await userEvent.clear(nameInput);
    await userEvent.type(nameInput, 'Renamed{Enter}');
    expect(nameInput).toHaveValue('Renamed');
    const description = screen.getByLabelText('Description');
    await userEvent.type(description, 'Half typed');
    fireEvent.blur(description);
    await userEvent.click(description);
    await userEvent.type(description, ' and more');
    releaseRename();

    await waitFor(() => expect(patches).toEqual([['"1"', { name: 'Renamed' }], ['"2"', { description: 'Half typed' }]]));
    await waitFor(() => expect(version).toBe(3));
    expect(screen.getByLabelText('Description')).toHaveValue('Half typed and more');
    expect(screen.getByLabelText('Epic name')).toHaveValue('Renamed');
  });

  it('keeps the precondition-failed alert after the refetch brings the newer version', async () => {
    let version = 1;
    server.use(
      http.get('/api/v1/epics/:id', () => ok(epicWire(1, { name: 'Shared', version }))),
      http.get('/api/v1/tasks', () => ok({ items: [], nextCursor: null })),
      http.patch('/api/v1/epics/:id', () => {
        version = 5;
        return problem('precondition_failed');
      }),
    );
    await renderEpic();

    await userEvent.click(await screen.findByRole('radio', { name: 'Rose' }));
    const alert = await screen.findByRole('alert');
    await waitFor(() => expect(screen.getByRole('radio', { name: 'Rose' })).not.toBeChecked());
    expect(alert).toBeInTheDocument();
    expect(screen.getByRole('alert')).toBe(alert);
  });

  it('sends a draft with the version it was started from, so an outside edit refetched meanwhile surfaces as a conflict', async () => {
    const patches: unknown[] = [];
    let reads = 0;
    let version = 1;
    let description = '';
    server.use(
      http.get('/api/v1/epics/:id', () => {
        reads += 1;
        return ok(epicWire(1, { name: 'Shared', description, version }));
      }),
      http.get('/api/v1/tasks', () => ok({ items: [], nextCursor: null })),
      http.patch('/api/v1/epics/:id', async ({ request }) => {
        patches.push([request.headers.get('If-Match'), await request.json()]);
        return problem('precondition_failed');
      }),
    );
    const { queryClient } = await renderEpic();

    const field = await screen.findByLabelText('Description');
    await userEvent.type(field, 'Mine');
    version = 2;
    description = 'Theirs';
    await act(() => queryClient.invalidateQueries());
    await waitFor(() => expect(reads).toBe(2));
    expect(field).toHaveValue('Mine');
    fireEvent.blur(field);

    await waitFor(() => expect(patches).toEqual([['"1"', { description: 'Mine' }]]));
    expect(await screen.findByRole('alert')).toBeInTheDocument();
  });

  it('keeps an earlier save failure on screen when a queued save after it succeeds', async () => {
    const patches: unknown[] = [];
    let version = 1;
    let releaseDate: () => void = () => undefined;
    const dateHeld = new Promise<void>((resolve) => {
      releaseDate = resolve;
    });
    server.use(
      http.get('/api/v1/epics/:id', () => ok(epicWire(1, { name: 'Dated', startOn: '2026-12-10', version }))),
      http.get('/api/v1/tasks', () => ok({ items: [], nextCursor: null })),
      http.patch('/api/v1/epics/:id', async ({ request }) => {
        const body = await request.json();
        patches.push(body);
        if (patches.length === 1) {
          await dateHeld;
          return problem('validation');
        }
        version += 1;
        return ok({ epic: epicWire(1, { name: 'Renamed', startOn: '2026-12-10', version }), tasks: [] });
      }),
    );
    await renderEpic();

    const target = await screen.findByLabelText('Target');
    fireEvent.change(target, { target: { value: '2026-12-01' } });
    fireEvent.blur(target);
    const nameInput = screen.getByLabelText('Epic name');
    await userEvent.clear(nameInput);
    await userEvent.type(nameInput, 'Renamed{Enter}');
    releaseDate();

    await waitFor(() => expect(patches).toEqual([{ targetOn: '2026-12-01' }, { name: 'Renamed' }]));
    await waitFor(() => expect(version).toBe(2));
    await waitFor(() => expect(screen.getByLabelText('Target')).toHaveValue(''));
    expect(screen.getByRole('alert')).toHaveTextContent('That request was invalid');
    await userEvent.click(within(screen.getByRole('alert')).getByRole('button', { name: 'Dismiss' }));
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('sends a rename started from a still-pending value with the version that value was based on, not the refetched one', async () => {
    const patches: unknown[] = [];
    let version = 1;
    let name = 'Alpha';
    let releaseFirst: () => void = () => undefined;
    const firstHeld = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });
    server.use(
      http.get('/api/v1/epics/:id', () => ok(epicWire(1, { name, version }))),
      http.get('/api/v1/tasks', () => ok({ items: [], nextCursor: null })),
      http.patch('/api/v1/epics/:id', async ({ request }) => {
        const body = await request.json();
        const ifMatch = request.headers.get('If-Match');
        patches.push([ifMatch, body]);
        if (patches.length === 1) await firstHeld;
        if (ifMatch !== `"${version}"`) return problem('precondition_failed');
        if (typeof body === 'object' && body !== null && 'name' in body && typeof body.name === 'string') name = body.name;
        version += 1;
        return ok({ epic: epicWire(1, { name, version }), tasks: [] });
      }),
    );
    const { queryClient } = await renderEpic();

    const nameInput = await screen.findByLabelText('Epic name');
    await userEvent.clear(nameInput);
    await userEvent.type(nameInput, 'Bravo{Enter}');
    await waitFor(() => expect(patches).toHaveLength(1));
    name = 'Charlie';
    version = 2;
    await act(() => queryClient.invalidateQueries({ queryKey: actions.epic('E-1').queryKey }));
    expect(nameInput).toHaveValue('Bravo');
    await userEvent.type(nameInput, ' two{Enter}');
    releaseFirst();

    await waitFor(() => expect(patches).toEqual([['"1"', { name: 'Bravo' }], ['"1"', { name: 'Bravo two' }]]));
    await waitFor(() => expect(screen.getByLabelText('Epic name')).toHaveValue('Charlie'));
    expect(name).toBe('Charlie');
    expect(screen.getByRole('alert')).toBeInTheDocument();
  });

  it('keeps showing a saved write and its version when the refetch after it fails', async () => {
    const patches: unknown[] = [];
    let reads = 0;
    server.use(
      http.get('/api/v1/epics/:id', () => {
        reads += 1;
        return reads === 1 ? ok(epicWire(1, { name: 'Old', version: 1 })) : problem('conflict');
      }),
      http.get('/api/v1/tasks', () => ok({ items: [], nextCursor: null })),
      http.patch('/api/v1/epics/:id', async ({ request }) => {
        const body = await request.json();
        patches.push([request.headers.get('If-Match'), body]);
        const color = typeof body === 'object' && body !== null && 'color' in body && typeof body.color === 'string' ? body.color : 'violet';
        return ok({ epic: epicWire(1, { name: 'New', color, version: patches.length + 1 }), tasks: [] });
      }),
    );
    const { queryClient } = await renderEpic();

    const nameInput = await screen.findByLabelText('Epic name');
    await userEvent.clear(nameInput);
    await userEvent.type(nameInput, 'New{Enter}');
    await waitFor(() => expect(reads).toBeGreaterThan(1));
    await waitFor(() => expect(queryClient.getQueryCache().findAll({ queryKey: actions.epic('E-1').queryKey })[0]?.state.status).toBe('error'));
    expect(screen.getByLabelText('Epic name')).toHaveValue('New');

    await userEvent.click(screen.getByRole('radio', { name: 'Rose' }));
    await waitFor(() => expect(patches).toEqual([['"1"', { name: 'New' }], ['"2"', { color: 'rose' }]]));
    await waitFor(() => expect(screen.getByRole('radio', { name: 'Rose' })).toBeChecked());
  });

  it('keeps a draft started on an optimistic value on that value\'s version after the failed write clears it (#24)', async () => {
    const patches: unknown[] = [];
    let version = 1;
    let name = 'Alpha';
    let releaseFirst: () => void = () => undefined;
    const firstHeld = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });
    server.use(
      http.get('/api/v1/epics/:id', () => ok(epicWire(1, { name, version }))),
      http.get('/api/v1/tasks', () => ok({ items: [], nextCursor: null })),
      http.patch('/api/v1/epics/:id', async ({ request }) => {
        patches.push([request.headers.get('If-Match'), await request.json()]);
        if (patches.length === 1) await firstHeld;
        return problem('precondition_failed');
      }),
    );
    const { queryClient } = await renderEpic();

    const nameInput = await screen.findByLabelText('Epic name');
    await userEvent.clear(nameInput);
    await userEvent.type(nameInput, 'Bravo{Enter}');
    await waitFor(() => expect(patches).toHaveLength(1));
    name = 'Charlie';
    version = 2;
    await act(() => queryClient.invalidateQueries({ queryKey: actions.epic('E-1').queryKey }));
    expect(nameInput).toHaveValue('Bravo');
    await userEvent.type(nameInput, ' two');
    releaseFirst();
    await waitFor(() => expect(queryClient.getQueryData(actions.epic('E-1').queryKey)).toMatchObject({ name: 'Charlie' }));
    expect(nameInput).toHaveValue('Bravo two');
    await userEvent.type(nameInput, '{Enter}');

    await waitFor(() => expect(patches).toEqual([['"1"', { name: 'Bravo' }], ['"1"', { name: 'Bravo two' }]]));
    await waitFor(() => expect(screen.getByLabelText('Epic name')).toHaveValue('Charlie'));
    expect(screen.getByRole('alert')).toBeInTheDocument();
  });

  it('writes a confirmed rename into the epic detail cache, and never over a newer version read meanwhile (#24)', async () => {
    let reads = 0;
    let readVersion = 1;
    let releasePatch: () => void = () => undefined;
    const patchHeld = new Promise<void>((resolve) => {
      releasePatch = resolve;
    });
    server.use(
      http.get('/api/v1/epics/:id', () => {
        reads += 1;
        return reads <= 2 ? ok(epicWire(1, { name: readVersion === 1 ? 'Old' : 'Outside', version: readVersion })) : problem('conflict');
      }),
      http.get('/api/v1/tasks', () => ok({ items: [], nextCursor: null })),
      http.patch('/api/v1/epics/:id', async () => {
        await patchHeld;
        return ok({ epic: epicWire(1, { name: 'New', version: 2 }), tasks: [] });
      }),
    );
    const { queryClient } = await renderEpic();
    const cached = () => queryClient.getQueryData(actions.epic('E-1').queryKey);

    const nameInput = await screen.findByLabelText('Epic name');
    await userEvent.clear(nameInput);
    await userEvent.type(nameInput, 'New{Enter}');
    readVersion = 3;
    await act(() => queryClient.invalidateQueries({ queryKey: actions.epic('E-1').queryKey }));
    expect(cached()).toMatchObject({ name: 'Outside', version: 3 });
    releasePatch();
    await waitFor(() => expect(reads).toBeGreaterThan(2));
    expect(cached()).toMatchObject({ name: 'Outside', version: 3 });
  });

  it('keeps the confirmed rename in the epic detail cache when the refetch after it fails (#24)', async () => {
    let reads = 0;
    server.use(
      http.get('/api/v1/epics/:id', () => {
        reads += 1;
        return reads === 1 ? ok(epicWire(1, { name: 'Old', version: 1 })) : problem('conflict');
      }),
      http.get('/api/v1/tasks', () => ok({ items: [], nextCursor: null })),
      http.patch('/api/v1/epics/:id', () => ok({ epic: epicWire(1, { name: 'New', version: 2 }), tasks: [] })),
    );
    const { queryClient } = await renderEpic();

    const nameInput = await screen.findByLabelText('Epic name');
    await userEvent.clear(nameInput);
    await userEvent.type(nameInput, 'New{Enter}');
    await waitFor(() => expect(reads).toBeGreaterThan(1));
    expect(queryClient.getQueryData(actions.epic('E-1').queryKey)).toMatchObject({ name: 'New', version: 2 });
    expect(screen.getByLabelText('Epic name')).toHaveValue('New');
  });

  it('keeps a field failure on screen when an unrelated save is queued after the failure arrived', async () => {
    const patches: unknown[] = [];
    let version = 1;
    let releaseDate: () => void = () => undefined;
    const dateHeld = new Promise<void>((resolve) => {
      releaseDate = resolve;
    });
    server.use(
      http.get('/api/v1/epics/:id', () => ok(epicWire(1, { name: version === 1 ? 'Dated' : 'Renamed', version }))),
      http.get('/api/v1/tasks', () => ok({ items: [], nextCursor: null })),
      http.patch('/api/v1/epics/:id', async ({ request }) => {
        const body = await request.json();
        patches.push(body);
        if (patches.length === 1) {
          await dateHeld;
          return problem('validation');
        }
        version += 1;
        return ok({ epic: epicWire(1, { name: 'Renamed', version }), tasks: [] });
      }),
    );
    await renderEpic();

    const target = await screen.findByLabelText('Target');
    fireEvent.change(target, { target: { value: '2026-12-01' } });
    fireEvent.blur(target);
    const nameInput = screen.getByLabelText('Epic name');
    await userEvent.clear(nameInput);
    await userEvent.type(nameInput, 'Renamed');
    releaseDate();
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('That request was invalid');
    await userEvent.type(nameInput, '{Enter}');

    await waitFor(() => expect(version).toBe(2));
    await waitFor(() => expect(screen.getByLabelText('Epic name')).toHaveValue('Renamed'));
    expect(screen.getByRole('alert')).toBe(alert);
    expect(screen.getByLabelText('Target')).toHaveValue('');
  });

  it('clears a field failure once that field is saved again successfully', async () => {
    let version = 1;
    let rejected = false;
    server.use(
      http.get('/api/v1/epics/:id', () => ok(epicWire(1, { name: 'Dated', version }))),
      http.get('/api/v1/tasks', () => ok({ items: [], nextCursor: null })),
      http.patch('/api/v1/epics/:id', () => {
        if (!rejected) {
          rejected = true;
          return problem('validation');
        }
        version += 1;
        return ok({ epic: epicWire(1, { name: 'Dated', targetOn: '2026-12-20', version }), tasks: [] });
      }),
    );
    await renderEpic();

    const target = await screen.findByLabelText('Target');
    fireEvent.change(target, { target: { value: '2026-12-01' } });
    fireEvent.blur(target);
    expect(await screen.findByRole('alert')).toBeInTheDocument();
    fireEvent.change(target, { target: { value: '2026-12-20' } });
    fireEvent.blur(target);

    await waitFor(() => expect(version).toBe(2));
    await waitFor(() => expect(screen.queryByRole('alert')).not.toBeInTheDocument());
  });

  it('keeps the editor and its draft when a background refetch of the epic fails', async () => {
    let failing = false;
    server.use(
      http.get('/api/v1/epics/:id', () => (failing ? problem('conflict') : ok(epicWire(1, { name: 'Steady' })))),
      http.get('/api/v1/tasks', () => ok({ items: [], nextCursor: null })),
    );
    const { queryClient } = await renderEpic();

    const field = await screen.findByLabelText('Description');
    await userEvent.type(field, 'Half typed');
    failing = true;
    await act(() => queryClient.invalidateQueries());

    await waitFor(() => expect(queryClient.getQueryCache().findAll({ predicate: (query) => query.state.status === 'error' })).not.toHaveLength(0));
    expect(screen.getByLabelText('Description')).toHaveValue('Half typed');
    expect(screen.getByLabelText('Epic name')).toHaveValue('Steady');
  });

  it('offers no add-task form until the projects are known, and shows why when they cannot load', async () => {
    let fail = false;
    server.use(
      http.get('/api/v1/epics/:id', () => ok(epicWire(1, { name: 'Launch', state: 'active' }))),
      http.get('/api/v1/tasks', () => ok({ items: [], nextCursor: null })),
      http.get('/api/v1/projects', async () => {
        if (fail) return problem('conflict');
        await delay('infinite');
        return ok({ items: [project], nextCursor: null });
      }),
    );
    const { queryClient } = await renderEpic();

    expect(await screen.findByText('Loading projects…')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Add task to this epic' })).not.toBeInTheDocument();
    fail = true;
    await act(() => queryClient.resetQueries({ queryKey: actions.projects.queryKey }));
    expect(await screen.findByRole('alert')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Add task to this epic' })).not.toBeInTheDocument();
  });

  it('saves a typed date once on blur, not on every keystroke', async () => {
    const patches: unknown[] = [];
    server.use(
      http.get('/api/v1/epics/:id', () => ok(epicWire(1, { name: 'Dated', version: patches.length + 1, ...(patches.length > 0 ? { targetOn: '2026-12-12' } : {}) }))),
      http.get('/api/v1/tasks', () => ok({ items: [], nextCursor: null })),
      http.patch('/api/v1/epics/:id', async ({ request }) => {
        patches.push([request.headers.get('If-Match'), await request.json()]);
        return ok({ epic: epicWire(1, { name: 'Dated', version: patches.length + 1, targetOn: '2026-12-12' }), tasks: [] });
      }),
    );
    await renderEpic();

    const target = await screen.findByLabelText('Target');
    for (const value of ['0002-12-12', '0020-12-12', '0202-12-12', '2026-12-12']) fireEvent.change(target, { target: { value } });
    expect(patches).toEqual([]);
    fireEvent.blur(target);
    await waitFor(() => expect(patches).toEqual([['"1"', { targetOn: '2026-12-12' }]]));
    expect(target).toHaveValue('2026-12-12');

    fireEvent.change(target, { target: { value: '0002-01-01' } });
    fireEvent.blur(target);
    expect(target).toHaveValue('2026-12-12');
    expect(patches).toHaveLength(1);
  });

  it('offers the quick add for the epic, starting on the most common linked project', async () => {
    const other = projectListItemToWire({
      id: '9a8b7c6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d', tenantId: 't-acme', parentId: null, key: 'OPS', name: 'Operations', description: '', color: 'green', icon: null,
      sensitivity: 'normal', estimateScheme: 'count', isInbox: false, archivedAt: null, deletedAt: null,
      createdAt: '2026-11-01T00:00:00.000Z', updatedAt: '2026-11-01T00:00:00.000Z', version: 1,
    });
    server.use(
      http.get('/api/v1/epics/:id', () => ok(epicWire(1, { name: 'Launch', state: 'active' }))),
      http.get('/api/v1/tasks', () => ok({ items: [linked(1, { title: 'Pricing page' })], nextCursor: null })),
      http.get('/api/v1/projects', () => ok({ items: [other, project], nextCursor: null })),
    );
    await renderEpic();

    const add = await screen.findByRole('button', { name: 'Add task to this epic' });
    expect(add).toHaveAttribute('data-epic', epicWire(1).id);
    await waitFor(() => expect(add).toHaveAttribute('data-project', project.id));
  });

  it('refreshes the project open-task counts after completing a linked task', async () => {
    let projectReads = 0;
    server.use(
      http.get('/api/v1/epics/:id', () => ok(epicWire(1, { name: 'Launch', state: 'active' }))),
      http.get('/api/v1/tasks', () => ok({ items: [linked(1, { title: 'Pricing page' })], nextCursor: null })),
      http.get('/api/v1/projects', () => {
        projectReads += 1;
        return ok({ items: [project], nextCursor: null });
      }),
      http.post('/api/v1/tasks/:id/complete', () => ok({ task: linked(1, { title: 'Pricing page', statusCategory: 'completed' }) })),
    );
    await renderEpic();

    await userEvent.click(await screen.findByRole('checkbox', { name: 'Complete Pricing page' }));
    await waitFor(() => expect(projectReads).toBe(2));
  });

  it('tells a missing epic apart from other read errors', async () => {
    server.use(http.get('/api/v1/epics/:id', () => problem('not_found')));
    await renderEpic('E-9');
    expect(await screen.findByText('This epic does not exist or was deleted.')).toBeInTheDocument();
  });
});
