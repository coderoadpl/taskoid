import { labelToWire, projectListItemToWire, statusToWire, taskToWire, toProblem } from '@taskoid/contract';
import { availableShortcuts, defaultStatuses, encodePublicId, projectSchema, SHORTCUTS } from '@taskoid/domain';
import { taskFixture } from '@taskoid/domain/task-fixture.js';
import { createMemoryHistory, createRootRoute, createRoute, createRouter, Outlet, RouterProvider } from '@tanstack/react-router';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { describe, expect, it, vi } from 'vitest';

import { useMemo, useState, type ReactNode } from 'react';

import { actions } from '../../api.js';
import { useShortcutRow, useTaskListRows } from '../../components/ui/shortcut-context.js';
import { TaskInspectorContext } from '../../components/ui/task-inspector-context.js';
import { LocaleProvider } from '../../i18n/locale.js';
import { translator, type Locale } from '../../lib/copy.js';
import { renderWithProviders } from '../../test/render.js';
import { server } from '../../test/server.js';
import { ShortcutActions } from './ShortcutActions.js';
import { ShortcutLayer } from './ShortcutLayer.js';

const PROJECT = '018f1234-5678-7000-8000-000000000003';
const OTHER_PROJECT = '018f1234-5678-7000-8000-000000000303';
const STATUSES = [
  ...defaultStatuses(PROJECT, 't1', '2026-11-29T00:00:00.000Z', (() => {
    let next = 0;
    return () => `018f1234-5678-7000-8000-0000000009${String(++next).padStart(2, '0')}`;
  })()),
  ...defaultStatuses(OTHER_PROJECT, 't1', '2026-11-29T00:00:00.000Z', (() => {
    let next = 0;
    return () => `018f1234-5678-7000-8000-0000000008${String(++next).padStart(2, '0')}`;
  })()).map((status) => (status.name === 'In progress' ? { ...status, name: 'Doing' } : status)),
];
const statusIn = (projectId: string, category: string) => {
  const found = STATUSES.find((status) => status.projectId === projectId && status.category === category);
  if (found === undefined) throw new Error(category);
  return found;
};
const STARTED = statusIn(PROJECT, 'started');

const task = (number: number, projectId = PROJECT) => {
  const status = number === 1 ? STARTED : statusIn(projectId, 'unstarted');
  return {
    ...taskToWire(taskFixture({ id: `018f1234-5678-7000-8000-0000000002${String(number).padStart(2, '0')}`, ref: `INB-${number}`, title: `Task ${number}`, projectId, statusId: status.id, statusCategory: status.category })),
    openBlockerCount: 0,
    openBlockerRef: null,
  };
};
const TASKS = [task(1), task(2)];

const project = (id: string, key: string, name: string, isInbox = false) => projectListItemToWire({ ...projectSchema.parse({
  tenantId: 't1', id, parentId: null, key, name, color: 'gray', description: '', icon: null, sensitivity: 'normal', estimateScheme: 'count', isInbox, version: 1,
  archivedAt: null, deletedAt: null, createdAt: '2026-11-24T00:00:00.000Z', updatedAt: '2026-11-24T00:00:00.000Z',
}), openTaskCount: 0 });
const PROJECTS = [project(PROJECT, 'INB', 'Inbox', true), project(OTHER_PROJECT, 'OTH', 'Other')];

const auditEventId = (index: number) => `aud_01kc000000e00800000000${String(index).padStart(4, '0')}`;
const CHANGES = new Set(['PATCH', 'DELETE', 'complete', 'reopen']);

interface Call { readonly method: string; readonly path: string; readonly body: unknown; readonly ifMatch: string | null }

const problem = (code: 'precondition_failed' | 'not_found' | 'conflict', status: number) =>
  HttpResponse.json(toProblem({ code, message: code }, { instance: '/api/test', requestId: 'test-request' }), { status, headers: { 'content-type': 'application/problem+json' } });

