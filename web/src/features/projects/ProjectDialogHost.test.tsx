import { projectListItemToWire, projectToWire, toProblem } from '@taskoid/contract';
import type { Project } from '@taskoid/domain';
import { createMemoryHistory, createRootRoute, createRoute, createRouter, Outlet, RouterProvider } from '@tanstack/react-router';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { describe, expect, it } from 'vitest';

import { useProjectDialog } from '../../components/ui/project-dialog-context.js';
import { renderWithProviders } from '../../test/render.js';
import { server } from '../../test/server.js';
import { ProjectDialogHost } from './ProjectDialogHost.js';

const UUID = {
  inbox: '0b6f2c1e-0000-4000-8000-000000000001',
  life: '0b6f2c1e-0000-4000-8000-000000000002',
  home: '0b6f2c1e-0000-4000-8000-000000000003',
  work: '0b6f2c1e-0000-4000-8000-000000000004',
  created: '0b6f2c1e-0000-4000-8000-000000000005',
} as const;

const record = (id: string, key: string, name: string, parentId: string | null = null, isInbox = false): Project => ({
  id, tenantId: 't-acme', parentId, key, name, description: '', color: 'gray', icon: null, sensitivity: 'normal', estimateScheme: 'count',
  isInbox, archivedAt: null, deletedAt: null, createdAt: '2026-12-01T00:00:00.000Z', updatedAt: '2026-12-01T00:00:00.000Z', version: 1,
});

const workRecord = record(UUID.work, 'WORK', 'Work');
const wire = [
  record(UUID.inbox, 'INB', 'Inbox', null, true),
  record(UUID.life, 'LIFE', 'Life'),
  record(UUID.home, 'HOME', 'Home', UUID.life),
  workRecord,
].map((project) => projectListItemToWire(project));
const idOf = (id: string) => projectToWire(record(id, 'XX', 'x')).id;
const inbox = idOf(UUID.inbox);
const life = idOf(UUID.life);
const home = idOf(UUID.home);
const work = idOf(UUID.work);

const ok = (data: unknown) => HttpResponse.json({ ok: true, data });

interface Calls { readonly method: string; readonly path: string; readonly body: unknown }

const serve = () => {
  const calls: Calls[] = [];
  const remember = async (request: Request) => {
    const text = await request.text();
    calls.push({ method: request.method, path: new URL(request.url).pathname, body: text === '' ? null : JSON.parse(text) });
  };
  server.use(
    http.get('*/api/v1/projects', () => ok({ items: wire, nextCursor: null })),
    http.post('*/api/v1/projects', async ({ request }) => {
      await remember(request);
      return ok(projectToWire(record(UUID.created, 'KV', 'Kamper Van', UUID.life)));
    }),
    http.patch('*/api/v1/projects/:id', async ({ request }) => {
      await remember(request);
      return ok(projectToWire(workRecord));
    }),
    http.post('*/api/v1/projects/:id/:action', async ({ request }) => {
      await remember(request);
      return ok(projectToWire(workRecord));
    }),
    http.delete('*/api/v1/projects/:id', async ({ request }) => {
      await remember(request);
      return ok(projectToWire(workRecord));
    }),
  );
  return calls;
};

const Triggers = () => {
  const dialog = useProjectDialog();
  if (dialog === null) return null;
  return (
    <>
      <button type="button" onClick={() => dialog.create()}>open create</button>
      <button type="button" onClick={() => dialog.create(life)}>open subproject</button>
      {[inbox, life, home, work].map((id) => (
        <button key={id} type="button" onClick={() => dialog.edit(id)}>{`open edit ${id}`}</button>
      ))}
      <output data-testid="capabilities">{JSON.stringify([inbox, home, work].map((id) => dialog.capabilities(id)))}</output>
    </>
  );
};

