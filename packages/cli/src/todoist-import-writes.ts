import { isDeepStrictEqual } from 'node:util';
import { collectPages, type ApiClient } from '@taskoid/client';
import {
  idempotencyKeySchema, importedAuditInputSchema, projectCreateInputSchema, projectUpdateInputSchema, sectionCreateInputSchema, sectionUpdateInputSchema,
  statusCreateInputSchema, taskCreateInputSchema, taskUpdateInputSchema, workLogEventInputSchema, workLogUpsertInputSchema,
} from '@taskoid/contract';
import {
  appError, encodePublicId, err, internal, labelUpdateSchema, newCommentSchema, newLabelSchema, ok, type AppError, type Result, type TodoistImportOperation,
  workLogSummarySchema,
} from '@taskoid/domain';
import { z } from 'zod';
import { importDigest } from './todoist-import-receipts.js';

type Applied = Result<string, AppError>;
type Write = (api: ApiClient) => Promise<Applied>;
type Resolve = (key: string) => string;
type ForKey = (key: string) => ApiClient;
type Operation<T extends TodoistImportOperation['type']> = Extract<TodoistImportOperation, { type: T }>;

const importAgentId = (projectKey: string) => `todoist-import:${projectKey}`;
const importIdempotencyKey = (key: string) => idempotencyKeySchema.safeParse(key).success ? key : `todoist:v1:sha256:${importDigest(key)}`;

const writeId = (result: Result<object, AppError>, key?: 'comment' | 'workLog' | 'task'): Applied => {
  if (!result.ok) return result;
  if ('dryRun' in result.value) return err(internal('Taskoid returned a preview for an import write'));
  const data = key === undefined ? result.value : z.record(z.string(), z.unknown()).parse(result.value)[key];
  const id = z.object({ id: z.string().min(1) }).safeParse(data);
  return id.success ? ok(id.data.id) : err(internal('Taskoid returned a write without an ID'));
};

const nameKey = (name: string) => name.normalize('NFKC').trim().toLowerCase().replace(/\s+/gu, ' ');
const taskoidPriority = { p1: 1, p2: 2, p3: 3, p4: 4 } as const;
const projectCode = (key: string) => {
  let value = BigInt(`0x${importDigest(key).slice(0, 12)}`);
  return Array.from({ length: 6 }, () => {
    const letter = String.fromCharCode(65 + Number(value % 26n));
    value /= 26n;
    return letter;
  }).join('');
};
const nullableId = (resolve: Resolve, key: string | null) => key === null ? null : resolve(key);
const METADATA_LINE = '\n\n---\nTodoist import: ';
const bodyWithMetadata = (text: string, metadata: object) => `${text}${METADATA_LINE}${JSON.stringify(metadata)}`;
const importMetadataSchema = z.object({ sourceKey: z.string(), part: z.number().int().positive().optional() });

const importMetadata = (body: string) => {
  const at = body.lastIndexOf(METADATA_LINE);
  if (at < 0) return undefined;
  try { return importMetadataSchema.safeParse(JSON.parse(body.slice(at + METADATA_LINE.length))).data; } catch { return undefined; }
};

const codePointChunks = (text: string, max: number) => {
  const points = [...text];
  const chunks: string[] = [];
  for (let offset = 0; offset < points.length; offset += max) chunks.push(points.slice(offset, offset + max).join(''));
  return chunks;
};

const projectFields = (operation: Operation<'projects'>) => {
  const { name, description } = operation.source;
  return { name, description, ...(operation.color === undefined ? {} : { color: operation.color }) };
};
const sectionFields = (operation: Operation<'sections'>) => ({ name: operation.source.name });
const labelFields = (operation: Operation<'labels'>) => ({ name: operation.name, ...(operation.color === undefined ? {} : { color: operation.color }) });

const taskFields = (operation: Operation<'tasks'>, resolve: Resolve) => {
  const { source, due } = operation;
  const dueText = source.due?.datetime ?? source.due?.date;
  const sourceTiming = source.due?.is_recurring || (dueText !== undefined && dueText.length > 10 && due?.kind !== 'instant') || (source.due != null && due === null);
  return {
    title: source.content, description: sourceTiming ? bodyWithMetadata(source.description, { due: source.due }) : source.description,
    projectId: resolve(operation.projectKey), parentId: nullableId(resolve, operation.parentKey),
    sectionId: nullableId(resolve, operation.sectionKey), statusId: nullableId(resolve, operation.statusKey),
    priority: taskoidPriority[operation.priority], blocked: operation.blocked,
    labelIds: [...new Set(operation.labelKeys.map(resolve))], due, deadline: operation.deadline,
  };
};