const serve = (refuse: (call: Call) => Response | undefined = () => undefined, tasks: readonly Wire[] = TASKS) => {
  const calls: Call[] = [];
  const answer = async (request: Request, params: Record<string, unknown>) => {
    const text = await request.text();
    const call = { method: request.method, path: new URL(request.url).pathname, body: text === '' ? null : JSON.parse(text), ifMatch: request.headers.get('if-match') };
    calls.push(call);
    const refused = refuse(call);
    if (refused !== undefined) return refused;
    if (call.path.endsWith('/revert')) return HttpResponse.json({ ok: true, data: { revertedEventId: params['id'], entityType: 'task', entity: tasks[0] } });
    const found = tasks.find((candidate) => candidate.id === params['id']) ?? tasks[0];
    const changed = CHANGES.has(call.method) || CHANGES.has(call.path.split('/').at(-1) ?? '');
    return HttpResponse.json({ ok: true, data: { task: { ...found, version: Number(call.ifMatch?.replaceAll('"', '') ?? '0') + 1 }, ...(changed ? { auditEventId: auditEventId(calls.length) } : {}) } });
  };
  server.use(
    http.get('*/api/v1/statuses', ({ request }) => {
      const projectId = new URL(request.url).searchParams.get('projectId');
      return HttpResponse.json({ ok: true, data: { items: STATUSES.map(statusToWire).filter((status) => status.projectId === projectId), nextCursor: null } });
    }),
    http.get('*/api/v1/tasks/:id', ({ params }) => {
      const found = tasks.find((candidate) => candidate.ref === params['id'] || candidate.id === params['id']);
      return HttpResponse.json({ ok: true, data: { task: found, labels: [], relations: [] } });
    }),
    http.get('*/api/v1/tasks', () => HttpResponse.json({ ok: true, data: { items: tasks, nextCursor: null } })),
    http.post('*/api/v1/tasks/:id/complete', ({ request, params }) => answer(request, params)),
    http.post('*/api/v1/tasks/:id/reopen', ({ request, params }) => answer(request, params)),
    http.post('*/api/v1/tasks/:id/restore', ({ request, params }) => answer(request, params)),
    http.delete('*/api/v1/tasks/:id', ({ request, params }) => answer(request, params)),
    http.patch('*/api/v1/tasks/:id', ({ request, params }) => answer(request, params)),
    http.post('*/api/v1/audit/:id/revert', ({ request, params }) => answer(request, params)),
    http.get('*/api/v1/projects', () => HttpResponse.json({ ok: true, data: { items: PROJECTS, nextCursor: null } })),
    http.get('*/api/v1/audit', () => HttpResponse.json({ ok: true, data: { items: [], nextCursor: null } })),
    http.get('*/api/v1/me', () => HttpResponse.json({ ok: true, data: {
      user: { id: 'u1' }, email: 'me@taskoid.test', name: 'Me', emailVerified: true,
      actor: { id: 'act_01kc000000e008000000000001', kind: 'human', displayName: 'Mira Owner' },
      workspace: { id: 'wsp_01kc000000e008000000000001', name: 'Acme', slug: 'acme', timezone: 'UTC', weekStart: 1, locale: 'en' },
      inboxProjectId: 'prj_01kc000000e008000000000001', scopes: [],
    } })),
  );
  return calls;
};

const Row = ({ id, title }: { id: string; title: string }) => {
  const { cursor, marked } = useShortcutRow(id);
  return (
    <li data-shortcut-row={id} {...(cursor ? { 'data-cursor': '' } : {})} {...(marked ? { 'data-marked': '' } : {})}>
      <input type="checkbox" aria-label={`Complete ${title}`} />
      <button type="button" data-row-open="">{title}</button>
    </li>
  );
};

type Wire = ReturnType<typeof task>;

const Rows = ({ items }: { items: readonly Wire[] }) => {
  useTaskListRows('list', items.map((item) => ({ id: item.id, ref: item.ref })));
  return <ul>{items.map((item) => <Row key={item.id} id={item.id} title={item.title} />)}</ul>;
};

const Inspector = ({ children }: { children: ReactNode }) => {
  const [openRef, setOpenRef] = useState<string | null>(null);
  const value = useMemo(() => ({ openRef, open: (ref: string) => setOpenRef(ref), publishList: () => () => undefined }), [openRef]);
  return (
    <TaskInspectorContext value={value}>
      <button type="button" onClick={() => setOpenRef('INB-2')}>Step the inspector</button>
      <button type="button" onClick={() => setOpenRef(null)}>Close the inspector</button>
      {children}
    </TaskInspectorContext>
  );
};

const renderLayer = async (locale: Locale = 'en', items: readonly Wire[] = TASKS) => {
  const onSignOut = vi.fn();
  const App = () => (
    <LocaleProvider workspaceLocale={locale}>
      <ShortcutLayer>
        <Inspector>
          <ShortcutActions canSeeMembers onSignOut={onSignOut} />
          <main>
            <input aria-label="Notes" />
            <Rows items={items} />
          </main>
          <Outlet />
        </Inspector>
      </ShortcutLayer>
    </LocaleProvider>
  );
  const rootRoute = createRootRoute({ component: Outlet });
  const appRoute = createRoute({ getParentRoute: () => rootRoute, path: '/app', component: App });
  const pages = ['tasks', 'inbox', 'today', 'upcoming', 'epics', 'overview', 'portfolio', 'members', 'settings'].map((path) => createRoute({ getParentRoute: () => appRoute, path, component: () => null }));
  const router = createRouter({ routeTree: rootRoute.addChildren([appRoute.addChildren(pages)]), history: createMemoryHistory({ initialEntries: ['/app/tasks'] }) });
  await router.load();
  const { queryClient } = renderWithProviders(<RouterProvider router={router} />);
  await screen.findByRole('textbox', { name: 'Notes' });
  return { router, onSignOut, queryClient };
};