const renderHost = async (initial = '/app/tasks') => {
  const rootRoute = createRootRoute({ component: () => <ProjectDialogHost><Triggers /><Outlet /></ProjectDialogHost> });
  const tasksRoute = createRoute({ getParentRoute: () => rootRoute, path: '/app/tasks', component: () => null });
  const router = createRouter({ routeTree: rootRoute.addChildren([tasksRoute]), history: createMemoryHistory({ initialEntries: [initial] }) });
  await router.load();
  const { queryClient } = renderWithProviders(<RouterProvider router={router} />);
  return { router, queryClient };
};

const problem = (code: 'conflict' | 'precondition_failed', message: string, details?: unknown) => HttpResponse.json(
  toProblem({ code, message, ...(details === undefined ? {} : { details }) }, { instance: '/api/v1/projects', requestId: 'test-request' }),
  { status: code === 'conflict' ? 409 : 412, headers: { 'content-type': 'application/problem+json' } },
);

const listed = (projects: readonly Project[]) => http.get('*/api/v1/projects', () => ok({ items: projects.map((project) => projectListItemToWire(project)), nextCursor: null }));

const optionNames = async (dialog: HTMLElement) => {
  await userEvent.click(within(dialog).getByRole('combobox', { name: 'Parent project' }));
  const names = screen.getAllByRole('option').map((option) => option.textContent);
  await userEvent.keyboard('{Escape}');
  return names;
};

