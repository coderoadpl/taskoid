import {
  todoistCommentSchema, todoistLabelSchema, todoistProjectSchema, todoistSectionSchema, todoistSnapshotSchema, todoistTaskSchema,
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
}

type Collection = 'projects' | 'sections' | 'labels' | 'tasks' | 'comments';

export const fetchTodoistSnapshot = async (options: ReadOptions): Promise<TodoistSnapshot> => {
  const concurrency = todoistConcurrencySchema.parse(options.concurrency);
  const token = todoistTokenSchema.parse(options.token);
  const now = options.now ?? Date.now;
  const wait = options.wait ?? ((ms) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  let cooldown: Promise<void> | undefined;
  const get = async (url: URL, collection: Collection): Promise<unknown> => {
    for (let attempt = 0; ; attempt++) {
      while (cooldown) await cooldown;
      let response: Response;
      try {
        response = await options.fetchImpl(url, {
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
  const list = async <T>(collection: Collection, item: z.ZodType<T>, taskId?: string): Promise<T[]> => {
    const schema = z.object({ results: z.array(item), next_cursor: z.string().min(1).nullable() });
    const results: T[] = [];
    const seen = new Set<string>();
    const url = new URL(collection, API);
    url.searchParams.set('limit', '200');
    if (taskId !== undefined) url.searchParams.set('task_id', taskId);
    for (;;) {
      const page = schema.safeParse(await get(url, collection));
      if (!page.success) {
        const issue = page.error.issues[0];
        throw new TodoistReadError(`Unexpected Todoist ${collection} response at ${issue?.path.join('.') || '(root)'}`);
      }
      for (const result of page.data.results) results.push(result);
      const cursor = page.data.next_cursor;
      if (cursor === null) return results;
      if (seen.has(cursor)) throw new TodoistReadError(`Todoist ${collection} repeated a pagination cursor`);
      seen.add(cursor);
      url.searchParams.set('cursor', cursor);
    }
  };
  const projects = await list('projects', todoistProjectSchema);
  const sections = await list('sections', todoistSectionSchema);
  const labels = await list('labels', todoistLabelSchema);
  const tasks = await list('tasks', todoistTaskSchema);
  const commentsByTask: TodoistSnapshot['comments'][] = [];
  let next = 0;
  let failure: { error: unknown } | undefined;
  await Promise.all(Array.from({ length: Math.min(concurrency, tasks.length) }, async () => {
    while (!failure) {
      const index = next++;
      const task = tasks[index];
      if (!task) return;
      try {
        const comments = await list('comments', todoistCommentSchema, task.id);
        if (comments.some((comment) => comment.task_id !== task.id)) throw new TodoistReadError('Todoist returned comments for a different task');
        commentsByTask[index] = comments;
      } catch (error) { failure ??= { error }; }
    }
  }));
  if (failure) throw failure.error;
  return todoistSnapshotSchema.parse({ projects, sections, labels, tasks, comments: commentsByTask.flat() });
};