const completedAt = (operation: Operation<'tasks'>) => {
  const at = operation.workflow === 'done' && operation.source.completed_at ? Date.parse(operation.source.completed_at) : Number.NaN;
  return Number.isFinite(at) ? { completedAt: new Date(at).toISOString() } : {};
};

const commentWrites = (operation: Operation<'comments'>, resolve: Resolve): Write[] => {
  const taskId = resolve(operation.taskKey);
  const { source, sourceKey } = operation;
  const text = source.attachment == null ? source.content : `${source.content}\n\nTodoist attachment: ${JSON.stringify(source.attachment)}`;
  const parts = codePointChunks(text, 14_500);
  return (parts.length > 0 ? parts : ['']).map((part, index) => {
    const body = bodyWithMetadata(part, {
      sourceKey, postedAt: source.posted_at, postedUid: source.posted_uid ?? null, kind: 'discussion',
      ...(parts.length > 1 ? { part: index + 1, parts: parts.length } : {}),
    });
    const input = newCommentSchema.parse({ kind: 'note', body });
    return async (api) => writeId(await api.addComment(taskId, input), 'comment');
  });
};

const auditWrite = (operation: Operation<'comments'>, resolve: Resolve): Write => {
  const taskId = resolve(operation.taskKey);
  const { source, sourceKey } = operation;
  const attachment = source.attachment == null ? null : JSON.stringify(source.attachment);
  const inline = attachment !== null && attachment.length > 2000;
  const text = inline ? `${source.content}\n\nTodoist attachment: ${attachment}` : source.content;
  const chunks = codePointChunks(text, 10_000);
  const input = importedAuditInputSchema.parse({
    events: (chunks.length > 0 ? chunks : ['']).map((part, index) => ({
      sourceId: chunks.length > 1 ? `${sourceKey}:part:${index + 1}` : sourceKey, at: source.posted_at, text: part,
      metadata: { postedUid: source.posted_uid ?? null, ...(attachment !== null && !inline ? { attachment } : {}) },
    })),
  });
  return async (api) => {
    const result = await api.importAuditEvents(taskId, input);
    if (!result.ok) return result;
    if ('dryRun' in result.value) return err(internal('Taskoid returned a preview for an import write'));
    return ok(result.value.recorded[0]?.auditId ?? result.value.taskId);
  };
};

const eventInputs = (operation: Operation<'workLogEvents'>) => {
  const { entry } = operation;
  const chunks = [
    ...codePointChunks(entry.summary, 1800).map((text) => ({ field: 'summary', text })),
    ...(entry.attachment == null ? [] : codePointChunks(JSON.stringify(entry.attachment), 1800).map((text) => ({ field: 'attachmentJson', text }))),
  ];
  return (chunks.length > 0 ? chunks : [{ field: 'summary', text: '' }]).map(({ field, text }, index) => workLogEventInputSchema.parse({
    sourceEventId: `${entry.sourceKey}:part:${index + 1}`, eventName: entry.kind === 'imported_note' ? 'imported_note' : 'todoist_session_note',
    occurredAt: entry.lastActivityAt,
    data: { kind: entry.kind, sourceKey: entry.sourceKey, postedAt: entry.originalTimestamp, postedUid: entry.postedUid,
      part: index + 1, parts: chunks.length || 1, field, text },
  }));
};

const eventWrites = (operation: Operation<'workLogEvents'>, resolve: Resolve): Write[] => {
  const id = resolve(operation.logKey);
  return eventInputs(operation).map((input) => async (api) => writeId(await api.addWorkLogEvent(id, input), 'workLog'));
};

const workLogSummary = (value: string) => workLogSummarySchema.safeParse(value).success ? value : `${[...value].slice(0, 1000).join('')}…`;

