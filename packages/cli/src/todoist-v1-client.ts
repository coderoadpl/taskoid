import {
  todoistSharedProjects, todoistCommentSchema, todoistFilterSchema, todoistLabelSchema, todoistProjectSchema, todoistSectionSchema, todoistSnapshotSchema, todoistTaskSchema,
  type TodoistSnapshot,
} from '@taskoid/domain';
import { z } from 'zod';

const API = 'https://api.todoist.com/api/v1/';
const MAX_RETRIES = 4;
const MAX_RETRY_WAIT = 120_000;

export const todoistConcurrencySchema = z.number().int().min(1).max(16);
export const todoistTokenSchema = z.string().regex(/^[A-Za-z0-9._~-]{1,2048}$/u);

export class TodoistReadError extends Error {
  constructor(message: string, readonly status?: number) { super(message); }
}

const retryDelay = (header: string | null, attempt: number, now: number) => {
  if (header !== null && /^\d+$/u.test(header)) return Number(header) * 1000;
  if (header !== null) {
    const date = Date.parse(header);
    if (Number.isFinite(date)) return Math.max(0, date - now);
  }
  return 1000 * (2 ** attempt);
};

interface ReadOptions {
  token: string;
  fetchImpl: typeof fetch;
  concurrency: number;
  wait?: (ms: number) => Promise<void>;
  now?: () => number;
  completedSince?: string;
  includeShared?: boolean;
  onWarning?: (message: string) => void;
}

type Collection = 'projects' | 'sections' | 'labels' | 'tasks' | 'completed tasks' | 'comments' | 'filters';
const COMPLETED_WINDOW_MONTHS = 3;

export const completedWindows = (since: string, now: number): { since: string; until: string }[] => {
  const windows: { since: string; until: string }[] = [];
  for (let start = new Date(`${since}T00:00:00.000Z`); start.getTime() < now;) {
    const lastDay = new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth() + COMPLETED_WINDOW_MONTHS + 1, 0)).getUTCDate();
    const end = new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth() + COMPLETED_WINDOW_MONTHS, Math.min(start.getUTCDate(), lastDay),
      start.getUTCHours(), start.getUTCMinutes(), start.getUTCSeconds(), start.getUTCMilliseconds()));
    const until = new Date(Math.min(end.getTime(), now));
    windows.push({ since: start.toISOString(), until: until.toISOString() });
    start = until;
  }
  return windows;
};

type SourceTask = TodoistSnapshot['tasks'][number];
const withCompleted = (snapshot: Pick<TodoistSnapshot, 'projects' | 'sections'>, active: readonly SourceTask[], completed: readonly SourceTask[], warn: (message: string) => void) => {
  const projects = new Set(snapshot.projects.map(({ id }) => id));
  const sections = new Set(snapshot.sections.map(({ id }) => id));
  const seen = new Set(active.map(({ id }) => id));
  const kept = completed.filter((task) => {
    if (seen.has(task.id)) return false;
    seen.add(task.id);
    if (projects.has(task.project_id)) return true;
    warn(`Completed task ${task.id} belongs to a project that no longer exists in Todoist; skipping it`);
    return false;
  });
  const ids = new Set([...active, ...kept].map(({ id }) => id));
  return [...active, ...kept.map((task) => ({
    ...task, checked: true,
    section_id: task.section_id != null && sections.has(task.section_id) ? task.section_id : null,
    parent_id: task.parent_id != null && ids.has(task.parent_id) ? task.parent_id : null,
  }))];
};

