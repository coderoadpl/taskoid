import { useSyncExternalStore } from 'react';
import { auditScopes } from '@taskoid/client';
import { taskToWire, toProblem, workLogToWire, type WorkLogWire } from '@taskoid/contract';
import type { WorkLog } from '@taskoid/domain';
import { taskFixture } from '@taskoid/domain/task-fixture.js';
import { createMemoryHistory, createRootRoute, createRoute, createRouter, Outlet, RouterProvider } from '@tanstack/react-router';
import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { actions } from '../../api.js';
import { LivePresenceContext, type LivePresenceValue } from '../../components/ui/live-presence-context.js';
import { fakePresence } from '../../components/ui/live-presence.fixture.js';
import { useInspectorList, useTaskInspector } from '../../components/ui/task-inspector-context.js';
import { useShortcutHandlers } from '../../components/ui/shortcut-context.js';
import { ShortcutLayerFixture } from '../../components/ui/shortcut-layer.fixture.js';
import { renderWithProviders } from '../../test/render.js';
import { server } from '../../test/server.js';
import { endInspectorSession, send } from './index.web.js';
import { InspectorHost } from './InspectorHost.js';
import { commentsPageRedirect, inspectorSearchSchema } from './search.js';

const ME = 'act_01kc000000e008000000000001';
const OTHER = 'act_01kc000000e008000000000002';
const plainTask = (number: number, patch: Parameters<typeof taskFixture>[0] = {}) =>
  taskToWire(taskFixture({ id: `018f1234-5678-7000-8000-0000000001${String(number).padStart(2, '0')}`, ref: `INB-${number}`, title: `Task ${number}`, ...patch }));
const wireTask = (number: number, patch: Parameters<typeof taskFixture>[0] = {}) => ({ ...plainTask(number, patch), openBlockerCount: 0, openBlockerRef: null });
const comment = (id: string, body: string, createdAt: string, author = ME) => ({
  id, taskId: wireTask(1).id, kind: 'note', body, authorActorId: author, createdAt, editedAt: null, deletedAt: null, version: 1,
});
const workLog = (id: string, startedAt: string, patch: Partial<WorkLog> = {}): WorkLog => ({
  id, tenantId: 'acme', projectId: null, actorId: null, tokenId: null, installationId: null, agentKind: 'claude-code', provider: null,
  nativeSessionId: 'session-1', nativeThreadId: null, rootSessionId: null, forkedFromThreadId: null, agentId: null, agentType: null, parentWorkLogId: null,
  t3EnvironmentId: null, t3ThreadId: null, threadUrl: null, host: 'elitedesk', cwd: '/work/taskoid', repoRoot: null, repositoryUrl: null, gitBranch: null,
  commitSha: null, worktreePath: null, resume: null, modelRequested: null, modelServed: null, title: null, summary: null, artifacts: [],
  state: 'ended', evidenceLevel: 'client-reported', startedAt, lastActivityAt: startedAt, endedAt: null, localSequence: 0, version: 1, ...patch,
});
const auditEvent = (taskId: string) => ({
  id: 'aud_01kc000000e008000000000001', tenantId: 'acme', seq: '7', at: '2026-07-04T10:00:00.000Z', actorUserId: 'u1', actorId: OTHER,
  tokenId: null, sessionId: null, host: null, source: 'web', requestId: 'r1', idempotencyKey: null, planId: null,
  entityType: 'task', entityId: taskId, action: 'task.update', changes: [{ field: 'priority', before: 4, after: 2 }],
  revertedEventId: null, causeEventId: null,
});

const setWidth = (width: number) => vi.stubGlobal('matchMedia', (query: string) => {
  const min = /min-width:\s*(\d+)/u.exec(query)?.[1];
  return { matches: min === undefined ? true : width >= Number(min), media: query, addEventListener: () => undefined, removeEventListener: () => undefined };
});
const liveWidth = (initial: number) => {
  let width = initial;
  const listeners = new Set<() => void>();
  vi.stubGlobal('matchMedia', (query: string) => {
    const min = Number(/min-width:\s*(\d+)/u.exec(query)?.[1] ?? 0);
    return {
      get matches() { return width >= min; },
      media: query,
      addEventListener: (_type: string, listener: () => void) => listeners.add(listener),
      removeEventListener: (_type: string, listener: () => void) => listeners.delete(listener),
    };
  });
  return (next: number) => act(() => {
    width = next;
    for (const listener of listeners) listener();
  });
};
afterEach(() => {
  endInspectorSession();
  vi.unstubAllGlobals();
  send({ type: 'tabSelected', taskId: wireTask(1).id, tab: 'all' });
});

const serve = (numbers: readonly number[], tasks: ReturnType<typeof wireTask>[], comments: ReturnType<typeof comment>[] = [], workLogs: WorkLogWire[] = []) => {
  const posted: { body: unknown; key: string | null }[] = [];
  server.use(
    http.get('*/api/v1/tasks/:id', ({ params }) => {
      const task = tasks.find((candidate) => candidate.ref === params.id || candidate.id === params.id);
      return task === undefined
        ? HttpResponse.json(toProblem({ code: 'not_found', message: 'gone' }, { instance: '/api/test', requestId: 'r' }), { status: 404, headers: { 'content-type': 'application/problem+json' } })
        : HttpResponse.json({ ok: true, data: { task, labels: [], relations: [] } });
    }),
    http.get('*/api/v1/tasks', () => HttpResponse.json({ ok: true, data: { items: numbers.map((number) => plainTask(number)), nextCursor: null } })),
    http.get('*/api/v1/tasks/:id/comments', () => HttpResponse.json({ ok: true, data: { items: comments, nextCursor: null } })),
    http.post('*/api/v1/tasks/:id/comments', async ({ request }) => {
      const body = await request.json();
      posted.push({ body, key: request.headers.get('Idempotency-Key') });
      comments.push(comment(`cmt_01kc000000e00800000000000${posted.length}`, 'Posted note', '2026-07-05T00:00:00.000Z'));
      return HttpResponse.json({ ok: true, data: { comment: comments.at(-1) } });
    }),
    http.get('*/api/v1/audit', () => HttpResponse.json({ ok: true, data: { items: tasks.map((task) => auditEvent(task.id)), nextCursor: null } })),
    http.get('*/api/v1/sections', () => HttpResponse.json({ ok: true, data: { items: [], nextCursor: null } })),
    http.get('*/api/v1/worklogs', () => HttpResponse.json({ ok: true, data: { items: workLogs, nextCursor: null } })),
    http.get('*/api/v1/me', () => HttpResponse.json({ ok: true, data: {
      user: { id: 'u1' }, email: 'me@taskoid.test', name: 'Me', emailVerified: true,
      actor: { id: ME, kind: 'human', displayName: 'Mira Owner' },
      workspace: { id: 'wsp_01kc000000e008000000000001', name: 'Acme', slug: 'acme', timezone: 'UTC', weekStart: 1, locale: 'en' },
      inboxProjectId: 'prj_01kc000000e008000000000001', scopes: [],
    } })),
  );
  return posted;
};

const imeEscape = (isComposing: boolean, keyCode = 229) => {
  const event = new KeyboardEvent('keydown', { key: 'Escape', keyCode, isComposing, bubbles: true, cancelable: true });
  Object.defineProperty(event, 'which', { value: keyCode });
  return event;
};

const gate = () => {
  let open: () => void = () => undefined;
  const opened = new Promise<void>((resolve) => { open = resolve; });
  return { opened, open };
};
const taskConflict = (current: unknown) => HttpResponse.json(
  toProblem({ code: 'precondition_failed', message: 'Task version has changed', details: { current } }, { instance: '/api/test', requestId: 'r' }),
  { status: 412, headers: { 'content-type': 'application/problem+json' } },
);

