import { collectPages, type ApiClient } from '@taskoid/client';
import {
  idempotencyKeySchema, projectCreateInputSchema, sectionCreateInputSchema, statusCreateInputSchema, taskCreateInputSchema,
  workLogEventInputSchema, workLogUpsertInputSchema,
} from '@taskoid/contract';
import {
  appError, encodePublicId, err, internal, newCommentSchema, newLabelSchema, ok, type AppError, type Result, type TodoistImportOperation,
  workLogSummarySchema,
} from '@taskoid/domain';
import { z } from 'zod';
import { importDigest } from './todoist-import-receipts.js';

type Applied = Result<string, AppError>;
type Write = (api: ApiClient) => Promise<Applied>;
type Resolve = (key: string) => string;
type ForKey = (key: string) => ApiClient;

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
const bodyWithMetadata = (text: string, metadata: object) => `${text}\n\n---\nTodoist import: ${JSON.stringify(metadata)}`;

const codePointChunks = (text: string, max: number) => {
  const points = [...text];
  const chunks: string[] = [];
  for (let offset = 0; offset < points.length; offset += max) chunks.push(points.slice(offset, offset + max).join(''));
  return chunks;
};

const commentWrites = (operation: Extract<TodoistImportOperation, { type: 'comments' }>, resolve: Resolve): Write[] => {
  const taskId = resolve(operation.taskKey);
  const { source, sourceKey, audit } = operation;
  const text = source.attachment == null ? source.content : `${source.content}\n\nTodoist attachment: ${JSON.stringify(source.attachment)}`;
  const parts = codePointChunks(text, 14_500);
  return (parts.length > 0 ? parts : ['']).map((part, index) => {
    const body = bodyWithMetadata(part, {
      sourceKey, postedAt: source.posted_at, postedUid: source.posted_uid ?? null, kind: audit ? 'bot_audit' : 'discussion',
      ...(parts.length > 1 ? { part: index + 1, parts: parts.length } : {}),
    });
    const input = newCommentSchema.parse({ kind: 'note', body });
    return async (api) => writeId(await api.addComment(taskId, input), 'comment');
  });
};

const eventWrites = (operation: Extract<TodoistImportOperation, { type: 'workLogEvents' }>, resolve: Resolve): Write[] => {
  const id = resolve(operation.logKey);
  const { entry } = operation;
  const chunks = [
    ...codePointChunks(entry.summary, 1800).map((text) => ({ field: 'summary', text })),
    ...(entry.attachment == null ? [] : codePointChunks(JSON.stringify(entry.attachment), 1800).map((text) => ({ field: 'attachmentJson', text }))),
  ];
  return (chunks.length > 0 ? chunks : [{ field: 'summary', text: '' }]).map(({ field, text }, index) => {
    const input = workLogEventInputSchema.parse({
      sourceEventId: `${entry.sourceKey}:part:${index + 1}`, eventName: entry.kind === 'imported_note' ? 'imported_note' : 'todoist_session_note',
      occurredAt: entry.lastActivityAt,
      data: { kind: entry.kind, sourceKey: entry.sourceKey, postedAt: entry.originalTimestamp, postedUid: entry.postedUid,
        part: index + 1, parts: chunks.length || 1, field, text },
    });
    return async (api) => writeId(await api.addWorkLogEvent(id, input), 'workLog');
  });
};

const workLogSummary = (value: string) => workLogSummarySchema.safeParse(value).success ? value : `${[...value].slice(0, 1000).join('')}…`;