const prepare = (operation: TodoistImportOperation, resolve: Resolve): Write[] => {
  switch (operation.type) {
    case 'projects': {
      const input = projectCreateInputSchema.parse({ key: projectCode(operation.key), ...projectFields(operation), parentId: nullableId(resolve, operation.parentKey) });
      return [async (api) => writeId(await api.projectCreate(input))];
    }
    case 'statuses': {
      const input = statusCreateInputSchema.parse({ projectId: resolve(operation.projectKey), name: operation.name, category: operation.category });
      return [async (api) => {
        const statuses = await collectPages((cursor) => api.statuses({ projectId: input.projectId, cursor }));
        if (!statuses.ok) return statuses;
        const match = statuses.value.items.find((status) => status.archivedAt === null && nameKey(status.name) === nameKey(input.name));
        if (!match) return writeId(await api.statusCreate(input));
        return match.category === input.category ? ok(match.id) : err(appError('conflict', `Status ${match.name} already exists in another category`));
      }];
    }
    case 'sections': {
      const input = sectionCreateInputSchema.parse({ projectId: resolve(operation.projectKey), ...sectionFields(operation) });
      return [async (api) => writeId(await api.sectionCreate(input))];
    }
    case 'labels': {
      const input = newLabelSchema.parse(labelFields(operation));
      return [async (api) => {
        const labels = await collectPages((cursor) => api.listLabels({ cursor }));
        if (!labels.ok) return labels;
        const match = labels.value.items.find((label) => nameKey(label.name) === nameKey(input.name));
        return match ? ok(match.id) : writeId(await api.addLabel(input));
      }];
    }
    case 'tasks': {
      const { statusId, ...fields } = taskFields(operation, resolve);
      const input = taskCreateInputSchema.parse({
        ...fields, ...(statusId === null ? {} : { statusId }), ...completedAt(operation),
        allowTerminal: operation.workflow === 'done', externalRefs: [{ source: 'todoist', id: operation.source.id }],
      });
      return [async (api) => writeId(await api.createTask(input), 'task')];
    }
    case 'comments': return operation.audit ? [auditWrite(operation, resolve)] : commentWrites(operation, resolve);
    case 'workLogs': {
      const { agentKind, nativeSessionId, t3ThreadId, resume, host, startedAt, lastActivityAt, endedAt, state, summary } = operation;
      const input = workLogUpsertInputSchema.parse({
        agentId: importAgentId(operation.projectKey), projectId: resolve(operation.projectKey), t3ThreadId, resume, host, startedAt, lastActivityAt, endedAt, state,
        summary: workLogSummary(summary),
      });
      return [async (api) => writeId(await api.upsertWorkLog(agentKind, nativeSessionId, input), 'workLog')];
    }
    case 'workLogEvents': return eventWrites(operation, resolve);
  }
};

const updatableFields = (operation: TodoistImportOperation, resolve: Resolve): Record<string, unknown> | null => {
  switch (operation.type) {
    case 'projects': return projectFields(operation);
    case 'sections': return sectionFields(operation);
    case 'labels': return labelFields(operation);
    case 'tasks': return taskFields(operation, resolve);
    case 'statuses': case 'comments': case 'workLogs': case 'workLogEvents': return null;
  }
};

export const fieldDigests = (operation: TodoistImportOperation): Record<string, string> | null => {
  const fields = updatableFields(operation, (key) => key);
  return fields === null ? null : Object.fromEntries(Object.entries(fields).map(([field, value]) => [field, importDigest(JSON.stringify(value))]));
};

export const changedFields = (current: Readonly<Record<string, string>>, stored: Readonly<Record<string, string>>) =>
  Object.keys(current).filter((field) => field in stored && current[field] !== stored[field]).sort();

const pick = (values: Record<string, unknown>, fields: readonly string[]) => Object.fromEntries(fields.flatMap((field) => field in values ? [[field, values[field]]] : []));

const prepareUpdate = (
  operation: TodoistImportOperation, fields: readonly string[], resolve: Resolve, reopenStatusId: string | undefined,
): ((api: ApiClient, id: string) => Promise<Result<unknown, AppError>>) | null => {
  const values = updatableFields(operation, resolve);
  if (values === null) return null;
  const changes = pick(values, fields);
  switch (operation.type) {
    case 'projects': { const input = projectUpdateInputSchema.parse(changes); return (api, id) => api.projectUpdate(id, input); }
    case 'sections': { const input = sectionUpdateInputSchema.parse(changes); return (api, id) => api.sectionUpdate(id, input); }
    case 'labels': { const input = labelUpdateSchema.parse(changes); return (api, id) => api.updateLabel(id, input); }
    case 'tasks': {
      const input = taskUpdateInputSchema.parse(changes['statusId'] === null ? { ...changes, statusId: reopenStatusId } : changes);
      return (api, id) => api.updateTask(id, input);
    }
    case 'statuses': case 'comments': case 'workLogs': case 'workLogEvents': return null;
  }
};