export const fetchTodoistSnapshot = async (options: ReadOptions): Promise<TodoistSnapshot> => {
  const concurrency = todoistConcurrencySchema.parse(options.concurrency);
  const token = todoistTokenSchema.parse(options.token);
  const now = options.now ?? Date.now;
  const wait = options.wait ?? ((ms) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  let cooldown: Promise<void> | undefined;
  const warn = options.onWarning ?? (() => undefined);
  const get = async (url: URL, collection: Collection, form?: URLSearchParams): Promise<unknown> => {
    for (let attempt = 0; ; attempt++) {
      while (cooldown) await cooldown;
      let response: Response;
      try {
        response = await options.fetchImpl(url, {
          method: form === undefined ? 'GET' : 'POST', body: form ?? null,
          headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
          redirect: 'error', signal: AbortSignal.timeout(30_000),
        });
      } catch {
        throw new TodoistReadError(`Todoist ${collection} request failed`);
      }
      if (response.ok) {
        try { return await response.json(); } catch { throw new TodoistReadError(`Todoist ${collection} returned invalid JSON`); }
      }
      if (response.status !== 429 || attempt >= MAX_RETRIES) throw new TodoistReadError(`Todoist ${collection} returned HTTP ${response.status}`, response.status);
      const delay = retryDelay(response.headers.get('Retry-After'), attempt, now());
      if (delay > MAX_RETRY_WAIT) throw new TodoistReadError(`Todoist ${collection} asked for a retry more than two minutes later`, 429);
      const pending = Promise.all([cooldown, wait(delay)]).then(() => { if (cooldown === pending) cooldown = undefined; });
      cooldown = pending;
    }
  };
  const list = async <T>(collection: Collection, item: z.ZodType<T>, params: Record<string, string> = {}, path: string = collection): Promise<T[]> => {
    const schema = z.object({ results: z.array(item).optional(), items: z.array(item).optional(), next_cursor: z.string().min(1).nullable() })
      .refine((page) => page.results !== undefined || page.items !== undefined, { path: ['results'], message: 'Missing results' });
    const results: T[] = [];
    const seen = new Set<string>();
    const url = new URL(path, API);
    url.searchParams.set('limit', '200');
    for (const [name, value] of Object.entries(params)) url.searchParams.set(name, value);
    for (;;) {
      const page = schema.safeParse(await get(url, collection));
      if (!page.success) {
        const issue = page.error.issues[0];
        throw new TodoistReadError(`Unexpected Todoist ${collection} response at ${issue?.path.join('.') || '(root)'}`);
      }
      for (const result of page.data.results ?? page.data.items ?? []) results.push(result);
      const cursor = page.data.next_cursor;
      if (cursor === null) return results;
      if (seen.has(cursor)) throw new TodoistReadError(`Todoist ${collection} repeated a pagination cursor`);
      seen.add(cursor);
      url.searchParams.set('cursor', cursor);
    }
  };
  const readFilters = async () => {
    try {
      const sync = z.object({ filters: z.array(todoistFilterSchema) }).safeParse(
        await get(new URL('sync', API), 'filters', new URLSearchParams({ sync_token: '*', resource_types: '["filters"]' })));
      if (sync.success) return sync.data.filters;
    } catch (error) {
      if (!(error instanceof TodoistReadError)) throw error;
    }
    warn('Could not read Todoist saved filters; they are not translated');
    return [];
  };
  const projects = await list('projects', todoistProjectSchema);
  const sections = await list('sections', todoistSectionSchema);
  const labels = await list('labels', todoistLabelSchema);
  const active = await list('tasks', todoistTaskSchema);
  const completed: SourceTask[] = [];
  for (const window of completedWindows(options.completedSince ?? '2008-01-01', now())) {
    completed.push(...await list('completed tasks', todoistTaskSchema, window, 'tasks/completed/by_completion_date'));
  }
  const tasks = withCompleted({ projects, sections }, active, completed, warn);
  const filters = await readFilters();
  const shared = options.includeShared ? new Set<string>() : todoistSharedProjects(projects);
  const commented = tasks.filter((task) => !shared.has(task.project_id));
  const commentsByTask: TodoistSnapshot['comments'][] = [];
  let next = 0;
  let failure: { error: unknown } | undefined;
  await Promise.all(Array.from({ length: Math.min(concurrency, commented.length) }, async () => {
    while (!failure) {
      const index = next++;
      const task = commented[index];
      if (!task) return;
      try {
        const comments = await list('comments', todoistCommentSchema, { task_id: task.id });
        if (comments.some((comment) => comment.task_id !== task.id)) throw new TodoistReadError('Todoist returned comments for a different task');
        commentsByTask[index] = comments;
      } catch (error) { failure ??= { error }; }
    }
  }));
  if (failure) throw failure.error;
  return todoistSnapshotSchema.parse({ projects, sections, labels, tasks, comments: commentsByTask.flat(), filters });
};