const prepare = (operation: TodoistImportOperation, resolve: Resolve): Write[] => {
  switch (operation.type) {
    case 'projects': {
      const { name, description, color } = operation.source;
      const input = projectCreateInputSchema.parse({ key: projectCode(operation.key), name, description, color, parentId: nullableId(resolve, operation.parentKey) });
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
      const input = sectionCreateInputSchema.parse({ projectId: resolve(operation.projectKey), name: operation.source.name });
      return [async (api) => writeId(await api.sectionCreate(input))];
    }
    case 'labels': {
      const input = newLabelSchema.parse({ name: operation.name, color: operation.color });
      return [async (api) => {
        const labels = await collectPages((cursor) => api.listLabels({ cursor }));
        if (!labels.ok) return labels;
        const match = labels.value.items.find((label) => nameKey(label.name) === nameKey(input.name));
        return match ? ok(match.id) : writeId(await api.addLabel(input));
      }];
    }
    case 'tasks': {
      const { source, due } = operation;
      const dueText = source.due?.datetime ?? source.due?.date;
      const sourceTiming = source.due?.is_recurring || (dueText !== undefined && dueText.length > 10 && due?.kind !== 'instant') || (source.due != null && due === null);
      const description = sourceTiming ? bodyWithMetadata(source.description, { due: source.due }) : source.description;
      const input = taskCreateInputSchema.parse({
        title: source.content, description, projectId: resolve(operation.projectKey),
        sectionId: nullableId(resolve, operation.sectionKey), parentId: nullableId(resolve, operation.parentKey),
        statusId: operation.statusKey === null ? undefined : resolve(operation.statusKey),
        allowTerminal: operation.workflow === 'done', priority: taskoidPriority[operation.priority], blocked: operation.blocked,
        labelIds: [...new Set(operation.labelKeys.map(resolve))], due, deadline: operation.deadline,
        externalRefs: [{ source: 'todoist', id: source.id }],
      });
      return [async (api) => writeId(await api.createTask(input), 'task')];
    }
    case 'comments': return commentWrites(operation, resolve);
    case 'workLogs': {
      const { agentKind, nativeSessionId, t3ThreadId, resume, host, startedAt, lastActivityAt, endedAt, state, summary } = operation;
      const input = workLogUpsertInputSchema.parse({
        agentId: `todoist-import:${operation.projectKey}`, projectId: resolve(operation.projectKey), t3ThreadId, resume, host, startedAt, lastActivityAt, endedAt, state,
        summary: workLogSummary(summary),
      });
      return [async (api) => writeId(await api.upsertWorkLog(agentKind, nativeSessionId, input), 'workLog')];
    }
    case 'workLogEvents': return eventWrites(operation, resolve);
  }
};

const dummyIds = { project: 'prj', task: 'tsk', label: 'lbl', 'label-name': 'lbl', status: 'sts', section: 'sec', worklog: 'wl' } as const;
const referenceKind = z.enum(['project', 'task', 'label', 'label-name', 'status', 'section', 'worklog']);
const dummyId = (key: string) => {
  const kind = referenceKind.parse(key.split(':')[2]);
  const id = encodePublicId(dummyIds[kind], `00000000-0000-4000-8000-${importDigest(key).slice(0, 12)}`);
  if (id === null) throw new Error('Invalid placeholder ID for Todoist preflight');
  return id;
};

export const validateTodoistWrites = (operations: readonly TodoistImportOperation[]): string[] => operations.flatMap((operation) => {
  try {
    prepare(operation, dummyId);
    return [];
  } catch (error) {
    if (!(error instanceof z.ZodError)) throw error;
    return error.issues.map((issue) => `${operation.key} (${issue.path.join('.') || 'input'}): ${issue.message}`);
  }
});

export const applyTodoistOperation = async (operation: TodoistImportOperation, resolve: Resolve, apiFor: ForKey): Promise<Applied> => {
  let id: string | undefined;
  for (const [index, send] of prepare(operation, resolve).entries()) {
    const key = index === 0 ? operation.key : `${operation.key}:part:${index + 1}`;
    const result = await send(apiFor(importIdempotencyKey(key)));
    if (!result.ok) return result;
    id ??= result.value;
  }
  return id === undefined ? err(internal('Todoist import write returned no receipt')) : ok(id);
};