export const reopenStatusFor = async (
  operation: TodoistImportOperation, fields: readonly string[], resolve: Resolve, api: ApiClient,
): Promise<Result<string | undefined, AppError>> => {
  if (operation.type !== 'tasks' || operation.statusKey !== null || !fields.includes('statusId')) return ok(undefined);
  const projectId = resolve(operation.projectKey);
  const statuses = await collectPages((cursor) => api.statuses({ projectId, cursor }));
  if (!statuses.ok) return statuses;
  const open = statuses.value.items.filter((status) => status.archivedAt === null && status.category !== 'completed' && status.category !== 'cancelled');
  const target = open.find((status) => status.isDefault) ?? open[0];
  return target === undefined ? err(appError('conflict', 'The project has no open status to reopen the task into')) : ok(target.id);
};

export const applyTodoistUpdate = async (
  operation: TodoistImportOperation, fields: readonly string[], idempotencyKey: string, resolve: Resolve, apiFor: ForKey, reopenStatusId?: string,
): Promise<Result<true, AppError>> => {
  const send = prepareUpdate(operation, fields, resolve, reopenStatusId);
  if (send === null) return ok(true);
  const result = await send(apiFor(importIdempotencyKey(idempotencyKey)), resolve(operation.key));
  if (!result.ok) return result;
  return z.object({ dryRun: z.literal(true) }).safeParse(result.value).success ? err(internal('Taskoid returned a preview for an import update')) : ok(true);
};

const dummyIds = { project: 'prj', task: 'tsk', label: 'lbl', 'label-name': 'lbl', status: 'sts', section: 'sec', worklog: 'wl' } as const;
const referenceKind = z.enum(['project', 'task', 'label', 'label-name', 'status', 'section', 'worklog']);
export const dummyId = (key: string) => {
  const kind = referenceKind.parse(key.split(':')[2]);
  const id = encodePublicId(dummyIds[kind], `00000000-0000-4000-8000-${importDigest(key).slice(0, 12)}`);
  if (id === null) throw new Error('Invalid placeholder ID for Todoist preflight');
  return id;
};

const zodIssues = (subject: string, error: unknown): string[] => {
  if (!(error instanceof z.ZodError)) throw error;
  return error.issues.map((issue) => `${subject} (${issue.path.join('.') || 'input'}): ${issue.message}`);
};

export const validateTodoistWrites = (
  operations: readonly TodoistImportOperation[], updates: readonly { operation: TodoistImportOperation; fields: readonly string[] }[] = [],
): string[] => [
  ...operations.flatMap((operation) => {
    try { prepare(operation, dummyId); return []; } catch (error) { return zodIssues(operation.key, error); }
  }),
  ...updates.flatMap(({ operation, fields }) => {
    try { prepareUpdate(operation, fields, dummyId, dummyId('todoist:v1:status:reopen')); return []; } catch (error) { return zodIssues(`${operation.key} update`, error); }
  }),
];

export interface TodoistLiveState {
  projects?: Promise<Result<{ id: string; key: string }[], AppError>>;
  sections: Map<string, Promise<Result<{ id: string; name: string }[], AppError>>>;
  comments: Map<string, Promise<Result<{ id: string; body: string }[], AppError>>>;
  tasks: Map<string, Promise<Result<{ id: string; externalRefs: { source: string; id: string }[] }[], AppError>>>;
  workLogs: Map<string, Promise<Result<{ id: string; nativeSessionId: string; nativeThreadId: string | null; installationId: string | null; agentId: string | null }[], AppError>>>;
}
export const emptyTodoistLiveState = (): TodoistLiveState => ({ sections: new Map(), comments: new Map(), tasks: new Map(), workLogs: new Map() });

const cached = <T>(cache: Map<string, Promise<T>>, key: string, load: () => Promise<T>) => {
  const hit = cache.get(key);
  if (hit) return hit;
  const loaded = load();
  cache.set(key, loaded);
  return loaded;
};

const storedPartSchema = z.object({ sourceKey: z.string(), part: z.number().int().positive(), parts: z.number().int().positive() });
const storedPartMatches = (data: Record<string, unknown>, sourceKey: string, part: number, parts: number) => {
  const parsed = storedPartSchema.safeParse(data);
  return parsed.success && parsed.data.sourceKey === sourceKey && parsed.data.part === part && parsed.data.parts === parts;
};

const items = <T>(result: Result<{ items: T[] }, AppError>): Result<T[], AppError> => result.ok ? ok(result.value.items) : result;

