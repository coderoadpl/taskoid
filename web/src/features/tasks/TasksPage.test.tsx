import { epicToWire } from '@taskoid/contract';
import { epicProgress, type Epic, type EpicProgress } from '@taskoid/domain';
import { epicFixture } from '@taskoid/domain/epic-fixture.js';
import { taskFixture } from '@taskoid/domain/task-fixture.js';
import { taskToWire } from '@taskoid/contract';
import { toProblem } from '@taskoid/contract';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';

import { TasksPage } from './TasksPage.js';
import { useQuickAddRequest } from './quick-add-context.js';
import { QuickAddHost } from './QuickAddHost.js';
import { previewFor } from './quick-add.fixture.js';
import { actions } from '../../api.js';
import { LocaleProvider } from '../../i18n/locale.js';
import type { DueSpec } from '../../lib/due.js';
import { taskoidLight } from '../../theme/taskoid-tokens.js';
import { ShortcutLayerFixture } from '../../components/ui/shortcut-layer.fixture.js';
import { renderWithProviders } from '../../test/render.js';
import { server } from '../../test/server.js';

const epicWire = (number: number, patch: Partial<Epic> = {}, progress: EpicProgress = epicProgress([])) => epicToWire(epicFixture(number, patch), progress);


const makeTask = (id: string, title: string) => taskToWire(taskFixture({ id, title }));
const created = (task: ReturnType<typeof makeTask>) => HttpResponse.json({ ok: true, data: { mode: 'create', task, preview: previewFor(task.title) } });
const openEditor = async () => userEvent.click(await screen.findByRole('button', { name: 'Add task' }));