const Opener = ({ refs }: { refs: readonly string[] }) => {
  const inspector = useTaskInspector();
  useInspectorList(refs);
  return refs.map((ref) => (
    <button key={ref} type="button" onClick={(event) => inspector?.open(ref, event.currentTarget)}>{`Open ${ref}`}</button>
  ));
};

const dispatched: { id: string; targets: readonly string[] | undefined }[] = [];
const record = (id: string) => (targets?: readonly string[]) => {
  dispatched.push({ id, targets });
  return true;
};
const ShortcutRecorder = () => {
  useShortcutHandlers({ complete: record('complete'), status: record('status'), priority: record('priority'), due: record('due'), delete: record('delete') }, { priority: 0 });
  return null;
};

interface Access { isOwner: boolean; canReadAudit: boolean; session: string; signedIn: boolean }

const accessStore = (initial: Access) => {
  let current = initial;
  const listeners = new Set<() => void>();
  return {
    get: () => current,
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    change: (patch: Partial<Access>) => {
      current = { ...current, ...patch };
      for (const listener of listeners) listener();
    },
  };
};

const renderHost = async (initial: string | readonly string[], refs: readonly string[] = [], { isOwner = false, canReadAudit = true, session = 'u1:acme', presence = null }: Partial<Access> & { presence?: LivePresenceValue | null } = {}) => {
  const store = accessStore({ isOwner, canReadAudit, session, signedIn: true });
  const App = () => {
    const access = useSyncExternalStore(store.subscribe, store.get);
    return !access.signedIn ? <p>Signed out</p> : (
      <ShortcutLayerFixture>
        <InspectorHost isOwner={access.isOwner} canReadAudit={access.canReadAudit} session={access.session}>
          {(aside) => (
            <>
              <main><Opener refs={refs} /><ShortcutRecorder /></main>
              {aside}
            </>
          )}
        </InspectorHost>
      </ShortcutLayerFixture>
    );
  };
  const rootRoute = createRootRoute({ component: Outlet });
  const appRoute = createRoute({ getParentRoute: () => rootRoute, path: '/app', validateSearch: inspectorSearchSchema, component: App });
  const tasksRoute = createRoute({ getParentRoute: () => appRoute, path: 'tasks', component: () => null });
  const loginRoute = createRoute({ getParentRoute: () => rootRoute, path: 'login', component: () => <p>Sign in</p> });
  const router = createRouter({ routeTree: rootRoute.addChildren([appRoute.addChildren([tasksRoute]), loginRoute]), history: createMemoryHistory({ initialEntries: typeof initial === 'string' ? [initial] : [...initial], initialIndex: typeof initial === 'string' ? 0 : initial.length - 1 }) });
  await router.load();
  const { queryClient } = renderWithProviders(<LivePresenceContext value={presence}><RouterProvider router={router} /></LivePresenceContext>);
  return { router, queryClient, changeAccess: (patch: Partial<Access>) => act(() => store.change(patch)) };
};