describe('ProjectDialogHost', () => {
  it('creates a subproject with a suggested key and opens its task list', async () => {
    const calls = serve();
    const { router } = await renderHost();
    await userEvent.click(await screen.findByRole('button', { name: 'open create' }));
    const dialog = await screen.findByRole('dialog', { name: 'New project' });

    expect(await optionNames(dialog)).toEqual(['None (top-level)', 'Life', 'Home', 'Work']);
    await userEvent.type(within(dialog).getByRole('textbox', { name: 'Name' }), 'Kamper Van');
    expect(within(dialog).getByRole('textbox', { name: 'Key' })).toHaveValue('KV');
    await userEvent.click(within(dialog).getByRole('combobox', { name: 'Parent project' }));
    await userEvent.click(screen.getByRole('option', { name: 'Life' }));
    await userEvent.click(within(dialog).getByRole('radio', { name: 'Green' }));
    await userEvent.click(within(dialog).getByRole('button', { name: 'Create project' }));

    await waitFor(() => expect(router.state.location.search).toEqual({ project: idOf(UUID.created) }));
    expect(calls).toEqual([{ method: 'POST', path: '/api/v1/projects', body: { name: 'Kamper Van', key: 'KV', color: 'green', parentId: life } }]);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('keeps a key the user typed and pre-fills the parent of a subproject', async () => {
    serve();
    await renderHost();
    await userEvent.click(await screen.findByRole('button', { name: 'open subproject' }));
    const dialog = await screen.findByRole('dialog', { name: 'New project' });
    expect(within(dialog).getByRole('combobox', { name: 'Parent project' })).toHaveTextContent('Life');
    await userEvent.type(within(dialog).getByRole('textbox', { name: 'Key' }), 'gar-ąż');
    await userEvent.type(within(dialog).getByRole('textbox', { name: 'Name' }), 'Garage');
    expect(within(dialog).getByRole('textbox', { name: 'Key' })).toHaveValue('GARAZ');
  });

  it('saves only the changed fields and offers only legal parents', async () => {
    const calls = serve();
    await renderHost();
    await userEvent.click(await screen.findByRole('button', { name: `open edit ${life}` }));
    const dialog = await screen.findByRole('dialog', { name: 'Edit project' });

    expect(await optionNames(dialog)).toEqual(['None (top-level)', 'Work']);
    const name = within(dialog).getByRole('textbox', { name: 'Name' });
    await userEvent.clear(name);
    await userEvent.type(name, 'Life 2027');
    expect(within(dialog).getByRole('textbox', { name: 'Key' })).toHaveValue('LIFE');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save' }));

    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(calls).toEqual([{ method: 'PATCH', path: `/api/v1/projects/${life}`, body: { name: 'Life 2027' } }]);
  });

  it('never offers archive, trash or a parent for the Inbox', async () => {
    serve();
    await renderHost();
    await waitFor(() => expect(JSON.parse(screen.getByTestId('capabilities').textContent ?? '')).toEqual([
      { canEdit: false, canAddSubproject: false },
      { canEdit: true, canAddSubproject: true },
      { canEdit: true, canAddSubproject: true },
    ]));
    await userEvent.click(await screen.findByRole('button', { name: `open edit ${inbox}` }));
    const dialog = await screen.findByRole('dialog', { name: 'Edit project' });
    expect(within(dialog).queryByRole('button', { name: 'Move to trash' })).not.toBeInTheDocument();
    expect(within(dialog).queryByRole('button', { name: 'Archive' })).not.toBeInTheDocument();
    expect(await optionNames(dialog)).toEqual(['None (top-level)']);
  });

  it('archives with an undo that restores the project', async () => {
    const calls = serve();
    await renderHost();
    await userEvent.click(await screen.findByRole('button', { name: `open edit ${work}` }));
    const dialog = await screen.findByRole('dialog', { name: 'Edit project' });
    await userEvent.click(within(dialog).getByRole('button', { name: 'Archive' }));

    const status = await screen.findByText('Archived “Work”');
    await userEvent.click(within(status.closest('.MuiSnackbar-root') ?? document.body).getByRole('button', { name: 'Undo' }));
    await waitFor(() => expect(screen.queryByText('Archived “Work”')).not.toBeInTheDocument());
    expect(calls.map(({ method, path }) => `${method} ${path}`)).toEqual([
      `POST /api/v1/projects/${work}/archive`,
      `POST /api/v1/projects/${work}/unarchive`,
    ]);
  });

  it('moves the open project to the trash only after an inline confirmation', async () => {
    const calls = serve();
    const { router } = await renderHost(`/app/tasks?project=${work}`);
    await userEvent.click(await screen.findByRole('button', { name: `open edit ${work}` }));
    const dialog = await screen.findByRole('dialog', { name: 'Edit project' });
    await userEvent.click(within(dialog).getByRole('button', { name: 'Move to trash' }));
    expect(within(dialog).getByText('Move this project to the trash? Its tasks are not deleted.')).toBeInTheDocument();
    expect(calls).toEqual([]);
    await userEvent.click(within(dialog).getByRole('button', { name: 'Move to trash' }));

    await waitFor(() => expect(router.state.location.search).toEqual({}));
    expect(calls.map(({ method, path }) => `${method} ${path}`)).toEqual([`DELETE /api/v1/projects/${work}`]);
  });

  it('shows a taken key as an alert and keeps the dialog open', async () => {
    serve();
    server.use(http.patch('*/api/v1/projects/:id', () => problem('conflict', 'Project key already exists')));
    await renderHost();
    await userEvent.click(await screen.findByRole('button', { name: `open edit ${home}` }));
    const dialog = await screen.findByRole('dialog', { name: 'Edit project' });
    const key = within(dialog).getByRole('textbox', { name: 'Key' });
    await userEvent.clear(key);
    await userEvent.type(key, 'WORK');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('Another project already uses this key');
  });

  it('shows a delete conflict as the generic conflict, not as a taken key', async () => {
    serve();
    server.use(http.delete('*/api/v1/projects/:id', () => problem('conflict', 'Project has subprojects')));
    await renderHost();
    await userEvent.click(await screen.findByRole('button', { name: `open edit ${life}` }));
    const dialog = await screen.findByRole('dialog', { name: 'Edit project' });
    await userEvent.click(within(dialog).getByRole('button', { name: 'Move to trash' }));
    await userEvent.click(within(dialog).getByRole('button', { name: 'Move to trash' }));
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('A conflicting change happened');
  });

  it('archiving the open project leaves its task list and keeps the undo', async () => {
    const calls = serve();
    const { router } = await renderHost(`/app/tasks?project=${work}`);
    await userEvent.click(await screen.findByRole('button', { name: `open edit ${work}` }));
    const dialog = await screen.findByRole('dialog', { name: 'Edit project' });
    await userEvent.click(within(dialog).getByRole('button', { name: 'Archive' }));

    await waitFor(() => expect(router.state.location.search).toEqual({}));
    const status = await screen.findByText('Archived “Work”');
    await userEvent.click(within(status.closest('.MuiSnackbar-root') ?? document.body).getByRole('button', { name: 'Undo' }));
    await waitFor(() => expect(screen.queryByText('Archived “Work”')).not.toBeInTheDocument());
    expect(calls.map(({ method, path }) => `${method} ${path}`)).toEqual([
      `POST /api/v1/projects/${work}/archive`,
      `POST /api/v1/projects/${work}/unarchive`,
    ]);
  });

  it('sends If-Match from the opened version and keeps the draft through a background update', async () => {
    serve();
    const sent: { ifMatch: string | null; body: unknown }[] = [];
    server.use(http.patch('*/api/v1/projects/:id', async ({ request }) => {
      sent.push({ ifMatch: request.headers.get('If-Match'), body: await request.json() });
      return ok(projectToWire(workRecord));
    }));
    const { queryClient } = await renderHost();
    await userEvent.click(await screen.findByRole('button', { name: `open edit ${work}` }));
    const dialog = await screen.findByRole('dialog', { name: 'Edit project' });
    await userEvent.click(within(dialog).getByRole('radio', { name: 'Green' }));

    server.use(listed([{ ...workRecord, name: 'Work renamed elsewhere', color: 'red', version: 2 }]));
    await queryClient.refetchQueries({ queryKey: ['projects'] });
    expect(within(dialog).getByRole('textbox', { name: 'Name' })).toHaveValue('Work');
    expect(within(dialog).getByRole('radio', { name: 'Green' })).toBeChecked();

    server.use(http.get('*/api/v1/projects', () => problem('conflict', 'Unavailable')));
    await queryClient.refetchQueries({ queryKey: ['projects'] });
    expect(within(dialog).getByRole('textbox', { name: 'Name' })).toHaveValue('Work');

    await userEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(sent).toEqual([{ ifMatch: '"1"', body: { color: 'green' } }]);
  });

  it('keeps the draft on a stale version and retries on top of the current one', async () => {
    serve();
    const sent: (string | null)[] = [];
    server.use(http.patch('*/api/v1/projects/:id', ({ request }) => {
      sent.push(request.headers.get('If-Match'));
      return sent.length === 1
        ? problem('precondition_failed', 'Resource version has changed', { current: projectToWire({ ...workRecord, version: 3 }) })
        : ok(projectToWire(workRecord));
    }));
    await renderHost();
    await userEvent.click(await screen.findByRole('button', { name: `open edit ${work}` }));
    const dialog = await screen.findByRole('dialog', { name: 'Edit project' });
    const name = within(dialog).getByRole('textbox', { name: 'Name' });
    await userEvent.clear(name);
    await userEvent.type(name, 'Work 2027');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save' }));

    expect(await within(dialog).findByRole('alert')).toHaveTextContent('This project was changed elsewhere');
    expect(name).toHaveValue('Work 2027');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(sent).toEqual(['"1"', '"3"']);
  });

  it('never lets a late save close a dialog opened after it', async () => {
    serve();
    let release = () => {};
    server.use(http.patch('*/api/v1/projects/:id', async () => {
      await new Promise<void>((resolve) => { release = resolve; });
      return ok(projectToWire(workRecord));
    }));
    const { queryClient } = await renderHost();
    await userEvent.click(await screen.findByRole('button', { name: `open edit ${life}` }));
    const first = await screen.findByRole('dialog', { name: 'Edit project' });
    await userEvent.click(within(first).getByRole('radio', { name: 'Green' }));
    await userEvent.click(within(first).getByRole('button', { name: 'Save' }));
    await userEvent.click(within(first).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());

    await userEvent.click(screen.getByRole('button', { name: `open edit ${work}` }));
    const second = await screen.findByRole('dialog', { name: 'Edit project' });
    release();
    await waitFor(() => expect(queryClient.isMutating()).toBe(0));
    expect(second).toBeInTheDocument();
    expect(within(second).getByRole('textbox', { name: 'Name' })).toHaveValue('Work');
  });
});