describe('TasksPage', () => {
  it('surfaces a failed task read', async () => {
    server.use(http.get('/api/v1/tasks', () => HttpResponse.json(toProblem({ code: 'forbidden', message: 'Task access denied' }, { instance: '/api/test', requestId: 'test-request' }), { ...{ status: 403 }, headers: { 'content-type': 'application/problem+json' } })));
    renderWithProviders(<TasksPage />);
    expect(await screen.findByText('You do not have access')).toBeInTheDocument();
  });

  it('requests the selected project instead of the unfiltered task list', async () => {
    const task = makeTask('3f0c2a52-7d1e-4c8b-9a10-5b6d7e8f9a01', 'Task in the selected project');
    const requestedProjectIds: (string | null)[] = [];
    server.use(http.get('/api/v1/tasks', ({ request }) => {
      requestedProjectIds.push(new URL(request.url).searchParams.get('projectId'));
      return HttpResponse.json({ ok: true, data: { items: [task], nextCursor: null } });
    }));
    renderWithProviders(<TasksPage projectId={task.projectId} />);

    expect(await screen.findByText(task.title)).toBeInTheDocument();
    expect(requestedProjectIds).toEqual([task.projectId]);
  });

  it('creates a task, clears the input and invalidates the task list', async () => {
    const tasks = [makeTask('3f0c2a52-7d1e-4c8b-9a10-5b6d7e8f9a01', 'First task')];
    server.use(
      http.get('/api/v1/tasks', () => HttpResponse.json({ ok: true, data: { items: tasks, nextCursor: null } })),
      http.post('/api/v1/tasks/quick', async ({ request }) => {
        expect(request.headers.get('Taskoid-Source')).toBe('web');
        const body = z.object({ text: z.string(), mode: z.string() }).parse(await request.json());
        if (body.mode === 'preview') return HttpResponse.json({ ok: true, data: { mode: 'preview', preview: previewFor(body.text) } });
        expect(body.text).toBe('Second task');
        const task = makeTask('3f0c2a52-7d1e-4c8b-9a10-5b6d7e8f9a02', 'Second task');
        tasks.push(task);
        return created(task);
      }),
    );
    renderWithProviders(<TasksPage />);
    expect(await screen.findByText('First task')).toBeInTheDocument();
    await openEditor();
    await userEvent.type(screen.getByLabelText('New task title'), 'Second task{Enter}');
    expect(await screen.findByText('Second task')).toBeInTheDocument();
    await waitFor(() => expect(screen.getByLabelText('New task title')).toHaveValue(''));
  });

  it('shows the new task and clears the form before project counts finish refreshing', async () => {
    const task = makeTask('3f0c2a52-7d1e-4c8b-9a10-5b6d7e8f9a01', 'New project task');
    let releaseRefresh: () => void = () => undefined;
    const refresh = new Promise<void>((resolve) => {
      releaseRefresh = resolve;
    });
    let projectReads = 0;
    let isCreated = false;
    server.use(
      http.get('/api/v1/projects', async () => {
        projectReads += 1;
        if (projectReads > 1) await refresh;
        return HttpResponse.json({ ok: true, data: { items: [], nextCursor: null } });
      }),
      http.get('/api/v1/tasks', () => HttpResponse.json({ ok: true, data: { items: isCreated ? [task] : [], nextCursor: null } })),
      http.post('/api/v1/tasks/quick', async ({ request }) => {
        const body = z.object({ mode: z.string(), projectId: z.string() }).parse(await request.json());
        expect(body.projectId).toBe(task.projectId);
        if (body.mode === 'preview') return HttpResponse.json({ ok: true, data: { mode: 'preview', preview: previewFor(task.title) } });
        isCreated = true;
        return created(task);
      }),
    );
    const { queryClient } = renderWithProviders(<TasksPage projectId={task.projectId} />);
    await openEditor();
    const projectQueryState = () => queryClient.getQueryState(actions.projects.queryKey);
    try {
      await waitFor(() => expect(projectQueryState()?.status).toBe('success'));
      await userEvent.type(screen.getByLabelText('New task title'), task.title);
      const submit = screen.getByRole('button', { name: 'Add task' });
      await userEvent.click(submit);
      await waitFor(() => expect(projectReads).toBeGreaterThanOrEqual(2));

      expect(await screen.findByText(task.title)).toBeInTheDocument();
      await waitFor(() => expect(screen.getByLabelText('New task title')).toHaveValue(''));
      await userEvent.type(screen.getByLabelText('New task title'), 'Next');
      expect(submit).toBeEnabled();
      expect(projectQueryState()?.fetchStatus).toBe('fetching');
    } finally {
      releaseRefresh();
    }
    await waitFor(() => expect(projectQueryState()?.fetchStatus).toBe('idle'));
  });

  it('does not submit blank titles', async () => {
    let writes = 0;
    server.use(
      http.get('/api/v1/tasks', () => HttpResponse.json({ ok: true, data: { items: [], nextCursor: null } })),
      http.post('/api/v1/tasks/quick', () => {
        writes += 1;
        return created(makeTask('3f0c2a52-7d1e-4c8b-9a10-5b6d7e8f9a01', 'Unexpected'));
      }),
    );
    renderWithProviders(<TasksPage />);
    await openEditor();
    const input = screen.getByLabelText('New task title');
    await userEvent.type(input, '   ');
    const form = input.closest('form');
    expect(form).not.toBeNull();
    if (form) fireEvent.submit(form);
    expect(writes).toBe(0);
    expect(input).toHaveValue('   ');
  });

  it('pages forward and back through the task list', async () => {
    server.use(http.get('/api/v1/tasks', ({ request }) => {
      const cursor = new URL(request.url).searchParams.get('cursor');
      return HttpResponse.json(cursor === 'page-2'
        ? { ok: true, data: { items: [makeTask('3f0c2a52-7d1e-4c8b-9a10-5b6d7e8f9a02', 'Task on page two')], nextCursor: null } }
        : { ok: true, data: { items: [makeTask('3f0c2a52-7d1e-4c8b-9a10-5b6d7e8f9a01', 'Task on page one')], nextCursor: 'page-2' } });
    }));
    renderWithProviders(<TasksPage />);
    expect(await screen.findByText('Task on page one')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'previous page' })).toBeDisabled();
    await userEvent.click(screen.getByRole('button', { name: 'next page' }));
    expect(await screen.findByText('Task on page two')).toBeInTheDocument();
    expect(screen.queryByText('Task on page one')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'next page' })).toBeDisabled();
    await userEvent.click(screen.getByRole('button', { name: 'previous page' }));
    expect(await screen.findByText('Task on page one')).toBeInTheDocument();
  });

  describe('with a pinned clock', () => {
    beforeEach(() => {
      vi.useFakeTimers({ toFake: ['Date'] });
      vi.setSystemTime(new Date(2026, 10, 15, 12));
    });
    afterEach(() => vi.useRealTimers());

    it('groups tasks by status category with priority, due and deadline meta', async () => {
      server.use(http.get('/api/v1/tasks', () => HttpResponse.json({
        ok: true,
        data: {
          items: [
            taskToWire(taskFixture({ id: '3f0c2a52-7d1e-4c8b-9a10-5b6d7e8f9a01', title: 'Urgent one', priority: 1, ref: 'INB-1', due: { kind: 'date', date: '2026-11-15' }, deadline: { kind: 'date', date: '2026-11-14' } })),
            taskToWire(taskFixture({ id: '3f0c2a52-7d1e-4c8b-9a10-5b6d7e8f9a02', title: 'Running one', statusCategory: 'started', ref: 'INB-2' })),
            taskToWire(taskFixture({ id: '3f0c2a52-7d1e-4c8b-9a10-5b6d7e8f9a03', title: 'Finished one', statusCategory: 'completed', ref: 'INB-3', due: { kind: 'date', date: '2026-11-15' } })),
            taskToWire(taskFixture({ id: '3f0c2a52-7d1e-4c8b-9a10-5b6d7e8f9a04', title: 'Dropped one', priority: 2, statusCategory: 'cancelled', ref: 'INB-4' })),
          ],
          nextCursor: null,
        },
      })));
      renderWithProviders(<TasksPage />);

      expect(await screen.findByText('Urgent one')).toBeInTheDocument();
      expect(screen.getAllByRole('heading', { level: 2 }).map((heading) => heading.textContent)).toEqual([
        'In progress',
        'To do',
        'Done',
        'Cancelled',
      ]);
      expect(screen.getByRole('checkbox', { name: 'Complete Urgent one' })).not.toBeChecked();
      expect(screen.getByRole('checkbox', { name: 'Complete Finished one' })).toBeChecked();
      expect(screen.getByRole('img', { name: 'Priority 2, cancelled' })).toBeInTheDocument();
      expect(screen.getByText('Dropped one')).toHaveStyle({ textDecoration: 'line-through' });
      expect(screen.getByText('Today')).toBeInTheDocument();
      expect(screen.getByText('Deadline')).toBeInTheDocument();
      expect(screen.getByText('INB-2')).toBeInTheDocument();
    });

    it('labels dues against the time of the latest fetch, not the time of mount', async () => {
      server.use(http.get('/api/v1/tasks', () => HttpResponse.json({
        ok: true,
        data: {
          items: [taskToWire(taskFixture({ id: '3f0c2a52-7d1e-4c8b-9a10-5b6d7e8f9a01', title: 'Due once', due: { kind: 'date', date: '2026-11-15' } }))],
          nextCursor: null,
        },
      })));
      const { queryClient } = renderWithProviders(<TasksPage />);
      expect(await screen.findByText('Today')).toBeInTheDocument();

      vi.setSystemTime(new Date(2026, 10, 16, 0, 5));
      await queryClient.invalidateQueries();

      expect(await screen.findByText('15 Nov')).toBeInTheDocument();
      expect(screen.queryByText('Today')).not.toBeInTheDocument();
    });
  });

  describe('with a running clock and no refetch', () => {
    beforeEach(() => {
      vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'], shouldAdvanceTime: true });
    });
    afterEach(() => vi.useRealTimers());

    const serveOnce = (due: DueSpec) => {
      let reads = 0;
      server.use(http.get('/api/v1/tasks', () => {
        reads += 1;
        return HttpResponse.json({
          ok: true,
          data: { items: [taskToWire(taskFixture({ id: '3f0c2a52-7d1e-4c8b-9a10-5b6d7e8f9a01', title: 'Due once', due }))], nextCursor: null },
        });
      }));
      return () => reads;
    };

    it('relabels a date due today once midnight passes', async () => {
      vi.setSystemTime(new Date(2026, 10, 15, 23, 59, 30));
      const reads = serveOnce({ kind: 'date', date: '2026-11-15' });
      renderWithProviders(<TasksPage />);
      expect(await screen.findByText('Today')).toBeInTheDocument();

      await act(() => vi.advanceTimersByTimeAsync(60_000));

      expect(screen.getByText('15 Nov')).toBeInTheDocument();
      expect(screen.queryByText('Today')).not.toBeInTheDocument();
      expect(reads()).toBe(1);
    });

    it('turns a timed due overdue once its minute passes', async () => {
      vi.setSystemTime(new Date(2026, 10, 15, 12, 0, 10));
      const reads = serveOnce({
        kind: 'instant',
        at: new Date(2026, 10, 15, 12, 1).toISOString(),
        tz: Intl.DateTimeFormat().resolvedOptions().timeZone,
      });
      renderWithProviders(<TasksPage />);
      const label = await screen.findByText('Today 12:01');
      expect(label.closest('span')).toHaveStyle({ color: taskoidLight.due.today });

      await act(() => vi.advanceTimersByTimeAsync(60_000));

      expect(screen.getByText('Today 12:01').closest('span')).toHaveStyle({ color: taskoidLight.due.overdue });
      expect(reads()).toBe(1);
    });
  });

  it('shows the empty state for a workspace without tasks', async () => {
    server.use(http.get('/api/v1/tasks', () => HttpResponse.json({ ok: true, data: { items: [], nextCursor: null } })));
    renderWithProviders(<TasksPage />);

    expect(await screen.findByText('No tasks yet.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Add task' })).toBeInTheDocument();
  });

  it('closes the editor on Cancel and on Escape', async () => {
    server.use(http.get('/api/v1/tasks', () => HttpResponse.json({ ok: true, data: { items: [], nextCursor: null } })));
    renderWithProviders(<TasksPage />);
    await openEditor();

    expect(screen.getByLabelText('New task title')).toHaveFocus();
    await userEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByLabelText('New task title')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Add task' })).toHaveFocus();

    await userEvent.keyboard('{Enter}');
    expect(screen.getByLabelText('New task title')).toHaveFocus();
    await userEvent.keyboard('{Escape}');
    expect(screen.queryByLabelText('New task title')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Add task' })).toHaveFocus();
  });

  it('leaves focus where the user moved it when the page re-renders', async () => {
    server.use(http.get('/api/v1/tasks', () => HttpResponse.json({ ok: true, data: { items: [], nextCursor: null } })));
    server.use(http.post('/api/v1/tasks/quick', () => HttpResponse.json({ ok: true, data: { mode: 'preview', preview: previewFor('Half') } })));
    const { queryClient } = renderWithProviders(<TasksPage />);
    await screen.findByText('No tasks yet.');
    await openEditor();

    await userEvent.type(screen.getByLabelText('New task title'), 'Half');
    await userEvent.tab();
    expect(screen.getByRole('button', { name: 'Labels' })).toHaveFocus();
    await queryClient.invalidateQueries();
    await waitFor(() => expect(queryClient.isFetching()).toBe(0));

    expect(screen.getByRole('button', { name: 'Labels' })).toHaveFocus();
  });

  it('shows no pager when everything fits on one page', async () => {
    server.use(http.get('/api/v1/tasks', () => HttpResponse.json({
      ok: true,
      data: { items: [makeTask('3f0c2a52-7d1e-4c8b-9a10-5b6d7e8f9a01', 'Only task')], nextCursor: null },
    })));
    renderWithProviders(<TasksPage />);
    expect(await screen.findByText('Only task')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'next page' })).not.toBeInTheDocument();
  });

  describe('epics', () => {
    const epicUuid = '018f1234-5678-7000-8000-000000000101';
    const linkedTask = () => taskToWire(taskFixture({ id: '3f0c2a52-7d1e-4c8b-9a10-5b6d7e8f9a01', title: 'Linked task', epicId: epicUuid }));
    const epicsPage = () => HttpResponse.json({ ok: true, data: { items: [
      epicWire(1, { name: 'Launch', state: 'active' }), epicWire(2, { name: 'Docs' }), epicWire(3, { name: 'Old', state: 'completed' }),
    ], nextCursor: null } });

    it('shows the epic chip of a linked task and links an unlinked one through its epic menu', async () => {
      const patches: unknown[] = [];
      const plain = makeTask('3f0c2a52-7d1e-4c8b-9a10-5b6d7e8f9a02', 'Plain task');
      server.use(
        http.get('/api/v1/epics', epicsPage),
        http.get('/api/v1/tasks', () => HttpResponse.json({ ok: true, data: { items: [linkedTask(), plain], nextCursor: null } })),
        http.patch('/api/v1/tasks/:id', async ({ request, params }) => {
          patches.push([params['id'], await request.json()]);
          return HttpResponse.json({ ok: true, data: { task: plain } });
        }),
      );
      renderWithProviders(<TasksPage />);

      expect(await screen.findByText('Launch')).toBeInTheDocument();
      await userEvent.click(screen.getByRole('button', { name: 'Set epic for Plain task' }));
      expect(screen.queryByRole('menuitem', { name: /Old/ })).not.toBeInTheDocument();
      await userEvent.click(screen.getByRole('menuitem', { name: /Docs/ }));
      await waitFor(() => expect(patches).toEqual([[plain.id, { epicId: epicWire(2).id }]]));
    });

    it('filters by epic, names the page after it and adds new tasks to it', async () => {
      const queries: (string | null)[] = [];
      const bodies: unknown[] = [];
      server.use(
        http.get('/api/v1/epics', epicsPage),
        http.get('/api/v1/tasks', ({ request }) => {
          queries.push(new URL(request.url).searchParams.get('epicId'));
          return HttpResponse.json({ ok: true, data: { items: [linkedTask()], nextCursor: null } });
        }),
        http.post('/api/v1/tasks/quick', async ({ request }) => {
          const body = z.object({ mode: z.string() }).loose().parse(await request.json());
          if (body.mode === 'preview') return HttpResponse.json({ ok: true, data: { mode: 'preview', preview: previewFor('Inside') } });
          bodies.push(body);
          return HttpResponse.json({ ok: true, data: { mode: 'create', task: linkedTask(), preview: previewFor('Inside') } });
        }),
      );
      renderWithProviders(<TasksPage epicId={epicWire(1).id} />);

      expect(await screen.findByRole('heading', { name: 'Launch', level: 1 })).toBeInTheDocument();
      expect(screen.getByText('Tasks in E-1')).toBeInTheDocument();
      await openEditor();
      await userEvent.type(screen.getByLabelText('New task title'), 'Inside');
      await userEvent.click(screen.getByRole('button', { name: 'Add task' }));
      await waitFor(() => expect(bodies).toEqual([expect.objectContaining({ text: 'Inside', epicId: epicWire(1).id, mode: 'create', acceptOneOff: false })]));
      expect(queries[0]).toBe(epicWire(1).id);
    });

    it.each([
      ['q on a board', true, 'board'],
      ['the FAB before the epic has loaded', false, 'list'],
    ] as const)('adds into the filter epic from %s, where no list editor is mounted', async (_case, desktop, view) => {
      vi.stubGlobal('matchMedia', (query: string) => ({ matches: desktop, media: query, addEventListener: () => undefined, removeEventListener: () => undefined }));
      let releaseEpics: () => void = () => undefined;
      const epicsReady = new Promise<void>((resolve) => {
        releaseEpics = resolve;
      });
      const bodies: unknown[] = [];
      server.use(
        http.get('/api/v1/epics', async () => {
          await epicsReady;
          return epicsPage();
        }),
        http.get('/api/v1/tasks', () => HttpResponse.json({ ok: true, data: { items: [linkedTask()], nextCursor: null } })),
        http.post('/api/v1/tasks/quick', async ({ request }) => {
          const body = z.object({ mode: z.string(), text: z.string() }).loose().parse(await request.json());
          if (body.mode === 'preview') return HttpResponse.json({ ok: true, data: { mode: 'preview', preview: previewFor(body.text) } });
          bodies.push(body);
          return HttpResponse.json({ ok: true, data: { mode: 'create', task: linkedTask(), preview: previewFor(body.text) } });
        }),
      );
      const Fab = () => {
        const request = useQuickAddRequest();
        return <button type="button" onClick={() => request('sheet')}>Fab</button>;
      };
      try {
        renderWithProviders(<ShortcutLayerFixture><QuickAddHost projectId="prj_route"><Fab /><TasksPage epicId={epicWire(1).id} view={view} /></QuickAddHost></ShortcutLayerFixture>);
        expect(await screen.findByText('Linked task')).toBeInTheDocument();
        if (desktop) await userEvent.keyboard('q');
        else await userEvent.click(screen.getByRole('button', { name: 'Fab' }));
        const surface = await screen.findByRole('dialog', { name: 'Quick add' });
        releaseEpics();
        expect(await screen.findByRole('heading', { name: 'Launch', level: 1, hidden: true })).toBeInTheDocument();
        await userEvent.type(within(surface).getByLabelText('New task title'), 'Inside{Enter}');
        await waitFor(() => expect(bodies).toEqual([expect.objectContaining({ text: 'Inside', epicId: epicWire(1).id, mode: 'create' })]));
        expect(bodies[0]).not.toHaveProperty('projectId');
      } finally {
        vi.unstubAllGlobals();
      }
    });

    it('offers no add under a closed epic filter, or before the filter epic has loaded', async () => {
      let releaseEpics: () => void = () => undefined;
      const epicsReady = new Promise<void>((resolve) => {
        releaseEpics = resolve;
      });
      const bodies: unknown[] = [];
      server.use(
        http.get('/api/v1/epics', async () => {
          await epicsReady;
          return epicsPage();
        }),
        http.get('/api/v1/tasks', () => HttpResponse.json({ ok: true, data: { items: [linkedTask()], nextCursor: null } })),
        http.post('/api/v1/tasks/quick', async ({ request }) => {
          bodies.push(await request.json());
          return HttpResponse.json({ ok: true, data: { mode: 'create', task: linkedTask(), preview: previewFor('Never') } });
        }),
      );
      renderWithProviders(<TasksPage epicId={epicWire(3).id} />);

      expect(await screen.findByText('Linked task')).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Add task' })).not.toBeInTheDocument();
      releaseEpics();
      expect(await screen.findByRole('heading', { name: 'Old', level: 1 })).toBeInTheDocument();
      expect(screen.getByText('This epic is closed. Reopen it to add tasks.')).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Add task' })).not.toBeInTheDocument();
      expect(bodies).toEqual([]);
    });

    it('sends no filter epic from a draft saved before the epic has loaded (#30)', async () => {
      vi.stubGlobal('matchMedia', (query: string) => ({ matches: false, media: query, addEventListener: () => undefined, removeEventListener: () => undefined }));
      let releaseEpics: () => void = () => undefined;
      const epicsReady = new Promise<void>((resolve) => {
        releaseEpics = resolve;
      });
      const bodies: unknown[] = [];
      server.use(
        http.get('/api/v1/epics', async () => {
          await epicsReady;
          return epicsPage();
        }),
        http.get('/api/v1/tasks', () => HttpResponse.json({ ok: true, data: { items: [linkedTask()], nextCursor: null } })),
        http.post('/api/v1/tasks/quick', async ({ request }) => {
          const body = z.object({ mode: z.string(), text: z.string() }).loose().parse(await request.json());
          if (body.mode === 'preview') return HttpResponse.json({ ok: true, data: { mode: 'preview', preview: previewFor(body.text) } });
          bodies.push(body);
          return HttpResponse.json({ ok: true, data: { mode: 'create', task: linkedTask(), preview: previewFor(body.text) } });
        }),
      );
      const Fab = () => {
        const request = useQuickAddRequest();
        return <button type="button" onClick={() => request('sheet')}>Fab</button>;
      };
      try {
        renderWithProviders(<ShortcutLayerFixture><QuickAddHost projectId="prj_route"><Fab /><TasksPage epicId={epicWire(3).id} /></QuickAddHost></ShortcutLayerFixture>);
        expect(await screen.findByText('Linked task')).toBeInTheDocument();
        await userEvent.click(screen.getByRole('button', { name: 'Fab' }));
        const surface = await screen.findByRole('dialog', { name: 'Quick add' });
        await userEvent.type(within(surface).getByLabelText('New task title'), 'Early{Enter}');
        await waitFor(() => expect(bodies).toEqual([expect.objectContaining({ text: 'Early', mode: 'create' })]));
        expect(bodies[0]).not.toHaveProperty('epicId');
        releaseEpics();
      } finally {
        vi.unstubAllGlobals();
      }
    });

    it.each([
      ['q', true],
      ['the FAB', false],
    ] as const)('adds without a closed filter epic from %s once the epic has loaded, and says so', async (_opener, desktop) => {
      vi.stubGlobal('matchMedia', (query: string) => ({ matches: desktop, media: query, addEventListener: () => undefined, removeEventListener: () => undefined }));
      let releaseEpics: () => void = () => undefined;
      const epicsReady = new Promise<void>((resolve) => {
        releaseEpics = resolve;
      });
      const bodies: unknown[] = [];
      server.use(
        http.get('/api/v1/epics', async () => {
          await epicsReady;
          return epicsPage();
        }),
        http.get('/api/v1/tasks', () => HttpResponse.json({ ok: true, data: { items: [linkedTask()], nextCursor: null } })),
        http.post('/api/v1/tasks/quick', async ({ request }) => {
          const body = z.object({ mode: z.string(), text: z.string() }).loose().parse(await request.json());
          if (body.mode === 'preview') return HttpResponse.json({ ok: true, data: { mode: 'preview', preview: previewFor(body.text) } });
          bodies.push(body);
          return HttpResponse.json({ ok: true, data: { mode: 'create', task: linkedTask(), preview: previewFor(body.text) } });
        }),
      );
      const Fab = () => {
        const request = useQuickAddRequest();
        return <button type="button" onClick={() => request('sheet')}>Fab</button>;
      };
      try {
        renderWithProviders(<ShortcutLayerFixture><QuickAddHost projectId="prj_route"><Fab /><TasksPage epicId={epicWire(3).id} /></QuickAddHost></ShortcutLayerFixture>);
        expect(await screen.findByText('Linked task')).toBeInTheDocument();
        if (desktop) await userEvent.keyboard('q');
        else await userEvent.click(screen.getByRole('button', { name: 'Fab' }));
        const surface = await screen.findByRole('dialog', { name: 'Quick add' });
        expect(within(surface).queryByText('This epic is closed, so the task is added without it.')).not.toBeInTheDocument();
        releaseEpics();
        expect(await within(surface).findByText('This epic is closed, so the task is added without it.')).toBeInTheDocument();
        await userEvent.type(within(surface).getByLabelText('New task title'), 'Outside{Enter}');
        await waitFor(() => expect(bodies).toEqual([expect.objectContaining({ text: 'Outside', mode: 'create' })]));
        expect(bodies[0]).not.toHaveProperty('epicId');
      } finally {
        vi.unstubAllGlobals();
      }
    });

    it('lays tasks out as board cards by status category and completes one from its card', async () => {
      const completed: unknown[] = [];
      server.use(
        http.get('/api/v1/epics', epicsPage),
        http.get('/api/v1/tasks', () => HttpResponse.json({ ok: true, data: { items: [
          linkedTask(),
          taskToWire(taskFixture({ id: '3f0c2a52-7d1e-4c8b-9a10-5b6d7e8f9a03', title: 'Dropped', statusCategory: 'cancelled' })),
        ], nextCursor: null } })),
        http.post('/api/v1/tasks/:id/complete', ({ params }) => {
          completed.push(params['id']);
          return HttpResponse.json({ ok: true, data: { task: linkedTask() } });
        }),
      );
      renderWithProviders(<TasksPage view="board" />);

      const todo = await screen.findByRole('region', { name: 'To do' });
      expect(within(todo).getByText('Linked task')).toBeInTheDocument();
      expect(within(todo).getByText('Launch')).toBeInTheDocument();
      expect(screen.getAllByRole('region').map((region) => region.getAttribute('aria-label'))).toEqual(['Backlog', 'To do', 'In progress']);
      expect(screen.getByRole('button', { name: 'Expand Done, 0 tasks' })).toHaveAttribute('aria-expanded', 'false');
      expect(screen.getByRole('button', { name: 'Expand Cancelled, 0 tasks' })).toBeInTheDocument();
      expect(screen.queryByText('Dropped')).not.toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Add task' })).not.toBeInTheDocument();
      await userEvent.click(within(todo).getByRole('checkbox', { name: 'Complete Linked task' }));
      await waitFor(() => expect(completed).toEqual([linkedTask().id]));
    });
  });
});