export const reconcileTodoistOperation = async (
  operation: TodoistImportOperation, resolve: Resolve, api: ApiClient, live: TodoistLiveState, claimed: ReadonlySet<string>, pending: boolean,
): Promise<Result<Map<number, string>, AppError>> => {
  const found = new Map<number, string>();
  switch (operation.type) {
    case 'projects': {
      live.projects ??= collectPages((cursor) => api.projects({ cursor, includeArchived: 'true' })).then(items);
      const projects = await live.projects;
      if (!projects.ok) return projects;
      const match = projects.value.find((project) => project.key === projectCode(operation.key) && !claimed.has(project.id));
      if (match) found.set(0, match.id);
      return ok(found);
    }
    case 'sections': {
      const projectId = resolve(operation.projectKey);
      const sections = await cached(live.sections, projectId, () => collectPages((cursor) => api.sections({ projectId, cursor, includeArchived: 'true' })).then(items));
      if (!sections.ok) return sections;
      const match = sections.value.find((section) => nameKey(section.name) === nameKey(operation.source.name) && !claimed.has(section.id));
      if (match) found.set(0, match.id);
      return ok(found);
    }
    case 'comments': {
      if (operation.audit) return ok(found);
      const taskId = resolve(operation.taskKey);
      const comments = await cached(live.comments, taskId, () => collectPages((cursor) => api.listComments(taskId, { cursor })).then(items));
      if (!comments.ok) return comments;
      for (const comment of comments.value) {
        const metadata = importMetadata(comment.body);
        if (metadata?.sourceKey === operation.sourceKey && !found.has((metadata.part ?? 1) - 1)) found.set((metadata.part ?? 1) - 1, comment.id);
      }
      return ok(found);
    }
    case 'tasks': {
      if (!pending) return ok(found);
      const projectId = resolve(operation.projectKey);
      const tasks = await cached(live.tasks, projectId, () => collectPages((cursor) => api.listTasks({ projectId, cursor })).then(items));
      if (!tasks.ok) return tasks;
      const match = tasks.value.find((task) => !claimed.has(task.id) && task.externalRefs.some((ref) => ref.source === 'todoist' && ref.id === operation.source.id));
      if (match) found.set(0, match.id);
      return ok(found);
    }
    case 'workLogs': {
      if (!pending) return ok(found);
      const { agentKind, nativeSessionId } = operation;
      const logs = await cached(live.workLogs, agentKind, () => collectPages((cursor) => api.listWorkLogs({ agentKind, cursor })).then(items));
      if (!logs.ok) return logs;
      const agentId = importAgentId(operation.projectKey);
      const match = logs.value.find((log) => (log.nativeThreadId ?? log.nativeSessionId) === nativeSessionId && log.installationId === null && log.agentId === agentId);
      if (match) found.set(0, match.id);
      return ok(found);
    }
    case 'workLogEvents': {
      if (!pending) return ok(found);
      const logId = resolve(operation.logKey);
      const planned = eventInputs(operation);
      const stored = new Map<number, Record<string, unknown>>();
      for (const [index, { sourceEventId }] of planned.entries()) {
        const log = await api.getWorkLog(logId, undefined, { sourceEventId });
        if (!log.ok) return log;
        if (log.value.summary === '[sensitive]') {
          return err(appError('conflict', 'The work log is redacted for this token, so the note parts already stored cannot be checked; nothing more was written'));
        }
        const event = log.value.events.find((candidate) => candidate.sourceEventId === sourceEventId);
        if (event === undefined) continue;
        found.set(index, logId);
        stored.set(index, event.data);
      }
      const partsMatch = [...stored].every(([index, data]) => storedPartMatches(data, operation.entry.sourceKey, index + 1, planned.length));
      const complete = found.size === planned.length;
      const sameVersion = [...stored].every(([index, data]) => isDeepStrictEqual(pick(data, Object.keys(planned[index]?.data ?? {})), planned[index]?.data));
      if (!partsMatch || (!complete && !sameVersion)) {
        return err(appError('conflict', 'A note split into parts changed in Todoist after only some of its parts were written to the work log; nothing more was written'));
      }
      return ok(found);
    }
    case 'statuses': case 'labels': return ok(found);
  }
};

export const applyTodoistOperation = async (
  operation: TodoistImportOperation, resolve: Resolve, apiFor: ForKey, existing: ReadonlyMap<number, string> = new Map(),
): Promise<Applied> => {
  let id: string | undefined;
  for (const [index, send] of prepare(operation, resolve).entries()) {
    const recovered = existing.get(index);
    if (recovered !== undefined) { id ??= recovered; continue; }
    const key = index === 0 ? operation.key : `${operation.key}:part:${index + 1}`;
    const result = await send(apiFor(importIdempotencyKey(key)));
    if (!result.ok) return result;
    id ??= result.value;
  }
  return id === undefined ? err(internal('Todoist import write returned no receipt')) : ok(id);
};