const reverts = (calls: readonly Call[]) => calls.filter((call) => call.path.endsWith('/revert')).map((call) => call.path.split('/').at(-2));

const row = (ref: string, items: readonly Wire[] = TASKS) => {
  const found = items.find((candidate) => candidate.ref === ref);
  const element = found === undefined ? null : document.querySelector<HTMLElement>(`[data-shortcut-row="${found.id}"]`);
  if (element === null) throw new Error(`row ${ref} missing`);
  return element;
};

describe('keyboard layer in the app', () => {
  it.each(['en', 'pl'] as const)('labels every available binding in %s', (locale) => {
    const t = translator(locale);
    for (const binding of availableShortcuts()) {
      expect(t(binding.labelKey).trim(), binding.id).not.toBe('');
      expect(t(binding.labelKey), binding.id).not.toBe(binding.labelKey);
    }
    expect(new Set(availableShortcuts().map((binding) => t(binding.labelKey))).size).toBe(availableShortcuts().length);
  });

  it.each([
    ['en', 'Keyboard shortcuts', 'Anywhere', 'Lists, board and task'],
    ['pl', 'Skróty klawiszowe', 'Wszędzie', 'Listy, tablica i zadanie'],
  ] as const)('opens the %s cheat sheet on ? with every available binding in two columns and gives focus back on Escape', async (locale, title, global, tasks) => {
    serve();
    await renderLayer(locale);
    const t = translator(locale);
    const invoker = screen.getByRole('button', { name: 'Task 1' });
    invoker.focus();

    await userEvent.keyboard('?');
    const sheet = await screen.findByRole('dialog', { name: title });
    expect(within(sheet).getByRole('heading', { name: global })).toBeInTheDocument();
    expect(within(sheet).getByRole('heading', { name: tasks })).toBeInTheDocument();
    for (const binding of SHORTCUTS) {
      const entry = sheet.querySelector(`[data-shortcut="${binding.id}"]`);
      if (!binding.available) {
        expect(entry, binding.id).toBeNull();
        continue;
      }
      expect(entry, binding.id).toHaveTextContent(t(binding.labelKey));
      expect(entry?.querySelectorAll('kbd').length, binding.id).toBeGreaterThan(0);
    }

    await userEvent.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    await waitFor(() => expect(invoker).toHaveFocus());
  });

  it('opens the palette with Ctrl+K even from a field, filters it, steps with the arrows, runs a view on Enter and gives focus back', async () => {
    serve();
    const { router } = await renderLayer();
    const notes = screen.getByRole('textbox', { name: 'Notes' });
    notes.focus();

    await userEvent.keyboard('{Control>}k{/Control}');
    const palette = await screen.findByRole('dialog', { name: 'Command palette' });
    const input = within(palette).getByRole('combobox', { name: 'Type a command or search' });
    await waitFor(() => expect(input).toHaveFocus());
    expect(within(palette).getByRole('option', { name: /^Quick add/u })).toBeInTheDocument();

    await userEvent.type(input, 'up');
    const upcoming = within(palette).getByRole('option', { name: /^Upcoming/u });
    expect(upcoming.querySelector('[data-kbd]')).toHaveTextContent('GU');
    const options = within(palette).getAllByRole('option');
    expect(options[0]).toHaveAttribute('aria-selected', 'true');
    await userEvent.keyboard('{ArrowDown}');
    expect(options[1]).toHaveAttribute('aria-selected', 'true');
    expect(input).toHaveAttribute('aria-activedescendant', options[1]?.id);
    await userEvent.keyboard('{ArrowUp}');
    await userEvent.clear(input);
    await userEvent.type(input, 'upcoming');
    expect(within(palette).getAllByRole('option')[0]).toHaveTextContent(/^Upcoming/u);
    await userEvent.keyboard('{Enter}');

    await waitFor(() => expect(router.state.location.pathname).toBe('/app/upcoming'));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    await waitFor(() => expect(notes).toHaveFocus());
  });

  it('closes the palette on Escape, gives focus back to the row that had it and opens empty again', async () => {
    serve();
    await renderLayer();
    const invoker = screen.getByRole('button', { name: 'Task 2' });
    invoker.focus();
    await userEvent.keyboard('{Control>}k{/Control}');
    const palette = await screen.findByRole('dialog', { name: 'Command palette' });
    await userEvent.type(within(palette).getByRole('combobox'), 'upcoming');
    await userEvent.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    await waitFor(() => expect(invoker).toHaveFocus());

    await userEvent.keyboard('{Control>}k{/Control}');
    const again = await screen.findByRole('dialog', { name: 'Command palette' });
    expect(within(again).getByRole('combobox')).toHaveValue('');
    expect(within(again).getByRole('option', { name: /^Quick add/u })).toBeInTheDocument();
  });

  it('searches tasks by number on / and finds projects, views and commands in the full palette', async () => {
    serve();
    const { onSignOut } = await renderLayer();
    await userEvent.keyboard('/');
    const search = await screen.findByRole('dialog', { name: 'Command palette' });
    const input = within(search).getByRole('combobox', { name: 'Search tasks by number or title' });
    await within(search).findByRole('option', { name: /^Task 1/u });
    await userEvent.type(input, 'inb-2');
    expect(within(search).getAllByRole('option')[0]).toHaveTextContent(/^Task 2INB-2/u);
    expect(within(search).queryByRole('option', { name: /^Upcoming/u })).not.toBeInTheDocument();
    await userEvent.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());

    await userEvent.keyboard('{Control>}k{/Control}');
    const palette = await screen.findByRole('dialog', { name: 'Command palette' });
    await userEvent.type(within(palette).getByRole('combobox'), 'sign out');
    await userEvent.keyboard('{Enter}');
    expect(onSignOut).toHaveBeenCalledOnce();
  });

  it.each([
    ['gi', '/app/inbox', {}],
    ['gt', '/app/today', {}],
    ['gu', '/app/upcoming', {}],
    ['gb', '/app/tasks', { view: 'board' }],
  ] as const)('goes on the %s sequence', async (keys, pathname, search) => {
    serve();
    const { router } = await renderLayer();
    await userEvent.keyboard(keys);
    await waitFor(() => expect(router.state.location.pathname).toBe(pathname));
    expect(router.state.location.search).toEqual(search);
  });

  it('moves the cursor with j/k, marks with x and completes the marks on e with an undo toast', async () => {
    const calls = serve();
    await renderLayer();

    await userEvent.keyboard('j');
    expect(row('INB-1')).toHaveAttribute('data-cursor');
    expect(within(row('INB-1')).getByRole('button')).toHaveFocus();
    await userEvent.keyboard('j');
    expect(row('INB-2')).toHaveAttribute('data-cursor');
    expect(row('INB-1')).not.toHaveAttribute('data-cursor');
    await userEvent.keyboard('k');
    expect(row('INB-1')).toHaveAttribute('data-cursor');
    await userEvent.keyboard('x');
    expect(row('INB-1')).toHaveAttribute('data-marked');
    await userEvent.keyboard('jx');
    expect(row('INB-2')).toHaveAttribute('data-marked');

    await userEvent.keyboard('e');
    expect(await screen.findByRole('status')).toHaveTextContent('Completed INB-1, INB-2');
    expect(calls.filter((call) => call.path.endsWith('/complete')).map((call) => call.path)).toEqual([`/api/v1/tasks/${TASKS[0]?.id}/complete`, `/api/v1/tasks/${TASKS[1]?.id}/complete`]);
    const completions = calls.filter((call) => call.path.endsWith('/complete')).map((call) => calls.indexOf(call) + 1);
    await userEvent.click(screen.getByRole('button', { name: 'Undo' }));
    await waitFor(() => expect(reverts(calls)).toEqual(completions.map(auditEventId).reverse()));
    expect(calls.filter((call) => call.method === 'PATCH' || call.path.endsWith('/reopen'))).toHaveLength(0);

    await userEvent.keyboard('{Escape}');
    expect(row('INB-1')).not.toHaveAttribute('data-marked');
    expect(row('INB-2')).not.toHaveAttribute('data-marked');
  });

  it('deletes the cursor task on Backspace and Delete, and Undo reverts the delete event', async () => {
    const calls = serve();
    await renderLayer();
    await userEvent.keyboard('j');
    await userEvent.keyboard('{Backspace}');
    expect(await screen.findByRole('status')).toHaveTextContent('Deleted INB-1');
    expect(calls.filter((call) => call.method === 'DELETE').map((call) => call.path)).toEqual([`/api/v1/tasks/${TASKS[0]?.id}`]);
    const write = calls.findIndex((call) => call.method === 'DELETE') + 1;
    await userEvent.click(screen.getByRole('button', { name: 'Undo' }));
    await waitFor(() => expect(reverts(calls)).toEqual([auditEventId(write)]));
    expect(calls.filter((call) => call.path.endsWith('/restore'))).toHaveLength(0);

    await userEvent.keyboard('j{Delete}');
    await waitFor(() => expect(calls.filter((call) => call.method === 'DELETE').map((call) => call.path)).toEqual([`/api/v1/tasks/${TASKS[0]?.id}`, `/api/v1/tasks/${TASKS[1]?.id}`]));
  });

  it.each([
    ['s', 'Change status'],
    ['p', 'Set priority'],
    ['d', 'Set the due date'],
    ['l', 'Edit labels'],
    ['a', 'Assign'],
    ['m', 'Move to a project'],
  ] as const)('opens the picker on %s for the cursor task', async (key, label) => {
    serve();
    await renderLayer();
    await userEvent.keyboard('j');
    await userEvent.keyboard(key);
    const picker = await screen.findByRole('dialog', { name: label });
    expect(within(picker).getByRole('combobox', { name: label })).toBeInTheDocument();
    await userEvent.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  });

  it('sets a priority from its picker and undoes it from the toast', async () => {
    const calls = serve();
    await renderLayer();
    await userEvent.keyboard('jp');
    const picker = await screen.findByRole('dialog', { name: 'Set priority' });
    await userEvent.click(within(picker).getByRole('option', { name: /^P1/u }));
    expect(await screen.findByRole('status')).toHaveTextContent('Updated INB-1');
    expect(calls.filter((call) => call.method === 'PATCH').map((call) => call.body)).toEqual([{ priority: 1 }]);
    const write = calls.findIndex((call) => call.method === 'PATCH') + 1;
    await userEvent.click(screen.getByRole('button', { name: 'Undo' }));
    await waitFor(() => expect(reverts(calls)).toEqual([auditEventId(write)]));
    expect(calls.filter((call) => call.method === 'PATCH')).toHaveLength(1);
  });

  it('keeps Undo for the deletes that went through and names the one the server refused', async () => {
    const calls = serve((call) => (call.method === 'DELETE' && call.path.endsWith(TASKS[1]?.id ?? '') ? problem('precondition_failed', 412) : undefined));
    await renderLayer();
    await userEvent.keyboard('jxjx{Delete}');
    expect(await screen.findByRole('status')).toHaveTextContent('Deleted INB-1 · A conflicting change happened INB-2');
    const write = calls.findIndex((call) => call.method === 'DELETE' && call.path.endsWith(TASKS[0]?.id ?? '')) + 1;
    await userEvent.click(screen.getByRole('button', { name: 'Undo' }));
    await waitFor(() => expect(reverts(calls)).toEqual([auditEventId(write)]));
  });

  it('restores from the trash when a replayed delete response names no audit event', async () => {
    const calls = serve((call) => (call.method === 'DELETE' ? HttpResponse.json({ ok: true, data: { task: { ...TASKS[0], version: 2 } } }) : undefined));
    await renderLayer();
    await userEvent.keyboard('j{Delete}');
    expect(await screen.findByRole('status')).toHaveTextContent('Deleted INB-1');
    await userEvent.click(screen.getByRole('button', { name: 'Undo' }));
    await waitFor(() => expect(calls.filter((call) => call.path.endsWith('/restore')).map((call) => call.ifMatch)).toEqual(['"2"']));
    expect(reverts(calls)).toEqual([]);
  });

  it('retries a revert the server refused until the others of the same Undo went through', async () => {
    const calls = serve((call) => {
      if (!call.path.endsWith('/revert')) return undefined;
      const [first, second] = calls.filter((write) => write.path.endsWith('/reopen')).map((write) => auditEventId(calls.indexOf(write) + 1));
      return call.path.includes(second ?? '') && !reverts(calls).includes(first) ? problem('conflict', 409) : undefined;
    }, TASKS.map((item) => ({ ...item, statusCategory: 'completed' as const })));
    await renderLayer();
    await userEvent.keyboard('jxjxe');
    expect(await screen.findByRole('status')).toHaveTextContent('Reopened INB-1, INB-2');
    const [first, second] = calls.filter((call) => call.path.endsWith('/reopen')).map((call) => auditEventId(calls.indexOf(call) + 1));
    await userEvent.click(screen.getByRole('button', { name: 'Undo' }));
    await waitFor(() => expect(reverts(calls)).toEqual([second, first, second]));
    await waitFor(() => expect(screen.queryByRole('status')).not.toBeInTheDocument());
  });

  it('fails the Undo with the conflict when someone edited the task after the write', async () => {
    serve((call) => (call.path.endsWith('/revert') ? problem('conflict', 409) : undefined));
    await renderLayer();
    await userEvent.keyboard('jp');
    await userEvent.click(within(await screen.findByRole('dialog', { name: 'Set priority' })).getByRole('option', { name: /^P1/u }));
    expect(await screen.findByRole('status')).toHaveTextContent('Updated INB-1');
    await userEvent.click(screen.getByRole('button', { name: 'Undo' }));
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('A conflicting change happened INB-1'));
  });

  it('shows no toast when the picked value is what the task already has', async () => {
    const calls = serve();
    await renderLayer();
    await userEvent.keyboard('jp');
    await userEvent.click(within(await screen.findByRole('dialog', { name: 'Set priority' })).getByRole('option', { name: /^P4/u }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    await act(() => new Promise((resolve) => setTimeout(resolve, 50)));
    expect(calls.filter((call) => call.method === 'PATCH')).toHaveLength(0);
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
  });

  it('sets a status by name across projects and names the task whose project has no such status', async () => {
    const tasks = [task(2), task(3, OTHER_PROJECT)];
    const calls = serve(undefined, tasks);
    await renderLayer('en', tasks);
    const pick = async (name: string) => {
      await userEvent.keyboard('s');
      const picker = await screen.findByRole('dialog', { name: 'Change status' });
      await userEvent.click(await within(picker).findByRole('option', { name: new RegExp(`^${name}`, 'u') }));
      await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    };
    await userEvent.keyboard('jxjx');
    expect(row('INB-3', tasks)).toHaveAttribute('data-marked');

    await pick('Review');
    expect(await screen.findByRole('status')).toHaveTextContent('Updated INB-2, INB-3');
    const review = (projectId: string) => encodePublicId('sts', STATUSES.find((status) => status.projectId === projectId && status.name === 'Review')?.id ?? '');
    expect(calls.filter((call) => call.method === 'PATCH').map(({ path, body }) => ({ path, body }))).toEqual([
      { path: `/api/v1/tasks/${tasks[0]?.id}`, body: { statusId: review(PROJECT) } },
      { path: `/api/v1/tasks/${tasks[1]?.id}`, body: { statusId: review(OTHER_PROJECT) } },
    ]);

    await pick('In progress');
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('Updated INB-2 · No status with that name in the project of INB-3'));
    expect(calls.filter((call) => call.method === 'PATCH')).toHaveLength(3);
  });

  const pickedLabel = labelToWire({
    id: '018f1234-5678-7000-8000-000000008100', tenantId: 't1', workspaceId: taskFixture().workspaceId,
    name: 'Picked label', color: 'violet', rank: 'V0V', version: 1, deletedAt: null,
    createdAt: '2026-11-24T00:00:00.000Z', updatedAt: '2026-11-24T00:00:00.000Z',
  });

  it.each([
    { key: 's', title: 'Change status', option: /^In progress/u, body: { statusId: encodePublicId('sts', STARTED.id) } },
    { key: 'l', title: 'Edit labels', option: /^Picked label/u, body: { labelIds: { add: [pickedLabel.id] } } },
  ])('writes from $title without waiting for the picker’s task refresh', async ({ key, title, option, body }) => {
    const selected = task(2);
    const calls = serve(undefined, [selected]);
    let release = () => {};
    let markServed = () => {};
    const paused = new Promise<void>((resolve) => { release = resolve; });
    const served = new Promise<void>((resolve) => { markServed = resolve; });
    let readCount = 0;
    const details = { task: selected, labels: [], relations: [] };
    server.use(
      http.get('*/api/v1/tasks/:id', async () => {
        if (++readCount === 1) {
          await paused;
          queueMicrotask(markServed);
        }
        return HttpResponse.json({ ok: true, data: { ...details, task: { ...selected, version: 2 } } });
      }),
      http.get('*/api/v1/labels', () => HttpResponse.json({ ok: true, data: { items: [pickedLabel], nextCursor: null } })),
    );
    const { queryClient } = await renderLayer('en', [selected]);
    const queryKey = actions.task(selected.ref).queryKey;
    queryClient.setQueryDefaults(queryKey, { gcTime: 60_000 });
    queryClient.setQueryData(queryKey, details);
    try {
      await userEvent.keyboard(`j${key}`);
      const picker = await screen.findByRole('dialog', { name: title });
      await waitFor(() => expect(readCount).toBe(1));
      await userEvent.click(await within(picker).findByRole('option', { name: option }));
      await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
      await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('Updated INB-2'));
      expect(calls.filter((call) => call.method === 'PATCH')).toEqual([
        { method: 'PATCH', path: `/api/v1/tasks/${selected.id}`, body, ifMatch: '"2"' },
      ]);
      release();
      await served;
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 25));
      });
      expect(queryClient.getQueryData(queryKey)).toEqual(details);
      expect(queryClient.getQueryState(queryKey)?.isInvalidated).toBe(true);
    } finally {
      release();
    }
  });

  it('orders multi-target labels by selection order instead of query resolution order and names a failed labels fetch', async () => {
    const first = task(2);
    const second = { ...task(3), labelIds: [pickedLabel.id] };
    const tasks = [first, second];
    const calls = serve(undefined, tasks);
    let releaseFirst: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => { releaseFirst = resolve; });
    let refuseLabels = false;
    server.use(
      http.get('*/api/v1/tasks/:id', async ({ params }) => {
        if (params['id'] === first.ref || params['id'] === first.id) await gate;
        const found = tasks.find((candidate) => candidate.ref === params['id'] || candidate.id === params['id']);
        return HttpResponse.json({ ok: true, data: { task: found, labels: [], relations: [] } });
      }),
      http.get('*/api/v1/labels', () => (refuseLabels
        ? problem('not_found', 404)
        : HttpResponse.json({ ok: true, data: { items: [pickedLabel], nextCursor: null } }))),
    );
    try {
      await renderLayer('en', tasks);
      await userEvent.keyboard('jxjx');
      await userEvent.keyboard('l');
      const picker = await screen.findByRole('dialog', { name: 'Edit labels' });
      expect(await within(picker).findByRole('status')).toHaveTextContent('Loading labels…');
      await act(async () => new Promise((resolve) => setTimeout(resolve, 25)));
      expect(within(picker).queryAllByRole('option')).toHaveLength(0);
      releaseFirst();
      const option = await within(picker).findByRole('option', { name: /^Picked label/u });
      await userEvent.click(option);
      await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
      await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('Updated INB-2'));
      expect(calls.filter((call) => call.method === 'PATCH')).toEqual([
        { method: 'PATCH', path: `/api/v1/tasks/${first.id}`, body: { labelIds: { add: [pickedLabel.id] } }, ifMatch: '"1"' },
      ]);

      refuseLabels = true;
      expect(row('INB-3', tasks)).toHaveAttribute('data-marked');
      await userEvent.keyboard('l');
      const again = await screen.findByRole('dialog', { name: 'Edit labels' });
      expect(await within(again).findByRole('status')).toHaveTextContent('Could not load the labels');
      expect(within(again).queryAllByRole('option')).toHaveLength(0);
      expect(calls.filter((call) => call.method === 'PATCH')).toHaveLength(1);
    } finally {
      releaseFirst();
    }
  });

  it('offers no status until every target project has its statuses, and names a failed catalog instead of an empty one', async () => {
    const tasks = [task(2), task(3, OTHER_PROJECT)];
    const calls = serve(undefined, tasks);
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    let refuseOther = false;
    server.use(http.get('*/api/v1/statuses', async ({ request }) => {
      const projectId = new URL(request.url).searchParams.get('projectId');
      if (projectId === encodePublicId('prj', OTHER_PROJECT)) {
        if (refuseOther) return problem('not_found', 404);
        await gate;
      }
      return HttpResponse.json({ ok: true, data: { items: STATUSES.map(statusToWire).filter((status) => status.projectId === projectId), nextCursor: null } });
    }));
    await renderLayer('en', tasks);
    await userEvent.keyboard('jxjx');
    await userEvent.keyboard('s');
    const picker = await screen.findByRole('dialog', { name: 'Change status' });
    expect(await within(picker).findByRole('status')).toHaveTextContent('Loading statuses…');
    await act(() => new Promise((resolve) => setTimeout(resolve, 50)));
    expect(within(picker).queryAllByRole('option')).toHaveLength(0);
    release();
    expect(await within(picker).findByRole('option', { name: /^Review/u })).toBeInTheDocument();
    await userEvent.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());

    refuseOther = true;
    expect(row('INB-3', tasks)).toHaveAttribute('data-marked');
    await userEvent.keyboard('s');
    const again = await screen.findByRole('dialog', { name: 'Change status' });
    expect(await within(again).findByRole('status')).toHaveTextContent('Could not load the statuses');
    expect(within(again).queryAllByRole('option')).toHaveLength(0);
    expect(calls.filter((call) => call.method === 'PATCH')).toHaveLength(0);
  });

  it('moves the task under the cursor and keeps the inspector on a subtask the move renumbered, then undoes the move by its event', async () => {
    const calls = serve();
    const moved = { ...TASKS[1], ref: 'OTH-7' };
    server.use(http.get('*/api/v1/tasks/:id', ({ params }) => {
      const wasMoved = calls.some((call) => call.method === 'PATCH');
      const found = params['id'] === 'INB-2' ? TASKS[1] : params['id'] === TASKS[1]?.id && wasMoved ? moved : TASKS.find((candidate) => candidate.ref === params['id'] || candidate.id === params['id']);
      return HttpResponse.json({ ok: true, data: { task: found, labels: [], relations: [] } });
    }));
    const { router } = await renderLayer();
    await userEvent.click(screen.getByRole('button', { name: 'Step the inspector' }));
    await waitFor(() => expect(row('INB-2')).toHaveAttribute('data-cursor'));
    await userEvent.keyboard('k');
    expect(row('INB-1')).toHaveAttribute('data-cursor');
    await userEvent.keyboard('m');
    const picker = await screen.findByRole('dialog', { name: 'Move to a project' });
    await userEvent.click(await within(picker).findByRole('option', { name: /^Other/u }));
    expect(await screen.findByRole('status')).toHaveTextContent('Updated INB-1');
    expect(calls.filter((call) => call.method === 'PATCH').map(({ path, body }) => ({ path, body }))).toEqual([
      { path: `/api/v1/tasks/${TASKS[0]?.id}`, body: { projectId: encodePublicId('prj', OTHER_PROJECT) } },
    ]);
    await waitFor(() => expect(router.state.location.search).toEqual({ task: 'OTH-7' }));

    const write = calls.findIndex((call) => call.method === 'PATCH') + 1;
    await userEvent.click(screen.getByRole('button', { name: 'Undo' }));
    await waitFor(() => expect(reverts(calls)).toEqual([auditEventId(write)]));
    expect(calls.filter((call) => call.method === 'PATCH')).toHaveLength(1);
  });

  it('leaves the inspector alone when it was closed while the moved task was still being read back', async () => {
    const calls = serve();
    let release: () => void = () => undefined;
    const held = new Promise<void>((resolve) => { release = resolve; });
    server.use(http.get('*/api/v1/tasks/:id', async ({ params }) => {
      const afterMove = calls.some((call) => call.method === 'PATCH');
      if (afterMove && params['id'] === TASKS[1]?.id) await held;
      const found = params['id'] === TASKS[1]?.id && afterMove ? { ...TASKS[1], ref: 'OTH-7' } : TASKS.find((candidate) => candidate.ref === params['id'] || candidate.id === params['id']);
      return HttpResponse.json({ ok: true, data: { task: found, labels: [], relations: [] } });
    }));
    const { router } = await renderLayer();
    await userEvent.click(screen.getByRole('button', { name: 'Step the inspector' }));
    await waitFor(() => expect(row('INB-2')).toHaveAttribute('data-cursor'));
    await userEvent.keyboard('km');
    await userEvent.click(await within(await screen.findByRole('dialog', { name: 'Move to a project' })).findByRole('option', { name: /^Other/u }));
    await waitFor(() => expect(calls.some((call) => call.method === 'PATCH')).toBe(true));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    await userEvent.click(screen.getByRole('button', { name: 'Close the inspector' }));
    act(() => release());
    expect(await screen.findByRole('status')).toHaveTextContent('Updated INB-1');
    expect(router.state.location.search).not.toHaveProperty('task');
  });

  it('cycles the palette scope with Tab and Shift+Tab, keeps the query and spells the keys in the footer', async () => {
    serve();
    await renderLayer('pl');
    await userEvent.keyboard('{Control>}k{/Control}');
    const palette = await screen.findByRole('dialog', { name: 'Paleta poleceń' });
    const input = within(palette).getByRole('combobox');
    const scope = () => within(palette).getByLabelText('Zakres wyszukiwania');
    expect(scope()).toHaveTextContent('Wszystko');
    const legend = within(palette).getByRole('note', { name: 'Klawisze palety' });
    expect(legend).toHaveTextContent('↑↓wybórotwórzTabzakresEsczamknij');
    expect(within(legend).getByRole('img', { name: 'Enter' })).toBeInTheDocument();
    await userEvent.type(input, 'task');
    await within(palette).findByRole('option', { name: /^Task 1/u });

    await userEvent.keyboard('{Tab}');
    expect(scope()).toHaveTextContent('Zadania');
    expect(input).toHaveValue('task');
    expect(input).toHaveFocus();
    await userEvent.keyboard('{Tab}');
    expect(scope()).toHaveTextContent('Polecenia');
    expect(within(palette).queryByRole('option', { name: /^Task 1/u })).not.toBeInTheDocument();
    await userEvent.keyboard('{Shift>}{Tab}{/Shift}');
    expect(scope()).toHaveTextContent('Zadania');
    expect(within(palette).getByRole('option', { name: /^Task 1/u })).toBeInTheDocument();
  });

  it('moves focus to the row of the task the inspector stepped to when focus was in the list', async () => {
    serve();
    await renderLayer();
    const step = screen.getByRole('button', { name: 'Step the inspector' });
    await userEvent.keyboard('j');
    expect(within(row('INB-1')).getByRole('button')).toHaveFocus();
    act(() => {
      step.click();
    });
    await waitFor(() => expect(row('INB-2')).toHaveAttribute('data-cursor'));
    expect(within(row('INB-2')).getByRole('button')).toHaveFocus();
  });

  it('steps with j from a focused row checkbox instead of treating it as typing', async () => {
    serve();
    await renderLayer();
    within(row('INB-1')).getByRole('checkbox').focus();
    await userEvent.keyboard('j');
    expect(row('INB-2')).toHaveAttribute('data-cursor');
    expect(within(row('INB-2')).getByRole('button')).toHaveFocus();
  });

  it('fires nothing while typing, during an IME composition or with an undeclared modifier', async () => {
    const { router } = await renderLayer();
    const notes = screen.getByRole('textbox', { name: 'Notes' });
    await userEvent.type(notes, 'gi j?');
    expect(router.state.location.pathname).toBe('/app/tasks');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    notes.blur();

    act(() => {
      fireEvent.keyDown(window, { key: 'j', isComposing: true });
      fireEvent.keyDown(window, { key: 'j', keyCode: 229 });
      fireEvent.keyDown(window, { key: 'j', altKey: true });
      fireEvent.keyDown(window, { key: 'j', ctrlKey: true });
      fireEvent.keyDown(window, { key: '?', metaKey: true });
    });
    expect(document.querySelector('[data-cursor]')).toBeNull();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });
});