it.each(['list', 'board'] as const)('hides both blocking indicators on closed tasks in the %s view', async (view) => {
  const closedAt = new Date().toISOString();
  const cancelled = { ...makeTask('3f0c2a52-7d1e-4c8b-9a10-5b6d7e8f9a01', 'Cancelled release'), statusCategory: 'cancelled', cancelledAt: closedAt, openBlockerRef: 'REL-17', openBlockerCount: 1 };
  const completed = { ...makeTask('3f0c2a52-7d1e-4c8b-9a10-5b6d7e8f9a02', 'Finished release'), statusCategory: 'completed', completedAt: closedAt, blocked: true, blockedReason: 'Release window', openBlockerRef: 'REL-17', openBlockerCount: 1 };
  server.use(http.get('/api/v1/tasks', () => HttpResponse.json({ ok: true, data: { items: [cancelled, completed], nextCursor: null } })));
  renderWithProviders(<TasksPage view={view} />);
  if (view === 'board') {
    await userEvent.click(await screen.findByRole('button', { name: 'Expand Done, 1 task' }));
    await userEvent.click(screen.getByRole('button', { name: 'Expand Cancelled, 1 task' }));
  }
  await screen.findByText(cancelled.title);
  expect(screen.getByText(completed.title)).toBeVisible();
  expect(screen.queryByText('Blocked by REL-17')).not.toBeInTheDocument();
  expect(screen.queryByText('Blocked: Release window')).not.toBeInTheDocument();
  for (const cardOrRow of screen.getAllByRole('listitem')) expect(cardOrRow).not.toHaveAttribute('data-blocked');
});