describe('InspectorHost', () => {
  it('docks beside the list at 1440, opens from a row, steps with j/k and closes on Escape back to the invoker', async () => {
    setWidth(1440);
    serve([1, 2], [wireTask(1), wireTask(2)]);
    const { router } = await renderHost('/app/tasks', ['INB-1', 'INB-2']);

    const invoker = await screen.findByRole('button', { name: 'Open INB-1' });
    await userEvent.click(invoker);
    const panel = await screen.findByRole('complementary', { name: 'Task INB-1' });
    expect(await within(panel).findByDisplayValue('Task 1')).toBeInTheDocument();
    expect(router.state.location.search).toEqual({ task: 'INB-1' });
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();

    await userEvent.keyboard('j');
    await waitFor(() => expect(router.state.location.search).toEqual({ task: 'INB-2' }));
    expect(await screen.findByDisplayValue('Task 2')).toBeInTheDocument();
    await userEvent.keyboard('k');
    await waitFor(() => expect(router.state.location.search).toEqual({ task: 'INB-1' }));

    await userEvent.keyboard('{Escape}');
    await waitFor(() => expect(router.state.location.search).toEqual({}));
    await waitFor(() => expect(invoker).toHaveFocus());
  });

  it('overlays a modal drawer between 900 and 1439', async () => {
    serve([1], [wireTask(1)]);
    setWidth(1000);
    await renderHost('/app/tasks?task=INB-1');
    const drawer = await screen.findByRole('dialog', { name: 'Task INB-1' });
    expect(await within(drawer).findByDisplayValue('Task 1')).toBeInTheDocument();
    expect(screen.queryByRole('complementary')).not.toBeInTheDocument();
  });

  it('keeps a description draft and a save in flight when a rotation swaps the drawer for full screen', async () => {
    const resize = liveWidth(1180);
    const tasks = [wireTask(1, { version: 3 })];
    serve([1], tasks);
    const held = gate();
    const matches: (string | null)[] = [];
    server.use(http.patch('*/api/v1/tasks/:id', async ({ request }) => {
      matches.push(request.headers.get('If-Match'));
      await held.opened;
      tasks[0] = wireTask(1, { version: 4, title: 'Saved title' });
      return HttpResponse.json({ ok: true, data: { task: plainTask(1, { version: 4, title: 'Saved title' }) } });
    }));
    await renderHost('/app/tasks?task=INB-1');
    const drawer = await screen.findByRole('dialog', { name: 'Task INB-1' });
    const title = await within(drawer).findByDisplayValue('Task 1');
    await userEvent.clear(title);
    await userEvent.type(title, 'Saved title{Enter}');
    await waitFor(() => expect(matches).toEqual(['"3"']));
    await userEvent.click(within(drawer).getByRole('button', { name: 'Add a description…' }));
    await userEvent.type(within(drawer).getByRole('textbox', { name: 'Description' }), 'Half written');

    await resize(820);
    const dialog = await screen.findByRole('dialog', { name: 'Task INB-1' });
    expect(dialog).toHaveClass('MuiDialog-paperFullScreen');
    const description = within(dialog).getByRole('textbox', { name: 'Description' });
    expect(description).toHaveValue('Half written');
    expect(description).toHaveFocus();
    expect(within(dialog).getByDisplayValue('Saved title')).toBeInTheDocument();

    held.open();
    await waitFor(() => expect(tasks[0]?.version).toBe(4));
    expect(within(dialog).getByDisplayValue('Saved title')).toBeInTheDocument();
    await userEvent.keyboard('{Escape}');
    expect(within(dialog).queryByRole('textbox', { name: 'Description' })).not.toBeInTheDocument();
  });

  it('keeps an unsaved title draft and the version it was started on when the width crosses a breakpoint', async () => {
    const resize = liveWidth(1180);
    const tasks = [wireTask(1, { version: 3 })];
    serve([1], tasks);
    const matches: (string | null)[] = [];
    server.use(http.patch('*/api/v1/tasks/:id', ({ request }) => {
      matches.push(request.headers.get('If-Match'));
      return HttpResponse.json(toProblem({ code: 'precondition_failed', message: 'Task version has changed' }, { instance: '/api/test', requestId: 'r' }), { status: 412, headers: { 'content-type': 'application/problem+json' } });
    }));
    const { queryClient } = await renderHost('/app/tasks?task=INB-1');
    const drawer = await screen.findByRole('dialog', { name: 'Task INB-1' });
    const title = await within(drawer).findByDisplayValue('Task 1');
    await userEvent.clear(title);
    await userEvent.type(title, 'Half a title');
    tasks[0] = wireTask(1, { version: 4, title: 'Renamed elsewhere' });
    await act(() => queryClient.refetchQueries(actions.task('INB-1')));

    await resize(820);
    const dialog = await screen.findByRole('dialog', { name: 'Task INB-1' });
    expect(dialog).toHaveClass('MuiDialog-paperFullScreen');
    const moved = within(dialog).getByRole('textbox', { name: 'Task title' });
    expect(moved).toHaveFocus();
    expect(moved).toHaveValue('Half a title');

    await userEvent.keyboard('{Enter}');
    await waitFor(() => expect(matches).toEqual(['"3"']));
  });

  it('closes the overlay drawer on Escape from inside the panel', async () => {
    setWidth(1000);
    serve([1], [wireTask(1)]);
    const { router } = await renderHost('/app/tasks?task=INB-1');
    const drawer = await screen.findByRole('dialog', { name: 'Task INB-1' });
    await userEvent.click(await within(drawer).findByRole('tab', { name: 'History' }));
    await userEvent.keyboard('{Escape}');
    await waitFor(() => expect(router.state.location.search).toEqual({}));
  });

  it('keeps the overlay drawer open when Escape only ends an IME composition', async () => {
    setWidth(1000);
    serve([1], [wireTask(1)]);
    const { router } = await renderHost('/app/tasks?task=INB-1');
    const drawer = await screen.findByRole('dialog', { name: 'Task INB-1' });
    const field = await within(drawer).findByRole('textbox', { name: 'New comment' });
    act(() => {
      field.dispatchEvent(imeEscape(true));
      field.dispatchEvent(imeEscape(false));
    });
    expect(router.state.location.search).toEqual({ task: 'INB-1' });
    expect(screen.getByRole('dialog', { name: 'Task INB-1' })).toBeInTheDocument();
  });

  it.each([1000, 600])('keeps the overlay open at %i when an IME composition ends on an Escape that reports keyCode 27 (#35)', async (width) => {
    setWidth(width);
    serve([1], [wireTask(1)]);
    const { router } = await renderHost('/app/tasks?task=INB-1');
    const panel = await screen.findByRole('dialog', { name: 'Task INB-1' });
    const field = await within(panel).findByRole('textbox', { name: 'New comment' });
    const seen = vi.fn();
    window.addEventListener('keydown', seen);
    act(() => {
      field.dispatchEvent(imeEscape(true, 27));
    });
    window.removeEventListener('keydown', seen);
    expect(seen).not.toHaveBeenCalled();
    expect(router.state.location.search).toEqual({ task: 'INB-1' });
    expect(screen.getByRole('dialog', { name: 'Task INB-1' })).toBeInTheDocument();
  });

  it.each([
    ['Task title', 'Task 1 漢字', async (panel: HTMLElement) => within(panel).findByRole('textbox', { name: 'Task title' })],
    ['Description', ' 漢字', async (panel: HTMLElement) => {
      await userEvent.click(await within(panel).findByRole('button', { name: 'Add a description…' }));
      return within(panel).findByRole('textbox', { name: 'Description' });
    }],
  ])('keeps the %s draft and the overlay when an IME composition ends on an Escape that reports keyCode 27 (#35)', async (_name, draft, open) => {
    setWidth(1000);
    serve([1], [wireTask(1, { description: '' })]);
    const { router } = await renderHost('/app/tasks?task=INB-1');
    const panel = await screen.findByRole('dialog', { name: 'Task INB-1' });
    const field = await open(panel);
    await userEvent.click(field);
    await userEvent.keyboard('{End} 漢字');
    const seen = vi.fn();
    window.addEventListener('keydown', seen);
    act(() => {
      field.dispatchEvent(imeEscape(true, 27));
    });
    window.removeEventListener('keydown', seen);
    expect(seen).not.toHaveBeenCalled();
    expect(field).toBeInTheDocument();
    expect(field).toHaveFocus();
    expect(field).toHaveValue(draft);
    expect(router.state.location.search).toEqual({ task: 'INB-1' });
  });

  it('opens full screen under 900 from the URL and closes from its button', async () => {
    serve([1], [wireTask(1)]);
    setWidth(600);
    const { router } = await renderHost('/app/tasks?task=INB-1');
    const dialog = await screen.findByRole('dialog', { name: 'Task INB-1' });
    expect(dialog).toHaveClass('MuiDialog-paperFullScreen');
    expect(await within(dialog).findByDisplayValue('Task 1')).toBeInTheDocument();
    await userEvent.click(within(dialog).getByRole('button', { name: 'Close task details' }));
    await waitFor(() => expect(router.state.location.search).toEqual({}));
  });

  it('merges comments, history and the task\'s work logs into one oldest-first timeline', async () => {
    setWidth(1440);
    const task = wireTask(1);
    const thread = workLogToWire(workLog('018f1234-5678-7000-8000-000000000301', '2026-07-02T09:00:00.000Z', {
      threadUrl: 'https://chat.example.test/thread/1', title: 'Plan the kickoff', summary: 'Drafted the agenda', state: 'active',
    }));
    serve([1], [task], [comment('cmt_01kc000000e008000000000009', 'Kickoff **notes**', '2026-07-03T12:00:00.000Z', OTHER)], [thread]);
    await renderHost('/app/tasks?task=INB-1');
    const timeline = await screen.findByRole('tabpanel', { name: 'All' });
    await within(timeline).findByText('notes');
    await within(timeline).findByText('Changed priority');
    const kinds = within(timeline).getAllByRole('listitem').map((item) => item.getAttribute('data-kind'));
    expect(kinds).toEqual(['worklog', 'comment', 'audit']);
    const card = within(timeline).getByRole('listitem', { name: 'Agent session' });
    expect(card).not.toHaveAttribute('data-sample');
    expect(within(card).getByText('Claude Code')).toBeInTheDocument();
    expect(within(card).getByText('Active')).toBeInTheDocument();
    expect(within(card).getByText('elitedesk')).toBeInTheDocument();
    expect(within(card).getByText('Plan the kickoff')).toBeInTheDocument();
    expect(within(card).getByText('Drafted the agenda')).toBeInTheDocument();
    const link = within(card).getByRole('link', { name: 'Open thread' });
    expect(link).toHaveAttribute('href', 'https://chat.example.test/thread/1');
    expect(link).toHaveAttribute('target', '_blank');
    expect(link).toHaveAttribute('rel', 'noopener noreferrer');
    expect(within(timeline).queryByRole('button', { name: 'Edit' })).not.toBeInTheDocument();

    await userEvent.click(screen.getByRole('tab', { name: 'History' }));
    const history = screen.getByRole('tabpanel', { name: 'History' });
    expect(within(history).getAllByRole('listitem').map((item) => item.getAttribute('data-kind'))).toEqual(['worklog', 'audit']);
    await userEvent.click(within(history).getByRole('button', { name: 'Show' }));
    expect(within(history).getByText(/priority: 4 → 2/u)).toBeInTheDocument();
  });

  it('copies a resume command or a non-web link instead of linking or running it', async () => {
    setWidth(1440);
    const writeText = vi.fn(() => Promise.resolve());
    vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText } });
    const terminal = workLogToWire(workLog('018f1234-5678-7000-8000-000000000302', '2026-07-02T09:00:00.000Z'));
    const opaque = { ...workLogToWire(workLog('018f1234-5678-7000-8000-000000000303', '2026-07-02T10:00:00.000Z')), open: { kind: 'url' as const, url: 'javascript:alert(1)' } };
    serve([1], [wireTask(1)], [], [terminal, opaque]);
    await renderHost('/app/tasks?task=INB-1');
    const timeline = await screen.findByRole('tabpanel', { name: 'All' });
    const [first, second] = await within(timeline).findAllByRole('listitem', { name: 'Agent session' });
    if (first === undefined || second === undefined) throw new Error('missing work log cards');
    expect(within(timeline).queryByRole('link')).not.toBeInTheDocument();
    await userEvent.click(within(first).getByRole('button', { name: 'Copy resume command' }));
    expect(writeText).toHaveBeenLastCalledWith('cd /work/taskoid && claude --resume session-1');
    expect(await within(first).findByText('Copied')).toBeInTheDocument();
    await userEvent.click(within(second).getByRole('button', { name: 'Copy link' }));
    expect(writeText).toHaveBeenLastCalledWith('javascript:alert(1)');
  });

  it('confirms a copy only once the clipboard accepted it', async () => {
    setWidth(1440);
    const writeText = vi.fn(() => Promise.reject(new Error('denied')));
    vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText } });
    serve([1], [wireTask(1)], [], [workLogToWire(workLog('018f1234-5678-7000-8000-000000000302', '2026-07-02T09:00:00.000Z'))]);
    await renderHost('/app/tasks?task=INB-1');
    const timeline = await screen.findByRole('tabpanel', { name: 'All' });
    const card = await within(timeline).findByRole('listitem', { name: 'Agent session' });
    await userEvent.click(within(card).getByRole('button', { name: 'Copy resume command' }));
    await waitFor(() => expect(writeText).toHaveBeenCalledTimes(1));
    await act(() => Promise.resolve());
    expect(within(card).queryByText('Copied')).not.toBeInTheDocument();
  });

  it('sends a comment with an idempotency key on Enter and shows it once the server has it', async () => {
    setWidth(1440);
    const posted = serve([1], [wireTask(1)]);
    await renderHost('/app/tasks?task=INB-1');
    const field = await screen.findByRole('textbox', { name: 'New comment' });
    await userEvent.type(field, 'Posted note{Enter}');
    expect(field).toHaveValue('');
    await waitFor(() => expect(posted).toHaveLength(1));
    expect(posted[0]?.body).toEqual({ body: 'Posted note' });
    expect(posted[0]?.key).toMatch(/^[0-9a-f-]{36}$/u);
    const timeline = screen.getByRole('tabpanel', { name: 'All' });
    await waitFor(() => expect(within(timeline).getAllByText('Posted note')).toHaveLength(1));
    expect(within(timeline).queryByText('Sending…')).not.toBeInTheDocument();
  });

  it('keeps a failed comment with a retry that reuses its idempotency key', async () => {
    setWidth(1440);
    serve([1], [wireTask(1)]);
    const keys: (string | null)[] = [];
    server.use(http.post('*/api/v1/tasks/:id/comments', ({ request }) => {
      keys.push(request.headers.get('Idempotency-Key'));
      return HttpResponse.json(toProblem({ code: 'internal', message: 'down' }, { instance: '/api/test', requestId: 'r' }), { status: 500, headers: { 'content-type': 'application/problem+json' } });
    }));
    await renderHost('/app/tasks?task=INB-1');
    await userEvent.type(await screen.findByRole('textbox', { name: 'New comment' }), 'Lost note{Enter}');
    expect(await screen.findByText('Not sent.')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Retry' }));
    await waitFor(() => expect(keys).toHaveLength(2));
    expect(keys[1]).toBe(keys[0]);
    await screen.findByText('Not sent.');
    await userEvent.click(screen.getByRole('button', { name: 'Discard' }));
    expect(screen.queryByText('Lost note')).not.toBeInTheDocument();
  });

  it('shows another account neither the draft nor the unsent comment left by the previous one', async () => {
    setWidth(1440);
    serve([1], [wireTask(1)]);
    server.use(http.post('*/api/v1/tasks/:id/comments', () =>
      HttpResponse.json(toProblem({ code: 'internal', message: 'down' }, { instance: '/api/test', requestId: 'r' }), { status: 500, headers: { 'content-type': 'application/problem+json' } })));
    const { changeAccess } = await renderHost('/app/tasks?task=INB-1', [], { session: 'userA:acme' });
    const field = await screen.findByRole('textbox', { name: 'New comment' });
    await userEvent.type(field, 'Private note{Enter}');
    expect(await screen.findByText('Not sent.')).toBeInTheDocument();
    await userEvent.type(field, 'Half a thought');

    changeAccess({ session: 'userB:acme' });
    expect(await screen.findByRole('textbox', { name: 'New comment' })).toHaveValue('');
    expect(screen.queryByText('Private note')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Retry' })).not.toBeInTheDocument();
  });

  it('shows a new sign-in to the same account neither the draft nor the unsent comment left before signing out', async () => {
    setWidth(1440);
    serve([1], [wireTask(1)]);
    server.use(http.post('*/api/v1/tasks/:id/comments', () =>
      HttpResponse.json(toProblem({ code: 'internal', message: 'down' }, { instance: '/api/test', requestId: 'r' }), { status: 500, headers: { 'content-type': 'application/problem+json' } })));
    const { changeAccess } = await renderHost('/app/tasks?task=INB-1', [], { session: 'userA:acme' });
    const field = await screen.findByRole('textbox', { name: 'New comment' });
    await userEvent.type(field, 'Private note{Enter}');
    expect(await screen.findByText('Not sent.')).toBeInTheDocument();
    await userEvent.type(field, 'Half a thought');

    act(() => endInspectorSession());
    changeAccess({ signedIn: false });
    expect(await screen.findByText('Signed out')).toBeInTheDocument();
    changeAccess({ signedIn: true });
    expect(await screen.findByRole('textbox', { name: 'New comment' })).toHaveValue('');
    expect(screen.queryByText('Private note')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Retry' })).not.toBeInTheDocument();
  });

  it('keeps the draft and the unsent comment across Back to the login page and Forward again while still signed in (#35)', async () => {
    setWidth(1440);
    serve([1], [wireTask(1)]);
    server.use(http.post('*/api/v1/tasks/:id/comments', () =>
      HttpResponse.json(toProblem({ code: 'internal', message: 'down' }, { instance: '/api/test', requestId: 'r' }), { status: 500, headers: { 'content-type': 'application/problem+json' } })));
    const { router } = await renderHost(['/login', '/app/tasks?task=INB-1'], [], { session: 'userA:acme' });
    const field = await screen.findByRole('textbox', { name: 'New comment' });
    await userEvent.type(field, 'Private note{Enter}');
    expect(await screen.findByText('Not sent.')).toBeInTheDocument();
    await userEvent.type(field, 'Half a thought');

    act(() => router.history.back());
    expect(await screen.findByText('Sign in')).toBeInTheDocument();
    act(() => router.history.forward());
    expect(await screen.findByRole('textbox', { name: 'New comment' })).toHaveValue('Half a thought');
    expect(screen.getByText('Private note')).toBeInTheDocument();
    expect(screen.getByText('Not sent.')).toBeInTheDocument();
  });

  it('sends a title edit with If-Match and, on 412, shows the server value with a way to apply the change again', async () => {
    setWidth(1440);
    const tasks = [wireTask(1, { version: 3 })];
    serve([1], tasks);
    const matches: (string | null)[] = [];
    server.use(http.patch('*/api/v1/tasks/:id', async ({ request }) => {
      matches.push(request.headers.get('If-Match'));
      if (matches.length === 1) {
        tasks[0] = wireTask(1, { version: 4, title: 'Renamed elsewhere' });
        return HttpResponse.json(toProblem({ code: 'precondition_failed', message: 'Task version has changed' }, { instance: '/api/test', requestId: 'r' }), { status: 412, headers: { 'content-type': 'application/problem+json' } });
      }
      const input = await request.json();
      const title = typeof input === 'object' && input !== null && 'title' in input && typeof input.title === 'string' ? input.title : 'Task 1';
      tasks[0] = wireTask(1, { version: 5, title });
      return HttpResponse.json({ ok: true, data: { task: plainTask(1, { version: 5, title }) } });
    }));
    await renderHost('/app/tasks?task=INB-1');
    const title = await screen.findByDisplayValue('Task 1');
    await userEvent.clear(title);
    await userEvent.type(title, 'My title{Enter}');

    expect(await screen.findByText('This task changed elsewhere, so the latest version is shown and your change was not saved.')).toBeInTheDocument();
    expect(await screen.findByDisplayValue('Renamed elsewhere')).toBeInTheDocument();
    expect(matches[0]).toBe('"3"');

    await userEvent.click(screen.getByRole('button', { name: 'Apply my change again' }));
    await waitFor(() => expect(matches).toHaveLength(2));
    expect(matches[1]).toBe('"4"');
    expect(await screen.findByDisplayValue('My title')).toBeInTheDocument();
  });

  it('asks a member for no history and says who can see it', async () => {
    setWidth(1440);
    serve([1], [wireTask(1)], [comment('cmt_01kc000000e008000000000009', 'Visible note', '2026-07-03T12:00:00.000Z', OTHER)]);
    let auditReads = 0;
    server.use(http.get('*/api/v1/audit', () => {
      auditReads += 1;
      return HttpResponse.json({ ok: true, data: { items: [], nextCursor: null } });
    }));
    await renderHost('/app/tasks?task=INB-1', [], { canReadAudit: false });
    const timeline = await screen.findByRole('tabpanel', { name: 'All' });
    await within(timeline).findByText('Visible note');
    expect(screen.getByText('Change history is visible to owners and admins.')).toBeInTheDocument();
    expect(screen.queryByText('Changed priority')).not.toBeInTheDocument();
    expect(auditReads).toBe(0);
  });

  it('says history is partial when the log is longer than one read and reads on when asked', async () => {
    setWidth(1440);
    serve([1], [wireTask(1)]);
    const cursors: (string | null)[] = [];
    server.use(http.get('*/api/v1/audit', ({ request }) => {
      const cursor = new URL(request.url).searchParams.get('cursor');
      cursors.push(cursor);
      const seq = cursor === null ? 1 : parseInt(cursor.slice(4), 36) + 1;
      const id = `aud_01kc000000e0080000000000${String(seq).padStart(2, '0')}`;
      const item = seq <= 10
        ? { ...auditEvent('prj_01kc000000e008000000000001'), id, seq: String(seq), entityType: 'project' }
        : { ...auditEvent(wireTask(1).id), id, seq: String(seq) };
      return HttpResponse.json({ ok: true, data: { items: [item], nextCursor: seq <= 10 ? `seq_${seq.toString(36)}` : null } });
    }));
    await renderHost('/app/tasks?task=INB-1');
    expect(await screen.findByText(/History is partial/u)).toBeInTheDocument();
    expect(cursors).toHaveLength(10);
    expect(screen.queryByText('Changed priority')).not.toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', { name: 'Read more history' }));
    const timeline = await screen.findByRole('tabpanel', { name: 'All' });
    expect(await within(timeline).findByText('Changed priority')).toBeInTheDocument();
    expect(cursors.slice(10)).toEqual([`seq_${(10).toString(36)}`]);
    expect(screen.queryByText(/History is partial/u)).not.toBeInTheDocument();
  });

  it('hides history already loaded once the viewer loses the admin role', async () => {
    setWidth(1440);
    serve([1], [wireTask(1)]);
    const { changeAccess } = await renderHost('/app/tasks?task=INB-1');
    const timeline = await screen.findByRole('tabpanel', { name: 'All' });
    expect(await within(timeline).findByText('Changed priority')).toBeInTheDocument();

    changeAccess({ canReadAudit: false });
    expect(screen.getByText('Change history is visible to owners and admins.')).toBeInTheDocument();
    expect(within(timeline).queryByText('Changed priority')).not.toBeInTheDocument();
  });

  it('hides a failed history read once the viewer loses the admin role', async () => {
    setWidth(1440);
    serve([1], [wireTask(1)]);
    server.use(http.get('*/api/v1/audit', () => HttpResponse.json(toProblem({ code: 'internal', message: 'down' }, { instance: '/api/test', requestId: 'r' }), { status: 500, headers: { 'content-type': 'application/problem+json' } })));
    const { changeAccess } = await renderHost('/app/tasks?task=INB-1');
    expect(await screen.findByRole('alert')).toBeInTheDocument();

    changeAccess({ canReadAudit: false });
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('shows history loading and then a failed history read as an error', async () => {
    setWidth(1440);
    serve([1], [wireTask(1)]);
    let fail = (): void => undefined;
    const held = new Promise<void>((resolve) => {
      fail = resolve;
    });
    server.use(http.get('*/api/v1/audit', async () => {
      await held;
      return HttpResponse.json(toProblem({ code: 'forbidden', message: 'no' }, { instance: '/api/test', requestId: 'r' }), { status: 403, headers: { 'content-type': 'application/problem+json' } });
    }));
    await renderHost('/app/tasks?task=INB-1');
    expect(await screen.findByText('Loading history…')).toBeInTheDocument();
    fail();
    expect(await screen.findByRole('alert')).toBeInTheDocument();
    expect(screen.queryByText('Loading history…')).not.toBeInTheDocument();
  });

  it('waits for work logs before saying there is no activity and never says so beside their error', async () => {
    setWidth(1440);
    serve([1], [wireTask(1)]);
    let fail = (): void => undefined;
    const held = new Promise<void>((resolve) => {
      fail = resolve;
    });
    server.use(http.get('*/api/v1/worklogs', async () => {
      await held;
      return HttpResponse.json(toProblem({ code: 'unavailable', message: 'down' }, { instance: '/api/test', requestId: 'r' }), { status: 503, headers: { 'content-type': 'application/problem+json' } });
    }));
    await renderHost('/app/tasks?task=INB-1');
    expect(await screen.findByText('Loading history…')).toBeInTheDocument();
    expect(screen.queryByText('Nothing here yet.')).not.toBeInTheDocument();
    fail();
    expect(await screen.findByRole('alert')).toBeInTheDocument();
    expect(screen.queryByText('Loading history…')).not.toBeInTheDocument();
    expect(screen.queryByText('Nothing here yet.')).not.toBeInTheDocument();
  });

  it('edits a comment against the version seen when editing started and shows the newer text on 412', async () => {
    setWidth(1440);
    const original = comment('cmt_01kc000000e008000000000009', 'Original note', '2026-07-03T12:00:00.000Z');
    const comments = [original];
    serve([1], [wireTask(1)], comments);
    const matches: (string | null)[] = [];
    server.use(http.patch('*/api/v1/comments/:id', async ({ request }) => {
      matches.push(request.headers.get('If-Match'));
      const current = comments[0] ?? original;
      if (request.headers.get('If-Match') !== `"${current.version}"`) {
        return HttpResponse.json(
          toProblem({ code: 'precondition_failed', message: 'Comment version has changed', details: { current } }, { instance: '/api/test', requestId: 'r' }),
          { status: 412, headers: { 'content-type': 'application/problem+json' } },
        );
      }
      const input = await request.json();
      const body = typeof input === 'object' && input !== null && 'body' in input && typeof input.body === 'string' ? input.body : '';
      comments[0] = { ...current, body, version: current.version + 1 };
      return HttpResponse.json({ ok: true, data: { comment: comments[0] } });
    }));
    await renderHost('/app/tasks?task=INB-1');
    const item = await screen.findByRole('listitem', { name: 'Mira Owner' });
    await userEvent.click(within(item).getByRole('button', { name: 'Edit' }));

    comments[0] = { ...original, body: 'Changed elsewhere', version: 2 };
    await userEvent.type(screen.getByRole('textbox', { name: 'New comment' }), 'Nudge{Enter}');
    await waitFor(() => expect(comments).toHaveLength(2));

    const editor = within(item).getByRole('textbox', { name: 'Edit' });
    await userEvent.clear(editor);
    await userEvent.type(editor, 'Mine');
    await userEvent.click(within(item).getByRole('button', { name: 'Save' }));
    expect(await within(item).findByText('This comment changed elsewhere. Its latest text is below; save again to replace it.')).toBeInTheDocument();
    expect(within(item).getByText('Changed elsewhere')).toBeInTheDocument();
    expect(matches).toEqual(['"1"']);

    await userEvent.click(within(item).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(matches).toEqual(['"1"', '"2"']));
    expect(await within(item).findByText('Mine')).toBeInTheDocument();
  });

  it('deletes a comment against the version seen when the confirmation opened', async () => {
    setWidth(1440);
    const original = comment('cmt_01kc000000e008000000000009', 'Original note', '2026-07-03T12:00:00.000Z');
    const comments = [original];
    serve([1], [wireTask(1)], comments);
    const matches: (string | null)[] = [];
    server.use(http.delete('*/api/v1/comments/:id', ({ request }) => {
      matches.push(request.headers.get('If-Match'));
      const current = comments[0] ?? original;
      return HttpResponse.json(
        toProblem({ code: 'precondition_failed', message: 'Comment version has changed', details: { current } }, { instance: '/api/test', requestId: 'r' }),
        { status: 412, headers: { 'content-type': 'application/problem+json' } },
      );
    }));
    await renderHost('/app/tasks?task=INB-1');
    const item = await screen.findByRole('listitem', { name: 'Mira Owner' });
    await userEvent.click(within(item).getByRole('button', { name: 'Delete' }));
    comments[0] = { ...original, body: 'Rewritten elsewhere', version: 2 };
    await userEvent.type(screen.getByRole('textbox', { name: 'New comment' }), 'Nudge{Enter}');
    await waitFor(() => expect(comments).toHaveLength(2));

    await userEvent.click(within(within(item).getByRole('group', { name: 'Delete this comment?' })).getByRole('button', { name: 'Delete' }));
    expect(await within(item).findByText('This comment changed elsewhere. Its latest text is below; delete again to remove it.')).toBeInTheDocument();
    expect(matches).toEqual(['"1"']);
    await userEvent.click(within(within(item).getByRole('group', { name: 'Delete this comment?' })).getByRole('button', { name: 'Delete' }));
    await waitFor(() => expect(matches).toEqual(['"1"', '"2"']));
  });
  it('shows the server task from a 412 at once, before the detail refetch answers', async () => {
    setWidth(1440);
    const tasks = [wireTask(1, { version: 3 })];
    serve([1], tasks);
    const held = gate();
    let detailReads = 0;
    server.use(
      http.get('*/api/v1/tasks/:id', async () => {
        detailReads += 1;
        if (detailReads > 1) await held.opened;
        return HttpResponse.json({ ok: true, data: { task: tasks[0], labels: [], relations: [] } });
      }),
      http.patch('*/api/v1/tasks/:id', () => {
        tasks[0] = wireTask(1, { version: 4, title: 'Renamed elsewhere' });
        return taskConflict(plainTask(1, { version: 4, title: 'Renamed elsewhere' }));
      }),
    );
    await renderHost('/app/tasks?task=INB-1');
    const title = await screen.findByDisplayValue('Task 1');
    await userEvent.clear(title);
    await userEvent.type(title, 'My title{Enter}');

    expect(await screen.findByDisplayValue('Renamed elsewhere')).toBeInTheDocument();
    expect(detailReads).toBe(2);
    held.open();
  });

  it('reads history again after a write when a read that started before it was still in flight', async () => {
    setWidth(1440);
    const tasks = [wireTask(1)];
    serve([1], tasks);
    const held = gate();
    const log: unknown[] = [];
    let auditReads = 0;
    let patched = 0;
    server.use(
      http.get('*/api/v1/audit', async () => {
        auditReads += 1;
        const snapshot = [...log];
        if (auditReads === 1) await held.opened;
        return HttpResponse.json({ ok: true, data: { items: snapshot, nextCursor: null } });
      }),
      http.patch('*/api/v1/tasks/:id', () => {
        patched += 1;
        log.push({ ...auditEvent(tasks[0]?.id ?? ''), changes: [{ field: 'title', before: 'Task 1', after: 'New title' }] });
        tasks[0] = wireTask(1, { version: 2, title: 'New title' });
        return HttpResponse.json({ ok: true, data: { task: plainTask(1, { version: 2, title: 'New title' }) } });
      }),
    );
    await renderHost('/app/tasks?task=INB-1');
    const title = await screen.findByDisplayValue('Task 1');
    await waitFor(() => expect(auditReads).toBe(1));
    await userEvent.clear(title);
    await userEvent.type(title, 'New title{Enter}');
    await waitFor(() => expect(patched).toBe(1));
    expect(await screen.findByDisplayValue('New title')).toBeInTheDocument();

    held.open();
    const timeline = await screen.findByRole('tabpanel', { name: 'All' });
    expect(await within(timeline).findByText('Changed title')).toBeInTheDocument();
    expect(auditReads).toBe(2);
  });

  it('reads history again on reopening when the inspector closed while a read older than the write was still in flight', async () => {
    setWidth(1440);
    const tasks = [wireTask(1)];
    serve([1], tasks);
    const readHeld = gate();
    const patchHeld = gate();
    const log: unknown[] = [];
    let auditReads = 0;
    let patched = 0;
    server.use(
      http.get('*/api/v1/audit', async () => {
        auditReads += 1;
        const snapshot = [...log];
        if (auditReads === 1) await readHeld.opened;
        return HttpResponse.json({ ok: true, data: { items: snapshot, nextCursor: null } });
      }),
      http.patch('*/api/v1/tasks/:id', async () => {
        await patchHeld.opened;
        patched += 1;
        log.push({ ...auditEvent(tasks[0]?.id ?? ''), changes: [{ field: 'title', before: 'Task 1', after: 'New title' }] });
        tasks[0] = wireTask(1, { version: 2, title: 'New title' });
        return HttpResponse.json({ ok: true, data: { task: plainTask(1, { version: 2, title: 'New title' }) } });
      }),
    );
    const { router, queryClient } = await renderHost('/app/tasks', ['INB-1']);
    queryClient.setQueryDefaults(auditScopes.all(), { staleTime: 30_000 });
    const feed = () => queryClient.getQueryState(auditScopes.taskFeed());
    await userEvent.click(await screen.findByRole('button', { name: 'Open INB-1' }));
    const title = await screen.findByDisplayValue('Task 1');
    await waitFor(() => expect(auditReads).toBe(1));
    await userEvent.clear(title);
    await userEvent.type(title, 'New title{Enter}');
    await userEvent.click(screen.getByRole('button', { name: 'Close task details' }));
    await waitFor(() => expect(router.state.location.search).toEqual({}));

    patchHeld.open();
    await waitFor(() => expect(patched).toBe(1));
    await waitFor(() => expect(feed()?.isInvalidated).toBe(true));
    readHeld.open();
    await waitFor(() => expect(feed()?.fetchStatus).toBe('idle'));

    await userEvent.click(screen.getByRole('button', { name: 'Open INB-1' }));
    const timeline = await screen.findByRole('tabpanel', { name: 'All' });
    expect(await within(timeline).findByText('Changed title')).toBeInTheDocument();
    expect(auditReads).toBe(2);
  });

  it('keeps a newer cached task shown when a 412 answers with an older current version', async () => {
    setWidth(1440);
    const tasks = [wireTask(1)];
    serve([1], tasks);
    const patchHeld = gate();
    const detailHeld = gate();
    let holdDetail = false;
    const matches: (string | null)[] = [];
    server.use(
      http.get('*/api/v1/tasks/:id', async () => {
        const task = tasks[0];
        if (holdDetail) await detailHeld.opened;
        return HttpResponse.json({ ok: true, data: { task, labels: [], relations: [] } });
      }),
      http.patch('*/api/v1/tasks/:id', async ({ request }) => {
        matches.push(request.headers.get('If-Match'));
        if (matches.length > 1) return HttpResponse.json({ ok: true, data: { task: plainTask(1, { version: 4, title: 'My title' }) } });
        await patchHeld.opened;
        return taskConflict(plainTask(1, { version: 2, title: 'Second' }));
      }),
    );
    const { queryClient } = await renderHost('/app/tasks?task=INB-1');
    const title = await screen.findByDisplayValue('Task 1');
    await userEvent.clear(title);
    await userEvent.type(title, 'My title{Enter}');
    await waitFor(() => expect(matches).toHaveLength(1));

    tasks[0] = wireTask(1, { version: 3, title: 'Third' });
    await act(() => queryClient.invalidateQueries({ queryKey: ['tasks', 'detail'] }));
    holdDetail = true;
    patchHeld.open();

    expect(await screen.findByText('This task changed elsewhere, so the latest version is shown and your change was not saved.')).toBeInTheDocument();
    expect(await screen.findByDisplayValue('Third')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Apply my change again' }));
    await waitFor(() => expect(matches).toHaveLength(2));
    expect(matches[1]).toBe('"3"');
    detailHeld.open();
  });

  it('drops the pending overlay once the detail refetch lands, even while history never answers', async () => {
    setWidth(1440);
    const tasks = [wireTask(1)];
    serve([1], tasks);
    const held = gate();
    let auditReads = 0;
    server.use(
      http.get('*/api/v1/audit', async () => {
        auditReads += 1;
        if (auditReads > 1) await held.opened;
        return HttpResponse.json({ ok: true, data: { items: [], nextCursor: null } });
      }),
      http.patch('*/api/v1/tasks/:id', () => {
        tasks[0] = wireTask(1, { version: 2, title: 'Trimmed by server' });
        return HttpResponse.json({ ok: true, data: { task: plainTask(1, { version: 2, title: 'Trimmed by server' }) } });
      }),
    );
    await renderHost('/app/tasks?task=INB-1');
    const title = await screen.findByDisplayValue('Task 1');
    await userEvent.clear(title);
    await userEvent.type(title, 'typed title{Enter}');

    expect(await screen.findByDisplayValue('Trimmed by server')).toBeInTheDocument();
    expect(auditReads).toBeGreaterThan(1);
    held.open();
  });

  it('completes a subtask optimistically with If-Match and recovers from a 412 by applying the change again', async () => {
    setWidth(1440);
    const parent = wireTask(1);
    const parentId = '018f1234-5678-7000-8000-000000000101';
    const board = [plainTask(2, { parentId, version: 2 }), plainTask(3, { parentId, statusCategory: 'completed' })];
    serve([1], [parent]);
    const held = gate();
    const matches: (string | null)[] = [];
    server.use(
      http.get('*/api/v1/tasks', () => HttpResponse.json({ ok: true, data: { items: board, nextCursor: null } })),
      http.post('*/api/v1/tasks/:id/complete', async ({ request }) => {
        matches.push(request.headers.get('If-Match'));
        if (matches.length === 1) {
          await held.opened;
          board[0] = plainTask(2, { parentId, version: 3 });
          return taskConflict(board[0]);
        }
        board[0] = plainTask(2, { parentId, version: 4, statusCategory: 'completed' });
        return HttpResponse.json({ ok: true, data: { task: board[0] } });
      }),
    );
    await renderHost('/app/tasks?task=INB-1');
    const subtasks = await screen.findByRole('region', { name: 'Sub-tasks' });
    expect(await within(subtasks).findByText('1/2')).toBeInTheDocument();
    const checkbox = within(subtasks).getByRole('checkbox', { name: 'Complete Task 2' });
    await userEvent.click(checkbox);

    expect(checkbox).toBeChecked();
    expect(matches).toEqual(['"2"']);
    held.open();
    expect(await within(subtasks).findByText('This task changed elsewhere, so the latest version is shown and your change was not saved.')).toBeInTheDocument();
    expect(within(subtasks).getByRole('checkbox', { name: 'Complete Task 2' })).not.toBeChecked();

    await userEvent.click(within(subtasks).getByRole('button', { name: 'Apply my change again' }));
    await waitFor(() => expect(matches).toEqual(['"2"', '"3"']));
    expect(await within(subtasks).findByText('2/2')).toBeInTheDocument();
  });

  it('flashes a sub-task changed live and shows the agent pulse after its title', async () => {
    setWidth(1440);
    const parentId = '018f1234-5678-7000-8000-000000000101';
    const watched = plainTask(2, { parentId });
    serve([1], [wireTask(1)]);
    server.use(http.get('*/api/v1/tasks', () => HttpResponse.json({ ok: true, data: { items: [watched, plainTask(3, { parentId })], nextCursor: null } })));
    const presence = fakePresence();
    presence.touched.set(watched.id, 1);
    presence.agents.add(watched.id);
    await renderHost('/app/tasks?task=INB-1', [], { presence: presence.value });

    const subtasks = await screen.findByRole('region', { name: 'Sub-tasks' });
    const row = (await within(subtasks).findByRole('button', { name: 'Task 2' })).closest('li');
    expect(row?.querySelector('[data-live-flash]')).not.toBeNull();
    expect(row?.querySelector('[data-agent-pulse]')?.parentElement?.previousElementSibling?.textContent).toBe('Task 2');
    expect(within(subtasks).getByRole('button', { name: 'Task 3' }).closest('li')?.querySelector('[data-live-flash]')).toBeNull();
  });

  it('shows a cancelled task as a read-only mark instead of a checkbox', async () => {
    setWidth(1440);
    serve([1], [wireTask(1, { statusCategory: 'cancelled', cancelledAt: '2026-07-04T00:00:00.000Z' })]);
    await renderHost('/app/tasks?task=INB-1');
    expect(await screen.findByRole('img', { name: /cancelled$/u })).toBeInTheDocument();
    expect(screen.queryByRole('checkbox', { name: 'Complete Task 1' })).not.toBeInTheDocument();
  });
  it('shows a subtask epic as inherited from its parent, with no epic picker', async () => {
    setWidth(1440);
    serve([1, 2], [wireTask(1), wireTask(2, { parentId: '018f1234-5678-7000-8000-000000000101' })]);
    const { router } = await renderHost('/app/tasks?task=INB-1');
    const properties = await screen.findByLabelText('Properties');
    expect(within(properties).getByRole('button', { name: 'Epic' })).toBeInTheDocument();

    await router.navigate({ to: '/app/tasks', search: { task: 'INB-2' } });
    const subtask = await screen.findByLabelText('Properties');
    expect(await within(subtask).findByText('No epic · Set on the parent task')).toBeInTheDocument();
    expect(within(subtask).queryByRole('button', { name: 'Epic' })).not.toBeInTheDocument();
  });
  it.each([['Complete or reopen', 'complete', 'E'], ['Change status', 'status', 'S'], ['Set priority', 'priority', 'P'], ['Set the due date', 'due', 'D'], ['Delete the task', 'delete', 'Backspace']] as const)('offers %s in its actions menu with its key and runs it on the open task', async (name, id, key) => {
    setWidth(1440);
    serve([1], [wireTask(1)]);
    dispatched.length = 0;
    await renderHost('/app/tasks?task=INB-1');
    const panel = await screen.findByRole('complementary', { name: 'Task INB-1' });
    expect(await within(panel).findByDisplayValue('Task 1')).toBeInTheDocument();

    await userEvent.click(within(panel).getByRole('button', { name: 'Task actions' }));
    const item = await screen.findByRole('menuitem', { name: new RegExp(`^${name}`, 'u') });
    const caps = [...item.querySelectorAll('[data-kbd] kbd')].map((cap) => cap.querySelector('svg')?.getAttribute('aria-label') ?? cap.textContent);
    expect(caps).toEqual([key]);
    await userEvent.click(item);
    expect(dispatched).toEqual([{ id, targets: ['INB-1'] }]);
    await waitFor(() => expect(screen.queryByRole('menu')).not.toBeInTheDocument());
  });

  it('gives focus back to the row that opened it when Back closes the inspector', async () => {
    setWidth(1440);
    serve([1], [wireTask(1)]);
    const { router } = await renderHost('/app/tasks', ['INB-1']);
    const invoker = await screen.findByRole('button', { name: 'Open INB-1' });
    await userEvent.click(invoker);
    expect(await screen.findByDisplayValue('Task 1')).toBeInTheDocument();
    expect(invoker).not.toHaveFocus();

    router.history.back();
    await waitFor(() => expect(router.state.location.search).toEqual({}));
    await waitFor(() => expect(invoker).toHaveFocus());
  });

  it('shows a task that was deleted or hidden since it loaded as unavailable, not the cached copy', async () => {
    setWidth(1440);
    const tasks = [wireTask(1)];
    serve([1], tasks);
    server.use(http.patch('*/api/v1/tasks/:id', () => {
      tasks.length = 0;
      return HttpResponse.json(toProblem({ code: 'not_found', message: 'gone' }, { instance: '/api/test', requestId: 'r' }), { status: 404, headers: { 'content-type': 'application/problem+json' } });
    }));
    await renderHost('/app/tasks?task=INB-1');
    const title = await screen.findByDisplayValue('Task 1');
    await userEvent.clear(title);
    await userEvent.type(title, 'Late edit{Enter}');

    const panel = await screen.findByRole('complementary', { name: 'Task INB-1' });
    expect(await within(panel).findByText('Nothing here')).toBeInTheDocument();
    expect(within(panel).queryByDisplayValue('Late edit')).not.toBeInTheDocument();
    expect(within(panel).queryByDisplayValue('Task 1')).not.toBeInTheDocument();
  });

  it('opens on the activity tab named in the URL and then drops it from the URL', async () => {
    setWidth(1440);
    serve([1], [wireTask(1)]);
    const { router } = await renderHost('/app/tasks?task=INB-1&tab=history');
    expect(await screen.findByRole('tab', { name: 'History', selected: true })).toBeInTheDocument();
    await waitFor(() => expect(router.state.location.search).toEqual({ task: 'INB-1' }));
    await userEvent.click(screen.getByRole('tab', { name: 'Comments' }));
    expect(screen.getByRole('tab', { name: 'Comments', selected: true })).toBeInTheDocument();
  });

  it('sends an old comments page link to the inspector on its Comments tab, whatever the ref case', () => {
    expect(commentsPageRedirect('inb-7')).toEqual({ task: 'INB-7', tab: 'comments' });
    expect(inspectorSearchSchema.parse(commentsPageRedirect('inb-7'))).toEqual({ task: 'INB-7', tab: 'comments' });
  });
  it('settles two comments sent back to back each on its own answer, even when the second lands first', async () => {
    setWidth(1440);
    const comments: ReturnType<typeof comment>[] = [];
    serve([1], [wireTask(1)], comments);
    const held = gate();
    const bodies: string[] = [];
    server.use(http.post('*/api/v1/tasks/:id/comments', async ({ request }) => {
      const input = await request.json();
      const body = typeof input === 'object' && input !== null && 'body' in input && typeof input.body === 'string' ? input.body : '';
      bodies.push(body);
      if (body === 'First note') await held.opened;
      comments.push(comment(`cmt_01kc000000e00800000000001${comments.length + 1}`, body, `2026-07-05T00:00:0${comments.length + 1}.000Z`));
      return HttpResponse.json({ ok: true, data: { comment: comments.at(-1) } });
    }));
    await renderHost('/app/tasks?task=INB-1');
    const field = await screen.findByRole('textbox', { name: 'New comment' });
    await userEvent.type(field, 'First note{Enter}');
    await userEvent.type(field, 'Second note{Enter}');
    const timeline = screen.getByRole('tabpanel', { name: 'All' });
    await waitFor(() => expect(comments.map((entry) => entry.body)).toEqual(['Second note']));
    await waitFor(() => expect(within(timeline).getAllByText('Sending…')).toHaveLength(1));
    await waitFor(() => expect(within(timeline).getAllByText('Second note')).toHaveLength(1));

    held.open();
    await waitFor(() => expect(within(timeline).queryByText('Sending…')).not.toBeInTheDocument());
    expect(within(timeline).getAllByText('First note')).toHaveLength(1);
    expect(within(timeline).getAllByText('Second note')).toHaveLength(1);
  });

  it('offers edit and delete on my own comments only, to a member', async () => {
    setWidth(1440);
    const comments = [
      comment('cmt_01kc000000e008000000000021', 'My note', '2026-07-03T12:00:00.000Z'),
      comment('cmt_01kc000000e008000000000022', 'Their note', '2026-07-03T13:00:00.000Z', OTHER),
    ];
    serve([1], [wireTask(1)], comments);
    await renderHost('/app/tasks?task=INB-1');
    const itemOf = async (text: string) => {
      const item = (await screen.findByText(text)).closest('li');
      if (item === null) throw new Error(text);
      return item;
    };
    expect(within(await itemOf('My note')).getByRole('button', { name: 'Edit' })).toBeInTheDocument();
    expect(within(await itemOf('Their note')).queryByRole('button', { name: 'Edit' })).not.toBeInTheDocument();
    expect(within(await itemOf('Their note')).queryByRole('button', { name: 'Delete' })).not.toBeInTheDocument();
  });

  it('lets the owner edit and delete a comment someone else wrote', async () => {
    setWidth(1440);
    serve([1], [wireTask(1)], [comment('cmt_01kc000000e008000000000022', 'Their note', '2026-07-03T13:00:00.000Z', OTHER)]);
    await renderHost('/app/tasks?task=INB-1', [], { isOwner: true });
    const item = (await screen.findByText('Their note')).closest('li');
    if (item === null) throw new Error('Their note');
    expect(within(item).getByRole('button', { name: 'Edit' })).toBeInTheDocument();
    expect(within(item).getByRole('button', { name: 'Delete' })).toBeInTheDocument();
  });
});
