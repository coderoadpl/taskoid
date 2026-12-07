import { describe, expect, it, vi } from 'vitest';
import { completedWindows, fetchTodoistSnapshot } from './todoist-v1-client.js';

const page = (results: unknown[], next_cursor: string | null = null) => Response.json({ results, next_cursor });
const task = (id: string, note_count?: number) => ({ id, project_id: 'p', content: `Task ${id}`, priority: 1, note_count });
const comment = (id: string, task_id: string) => ({ id, task_id, content: 'A real comment', posted_at: '2026-12-01T10:00:00Z' });
const today = Date.parse('2026-12-01T00:00:00Z');
const read = (fetchImpl: typeof fetch, concurrency = 2, onWarning?: (message: string) => void) =>
  fetchTodoistSnapshot({ token: 'fixture-token', fetchImpl, concurrency, now: () => today, completedSince: '2026-06-01', ...(onWarning ? { onWarning } : {}) });

describe('Todoist API v1 transport', () => {
  it('paginates all resources and fetches comments for tasks with both zero and missing note_count', async () => {
    const fetchImpl = vi.fn<typeof fetch>(async (input, init) => {
      const url = new URL(String(input));
      expect(url.origin).toBe('https://api.todoist.com');
      expect(url.pathname).toMatch(/^\/api\/v1\//u);
      expect(init?.redirect).toBe('error');
      expect(new Headers(init?.headers).get('authorization')).toBe('Bearer fixture-token');
      const cursor = url.searchParams.get('cursor');
      switch (url.pathname) {
        case '/api/v1/projects': return cursor ? page([{ id: 'p2', name: 'Other' }]) : page([{ id: 'p', name: 'Project' }], 'p/cursor');
        case '/api/v1/sections': return cursor ? page([{ id: 's2', project_id: 'p2', name: 'Backlog' }]) : page([{ id: 's1', project_id: 'p', name: 'Done' }], 's+cursor');
        case '/api/v1/labels': return cursor ? page([{ id: 'l2', name: 'Next' }]) : page([{ id: 'l1', name: 'First' }], 'l cursor');
        case '/api/v1/tasks': return cursor ? page([task('missing')]) : page([task('zero', 0)], 'task cursor+');
        case '/api/v1/tasks/completed/by_completion_date': return page([]);
        case '/api/v1/sync': return Response.json({ filters: [] });
        case '/api/v1/comments': {
          const taskId = url.searchParams.get('task_id');
          if (taskId === 'zero') return cursor ? page([comment('c2', 'zero')]) : page([comment('c1', 'zero')], 'comments +/?');
          if (taskId === 'missing') return page([comment('c3', 'missing')]);
          throw new Error('Comments were not scoped to a task');
        }
        default: throw new Error('Unexpected mocked route');
      }
    });
    const snapshot = await read(fetchImpl);
    expect(snapshot.projects.map(({ id }) => id)).toEqual(['p', 'p2']);
    expect(snapshot.sections.map(({ id }) => id)).toEqual(['s1', 's2']);
    expect(snapshot.labels.map(({ id }) => id)).toEqual(['l1', 'l2']);
    expect(snapshot.tasks.map(({ id }) => id)).toEqual(['zero', 'missing']);
    expect(snapshot.comments.map(({ id }) => id)).toEqual(['c1', 'c2', 'c3']);
    expect(fetchImpl.mock.calls.map(([url]) => new URL(String(url)).searchParams.get('cursor'))).toEqual(expect.arrayContaining(['p/cursor', 's+cursor', 'l cursor', 'task cursor+', 'comments +/?']));
    expect(fetchImpl).toHaveBeenCalledTimes(14);
  });

  it('never exceeds the comment concurrency limit and retains the task ordering', async () => {
    let inFlight = 0;
    let peak = 0;
    const gates: (() => void)[] = [];
    const fetchImpl: typeof fetch = async (input) => {
      const url = new URL(String(input));
      if (url.pathname.endsWith('/tasks')) return page(['1', '2', '3', '4'].map((id) => task(id, 0)));
      if (!url.pathname.endsWith('/comments')) return page([]);
      const id = url.searchParams.get('task_id') ?? '';
      peak = Math.max(peak, ++inFlight);
      await new Promise<void>((resolve) => gates.push(resolve));
      inFlight--;
      return page([comment(`c${id}`, id)]);
    };
    const pending = read(fetchImpl, 2);
    await vi.waitFor(() => expect(gates).toHaveLength(2));
    gates[1]?.();
    await vi.waitFor(() => expect(gates).toHaveLength(3));
    gates[2]?.();
    await vi.waitFor(() => expect(gates).toHaveLength(4));
    gates[3]?.();
    gates[0]?.();
    expect((await pending).comments.map(({ id }) => id)).toEqual(['c1', 'c2', 'c3', 'c4']);
    expect(peak).toBe(2);
  });

  it('retries the same page after both forms of Retry-After', async () => {
    const now = Date.parse('2026-12-01T00:00:00Z');
    const waits: number[] = [];
    const queries: string[] = [];
    const fetchImpl: typeof fetch = async (input) => {
      const url = new URL(String(input));
      if (url.pathname.endsWith('/tasks')) return page([task('zero', 0)]);
      if (!url.pathname.endsWith('/comments')) return page([]);
      queries.push(url.search);
      switch (queries.length) {
        case 1: return page([comment('first', 'zero')], 'same');
        case 2: return new Response(null, { status: 429, headers: { 'Retry-After': '2' } });
        case 3: return new Response(null, { status: 429, headers: { 'Retry-After': new Date(now + 4000).toUTCString() } });
        default: return page([comment('second', 'zero')]);
      }
    };
    const snapshot = await fetchTodoistSnapshot({ token: 'fixture', fetchImpl, concurrency: 1, now: () => now, wait: async (ms) => { waits.push(ms); } });
    expect(snapshot.comments.map(({ id }) => id)).toEqual(['first', 'second']);
    expect(waits).toEqual([2000, 4000]);
    expect(queries.slice(1)).toEqual(Array.from({ length: 3 }, () => '?limit=200&task_id=zero&cursor=same'));
  });

  it('bounds rate-limit retries without sleeping in tests', async () => {
    const fetchImpl = vi.fn<typeof fetch>(async () => new Response(null, { status: 429 }));
    const wait = vi.fn<(ms: number) => Promise<void>>(async () => undefined);
    await expect(fetchTodoistSnapshot({ token: 'fixture', fetchImpl, concurrency: 1, wait })).rejects.toMatchObject({ status: 429 });
    expect(fetchImpl).toHaveBeenCalledTimes(5);
    expect(wait.mock.calls.flat()).toEqual([1000, 2000, 4000, 8000]);
  });

  it('rejects invalid page structure, cross-task comments, and repeated cursors', async () => {
    await expect(read(async () => Response.json({ results: [] }))).rejects.toThrow('next_cursor');
    await expect(read(async () => page([], 'again'))).rejects.toThrow('repeated a pagination cursor');
    await expect(read(async (input) => {
      const path = new URL(String(input)).pathname;
      return path.endsWith('/tasks') ? page([task('expected', 0)]) : path.endsWith('/comments') ? page([comment('wrong', 'other')]) : page([]);
    })).rejects.toThrow('different task');
  });

  it('splits the completed-task history into three-month windows ending now', () => {
    expect(completedWindows('2026-01-15', Date.parse('2026-07-01T00:00:00Z'))).toEqual([
      { since: '2026-01-15T00:00:00.000Z', until: '2026-04-15T00:00:00.000Z' },
      { since: '2026-04-15T00:00:00.000Z', until: '2026-07-01T00:00:00.000Z' },
    ]);
    expect(completedWindows('2026-12-01', today)).toEqual([]);
  });

  it('clamps a window that starts on a long month end to the last day of the target month', () => {
    expect(completedWindows('2026-01-31', Date.parse('2026-08-01T00:00:00Z'))).toEqual([
      { since: '2026-01-31T00:00:00.000Z', until: '2026-04-30T00:00:00.000Z' },
      { since: '2026-04-30T00:00:00.000Z', until: '2026-07-30T00:00:00.000Z' },
      { since: '2026-07-30T00:00:00.000Z', until: '2026-08-01T00:00:00.000Z' },
    ]);
    expect(completedWindows('2025-11-30', Date.parse('2026-03-01T00:00:00Z'))[0]).toEqual({ since: '2025-11-30T00:00:00.000Z', until: '2026-02-28T00:00:00.000Z' });
  });

  it('fetches comments only for tasks outside shared projects unless shared projects are included', async () => {
    const commented = async (includeShared: boolean) => {
      const asked: (string | null)[] = [];
      await fetchTodoistSnapshot({ token: 'fixture-token', concurrency: 2, now: () => today, completedSince: '2026-06-01', includeShared, fetchImpl: async (input) => {
        const url = new URL(String(input));
        switch (url.pathname) {
          case '/api/v1/projects': return page([{ id: 'p', name: 'Own' }, { id: 'team', name: 'Team', is_shared: true }, { id: 'sub', name: 'Sub', parent_id: 'team' }]);
          case '/api/v1/tasks': return page([task('own'), { ...task('team-task'), project_id: 'team' }, { ...task('sub-task'), project_id: 'sub' }]);
          case '/api/v1/comments': asked.push(url.searchParams.get('task_id')); return page([]);
          default: return page([]);
        }
      } });
      return asked.sort();
    };
    expect(await commented(false)).toEqual(['own']);
    expect(await commented(true)).toEqual(['own', 'sub-task', 'team-task']);
  });

  it('adds completed tasks once, marks them checked, detaches them from vanished projects and sections, and keeps their parent for the planner', async () => {
    const windows: (string | null)[][] = [];
    const warnings: string[] = [];
    const snapshot = await read(async (input) => {
      const url = new URL(String(input));
      switch (url.pathname) {
        case '/api/v1/projects': return page([{ id: 'p', name: 'Project' }]);
        case '/api/v1/sections': return page([{ id: 's', project_id: 'p', name: 'Done' }]);
        case '/api/v1/tasks': return page([task('active', 0)]);
        case '/api/v1/tasks/completed/by_completion_date': {
          windows.push([url.searchParams.get('since'), url.searchParams.get('until')]);
          return windows.length > 1 ? page([]) : Response.json({ items: [
            { ...task('active'), checked: true },
            { ...task('done'), section_id: 's', parent_id: 'active', completed_at: '2026-07-01T10:00:00Z' },
            { ...task('orphan-parent'), section_id: 'gone', parent_id: 'purged' },
            { ...task('lost'), project_id: 'deleted' },
          ], next_cursor: null });
        }
        case '/api/v1/sync': return Response.json({ filters: [{ id: 'f', name: 'Work', query: 'today & #Work' }] });
        default: return page([]);
      }
    }, 2, (message) => warnings.push(message));
    expect(windows).toEqual([
      ['2026-06-01T00:00:00.000Z', '2026-09-01T00:00:00.000Z'],
      ['2026-09-01T00:00:00.000Z', '2026-12-01T00:00:00.000Z'],
    ]);
    expect(snapshot.tasks.map(({ id, checked, section_id, parent_id }) => ({ id, checked, section_id, parent_id }))).toEqual([
      { id: 'active', checked: undefined, section_id: undefined, parent_id: undefined },
      { id: 'done', checked: true, section_id: 's', parent_id: 'active' },
      { id: 'orphan-parent', checked: true, section_id: null, parent_id: 'purged' },
    ]);
    expect(warnings).toEqual([expect.stringContaining('Completed task lost')]);
    expect(snapshot.filters).toEqual([{ id: 'f', name: 'Work', query: 'today & #Work' }]);
  });

  it('reads saved filters through a POST to the sync endpoint and keeps going with a warning when that fails', async () => {
    const requests: { method: string | undefined; body: string }[] = [];
    const warnings: string[] = [];
    const snapshot = await read(async (input, init) => {
      if (new URL(String(input)).pathname !== '/api/v1/sync') return page([]);
      requests.push({ method: init?.method, body: String(init?.body) });
      return new Response(null, { status: 500 });
    }, 2, (message) => warnings.push(message));
    expect(requests).toEqual([{ method: 'POST', body: 'sync_token=*&resource_types=%5B%22filters%22%5D' }]);
    expect(snapshot.filters).toEqual([]);
    expect(warnings).toEqual(['Could not read Todoist saved filters; they are not translated']);
  });
});