it('renders the manual lock reason as task metadata in Polish', async () => {
  const task = { ...makeTask('3f0c2a52-7d1e-4c8b-9a10-5b6d7e8f9a01', 'Publikacja'), blocked: true, blockedReason: 'Czekamy na zgodę' };
  server.use(http.get('/api/v1/tasks', () => HttpResponse.json({ ok: true, data: { items: [task], nextCursor: null } })));
  renderWithProviders(<LocaleProvider workspaceLocale="pl"><TasksPage /></LocaleProvider>);
  expect(await screen.findByText('Zablokowane: Czekamy na zgodę')).toBeVisible();
});

it('shows both block signals and keeps the relation editor usable after a cycle error', async () => {
  const target = { ...makeTask('3f0c2a52-7d1e-4c8b-9a10-5b6d7e8f9a01', 'Ship the release'), blocked: true, blockedReason: 'Release window', openBlockerRef: 'REL-17', openBlockerCount: 1 };
  const blocker = { ...makeTask('3f0c2a52-7d1e-4c8b-9a10-5b6d7e8f9a02', 'Release notes'), ref: 'REL-17' };
  const relation = { id: 'rel_01j0000000e008000000000000', kind: 'blocks', fromTaskId: blocker.id, toTaskId: target.id, workspaceId: target.workspaceId, createdByActorId: target.createdByActorId, createdAt: target.createdAt };
  const view = { id: relation.id, kind: 'blocked_by', direction: 'incoming', task: { id: blocker.id, title: blocker.title, ref: blocker.ref, statusCategory: 'started' } };
  let linked = true;
  let cycle = false;
  server.use(
    http.get('/api/v1/tasks', () => HttpResponse.json({ ok: true, data: { items: [{ ...target, openBlockerRef: linked ? blocker.ref : null, openBlockerCount: linked ? 1 : 0 }], nextCursor: null } })),
    http.get('/api/v1/tasks/:id', () => HttpResponse.json({ ok: true, data: { task: { ...blocker, openBlockerRef: null, openBlockerCount: 0 }, labels: [], relations: [] } })),
    http.get('/api/v1/tasks/:id/relations', () => HttpResponse.json({ ok: true, data: { relations: linked ? [view] : [] } })),
    http.delete('/api/v1/tasks/:id/relations/:relationId', () => {
      linked = false;
      return HttpResponse.json({ ok: true, data: { relation } });
    }),
    http.post('/api/v1/tasks/:id/relations', async ({ request }) => {
      expect(await request.json()).toEqual({ kind: 'blocked_by', taskId: blocker.id });
      if (cycle) return HttpResponse.json(toProblem({ code: 'conflict', message: 'Cycle', details: { reason: 'relation_cycle' } }, { instance: '/api/test', requestId: 'test' }), { status: 409, headers: { 'content-type': 'application/problem+json' } });
      linked = true;
      return HttpResponse.json({ ok: true, data: { relation } });
    }),
  );
  renderWithProviders(<TasksPage view="board" />);
  expect(await screen.findByText(`Blocked by ${blocker.ref}`)).toBeVisible();
  expect(screen.getByText('Blocked: Release window')).toBeVisible();
  await userEvent.click(screen.getByRole('button', { name: `Relations for ${target.title}` }));
  const dialog = within(screen.getByRole('dialog', { name: 'Task relations' }));
  expect(await dialog.findByText(`${blocker.ref} · ${blocker.title}`)).toBeVisible();
  expect(dialog.getByText('Blocked by · In progress')).toBeVisible();
  await userEvent.click(dialog.getByRole('button', { name: `Remove relation to ${blocker.ref}: Blocked by` }));
  expect(await dialog.findByText('No relations yet')).toBeVisible();
  const choice = dialog.getByRole('combobox', { name: 'Relation type' });
  await userEvent.click(choice);
  await userEvent.click(screen.getByRole('option', { name: 'Blocked by' }));
  const ref = dialog.getByRole('textbox', { name: 'Task reference' });
  await userEvent.type(ref, blocker.ref);
  cycle = true;
  await userEvent.click(dialog.getByRole('button', { name: 'Add relation' }));
  expect(await dialog.findByText('These tasks would block each other in a cycle.')).toBeVisible();
  expect(ref).toHaveValue(blocker.ref);
  cycle = false;
  await userEvent.click(dialog.getByRole('button', { name: 'Add relation' }));
  expect(await dialog.findByText(`${blocker.ref} · ${blocker.title}`)).toBeVisible();
  expect(ref).toHaveValue('');
  await userEvent.click(dialog.getByRole('button', { name: 'Close' }));
  expect(screen.getByText(`Blocked by ${blocker.ref}`)).toBeVisible();
});
