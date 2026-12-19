import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, statSync, symlinkSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createApiClient } from '@taskoid/client';
import { API_PATHS, epicToWire, taskToWire, taskUpdateInputSchema, toProblem, workLogWireSchema } from '@taskoid/contract';
import { appError, encodePublicId, newCommentSchema, type WorkLogAgentKind } from '@taskoid/domain';
import { epicFixture } from '@taskoid/domain/epic-fixture.js';
import { taskFixture } from '@taskoid/domain/task-fixture.js';
import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { runTodoistImport, todoistImportOptionsSchema } from './todoist-import.js';
import { emptyTodoistReceipts, fileTodoistImportReceipts, todoistReceiptFile, type TodoistImportReceipts } from './todoist-import-receipts.js';

const fixture = fileURLToPath(new URL('../../domain/src/todoist-import-fixture.json', import.meta.url));
const at = '2026-12-30T00:00:00.000Z';
const uuid = (n: number) => `018f1234-5678-7000-8000-${String(n).padStart(12, '0')}`;
const id = (prefix: Parameters<typeof encodePublicId>[0], n: number) => z.string().parse(encodePublicId(prefix, uuid(n)));
const workspaceId = id('wsp', 1);
const envelope = (data: unknown) => Response.json({ ok: true, data });
const page = (items: unknown[]) => envelope({ items, nextCursor: null });
const record = z.record(z.string(), z.unknown());
const options = (overrides: { dryRun?: boolean; commit?: boolean; proposeEpics?: boolean; includeShared?: boolean; completedSince?: string } = {}) => ({
  ...todoistImportOptionsSchema.parse({ fixture, includeShared: true, ...overrides }), dryRun: overrides.dryRun ?? false,
});

const memoryReceipts = (initial = emptyTodoistReceipts()): TodoistImportReceipts => {
  let value = structuredClone(initial);
  return { read: () => structuredClone(value), save: (data) => { value = structuredClone(data); }, exclusive: (run) => run() };
};

const workLog = (values: Record<string, unknown>, workLogId: string, agentKind: WorkLogAgentKind, nativeSessionId: string) =>
  workLogWireSchema.parse({
    id: workLogId, projectId: null, actorId: null, installationId: null, agentKind, provider: null,
    nativeSessionId, nativeThreadId: null, rootSessionId: null, forkedFromThreadId: null, agentId: null, agentType: null, parentWorkLogId: null,
    t3EnvironmentId: null, t3ThreadId: null, threadUrl: null, host: 'mock', cwd: null, repoRoot: null, repositoryUrl: null,
    gitBranch: null, commitSha: null, worktreePath: null, resume: null, modelRequested: null, modelServed: null, title: null, summary: null,
    artifacts: [], state: 'ended', startedAt: at, lastActivityAt: at, endedAt: at, localSequence: 0, version: 1, evidenceLevel: 'client-reported',
    open: { kind: 'copy', text: nativeSessionId, label: 'Session' }, ...values,
  });

const unavailableProblem = () => Response.json(toProblem(appError('unavailable', 'Injected failure'), { requestId: 'fixture', instance: '/mock' }), {
  status: 503, headers: { 'content-type': 'application/problem+json' },
});

const emptyProgress = { total: 0, notStarted: 0, started: 0, completed: 0, cancelled: 0, percent: null, points: null };

interface MockSetup {
  failOnce?: string; failMatching?: RegExp; loseResponse?: string; workspace?: string; loseBatchResponse?: boolean; expireBatchReplay?: boolean; loseUpdate?: boolean;
  loseMatching?: RegExp; batchAudit?: 'drop' | 'foreign' | 'impostor' | 'incomplete' | 'legacy'; refuseBatches?: number;
  meUser?: string; meActor?: string | null; auditUser?: string; auditActor?: string | null; duplicateAudit?: string; redactEvents?: 'forbidden' | 'legacy';
  batchConflict?: string;
}

const problem = (code: Parameters<typeof appError>[0], message: string, details?: unknown) => {
  const body = toProblem(appError(code, message, details), { requestId: 'fixture', instance: '/mock' });
  return Response.json(body, { status: body.status, headers: { 'content-type': 'application/problem+json' } });
};

const mockTaskoid = (setup: MockSetup = {}) => {
  let { failOnce, failMatching, loseResponse, loseBatchResponse, loseUpdate, loseMatching } = setup;
  let audit: 'ok' | 'fail-once' | 'forbidden' = 'ok';
  let expiredUpdates = false;
  let refuseBatches = setup.refuseBatches ?? 0;
  const actorId = id('act', 2);
  let defaultStatus = 'In progress';
  const updates = new Map<string, { body: Record<string, unknown>; response: unknown }>();
  const destinationWorkspace = setup.workspace ?? workspaceId;
  const writes: { key: string; path: string; body: Record<string, unknown> }[] = [];
  const batches = new Map<string, { body: Record<string, unknown>; receipt: { epics: unknown[]; epicIds: Record<string, string>; revertAuditId: string } }>();
  const storedLogs = new Map<string, ReturnType<typeof workLog>>();
  const storedEvents = new Map<string, Record<string, unknown>[]>();
  const statusIds = new Map<string, string>();
  const projects: Record<string, unknown>[] = [];
  const sections: Record<string, unknown>[] = [];
  const comments = new Map<string, Record<string, unknown>[]>();
  const tasks = new Map<string, Record<string, unknown>>();
  const epics: unknown[] = [];
  let counter = 20;
  const doneStatuses = () => new Set([...statusIds].flatMap(([statusKey, statusId]) => statusKey.endsWith(':Done') ? [statusId] : []));
  const auditEvent = (n: number, entityId: string, epicByProposal: Record<string, string>, idempotencyKey: string | null = null, actorUserId = setup.auditUser ?? 'user') => ({
    id: id('aud', n), tenantId: 'tenant', seq: String(n), at, actorUserId, actorId: setup.auditActor === undefined ? actorId : setup.auditActor,
    tokenId: null, sessionId: null, host: null, source: 'import',
    requestId: 'request', idempotencyKey, planId: null, entityType: 'epic_batch', entityId, action: 'epic_batch.create',
    changes: [
      { field: 'epicIds', before: null, after: Object.values(epicByProposal) },
      ...(setup.batchAudit === 'legacy' ? [] : [{ field: 'epicByProposal', before: null, after: epicByProposal }]),
    ],
    revertedEventId: null, causeEventId: null,
  });
  const respond = (key: string, response: Response) => {
    if (loseUpdate === true && key.startsWith('todoist:v1:update:')) {
      loseUpdate = false;
      return unavailableProblem();
    }
    if (loseMatching?.test(key) === true) {
      loseMatching = undefined;
      return unavailableProblem();
    }
    if (loseResponse !== key) return response;
    loseResponse = undefined;
    return unavailableProblem();
  };
  const fetchImpl = vi.fn<typeof fetch>(async (input, init) => {
    const url = new URL(String(input));
    expect(url.origin).toBe('https://mock.taskoid.test');
    const path = url.pathname;
    if (init?.method === 'GET') {
      if (path === API_PATHS.currentMe) {
        return envelope({
          user: { id: setup.meUser ?? 'user' }, email: 'demo@taskoid.test', name: 'Demo', emailVerified: true,
          actor: setup.meActor === null ? null : { id: setup.meActor ?? actorId, kind: 'human', displayName: 'Demo' },
          workspace: { id: destinationWorkspace, name: 'Test', locale: 'en', timezone: 'UTC', weekStart: 1, slug: 'test' }, inboxProjectId: id('prj', 1), scopes: [],
        });
      }
      if (path === API_PATHS.workspace) return envelope({ id: destinationWorkspace, name: 'Test', locale: 'en', timezone: 'UTC', weekStart: 1, slug: 'test', createdAt: at });
      if (path === API_PATHS.labels) return page([]);
      if (path === API_PATHS.projects) return page(projects);
      if (path === API_PATHS.sections) return page(sections.filter((section) => section['projectId'] === url.searchParams.get('projectId')));
      if (path === API_PATHS.epics) return page(epics);
      if (path === API_PATHS.audit) {
        if (audit === 'forbidden') return problem('forbidden', 'Missing audit:read');
        if (audit === 'fail-once') {
          audit = 'ok';
          return unavailableProblem();
        }
        const recorded = setup.batchAudit === 'drop' ? [] : [...batches].map(([key, { receipt }], i) => auditEvent(
          600 + i, receipt.revertAuditId, setup.batchAudit === 'incomplete' ? Object.fromEntries(Object.entries(receipt.epicIds).slice(1)) : receipt.epicIds,
          setup.batchAudit === 'foreign' ? 'todoist:v1:epic-batch:foreign' : key, setup.batchAudit === 'impostor' ? 'someone-else' : setup.auditUser ?? 'user',
        ));
        const duplicated = setup.duplicateAudit === undefined ? [] : [...batches.values()].slice(0, 1).map(({ receipt }) => auditEvent(650, id('aud', 450), receipt.epicIds, setup.duplicateAudit));
        return page([...recorded, ...duplicated, auditEvent(699, id('aud', 499), { 'todoist:v1:epic:decoy': id('epc', 999) })]);
      }
      if (path === API_PATHS.statuses) {
        const projectId = url.searchParams.get('projectId');
        return page([['Backlog', 'backlog'], ['In progress', 'started'], ['Done', 'completed']].map(([name, category]) => {
          const statusKey = `${String(projectId)}:${String(name)}`;
          const statusId = statusIds.get(statusKey) ?? id('sts', counter++);
          statusIds.set(statusKey, statusId);
          return { name, category, id: statusId, projectId, rank: 'V', color: 'gray', isDefault: name === defaultStatus, archivedAt: null };
        }));
      }
      if (path === API_PATHS.tasks) {
        return page([...tasks.values()].filter((task) => task['projectId'] === url.searchParams.get('projectId'))
          .map((task) => ({ ...Object.fromEntries(Object.entries(task).filter(([field]) => field !== 'description')), openBlockerCount: 0, openBlockerRef: null })));
      }
      if (path === API_PATHS.workLogs) return page([...storedLogs.values()].filter((log) => log.agentKind === url.searchParams.get('agentKind')));
      const [, detail] = /^\/api\/v1\/worklogs\/([^/]+)$/u.exec(path) ?? [];
      const detailed = detail === undefined ? undefined : storedLogs.get(detail);
      if (detail !== undefined && detailed !== undefined) {
        const sourceEventId = url.searchParams.get('sourceEventId');
        if (sourceEventId !== null && setup.redactEvents === 'forbidden') return problem('forbidden', 'Cannot inspect work log events without sensitive:read');
        if (setup.redactEvents === 'legacy') return envelope({ ...detailed, summary: '[sensitive]', artifacts: [], tasks: [], events: [], latestEventReceivedAt: null });
        const logged = storedEvents.get(detail) ?? [];
        return envelope({ ...detailed, tasks: [], events: sourceEventId === null ? logged.slice(-200) : logged.filter((event) => event['sourceEventId'] === sourceEventId), latestEventReceivedAt: null });
      }
      const [, listed] = /^\/api\/v1\/tasks\/([^/]+)\/comments$/u.exec(path) ?? [];
      if (listed !== undefined) return page(comments.get(listed) ?? []);
      const [, taskId] = /^\/api\/v1\/tasks\/([^/]+)$/u.exec(path) ?? [];
      const task = taskId === undefined ? undefined : tasks.get(taskId);
      if (task !== undefined) return envelope({ task: { ...task, openBlockerCount: 0, openBlockerRef: null }, labels: [], relations: [] });
      throw new Error(`Unexpected Taskoid read: ${path}`);
    }
    const key = new Headers(init?.headers).get('idempotency-key');
    if (key === null) throw new Error('Missing idempotency key');
    const body = record.parse(JSON.parse(String(init?.body)));
    if (failOnce === key || failMatching?.test(key) === true) {
      failOnce = undefined;
      failMatching = undefined;
      return unavailableProblem();
    }
    if (path === API_PATHS.epicBatch && refuseBatches > 0) {
      refuseBatches -= 1;
      return unavailableProblem();
    }
    if (path === API_PATHS.epicBatch && setup.batchConflict !== undefined) return problem('conflict', setup.batchConflict);
    if (path === API_PATHS.epicBatch) {
      const stored = batches.get(key);
      if (stored !== undefined) {
        expect(body).toEqual(stored.body);
        if (setup.expireBatchReplay) {
          return Response.json(toProblem(appError('conflict', 'Receipt expired', { reason: 'idempotency_receipt_retained' }), { requestId: 'fixture', instance: '/mock' }), {
            status: 409, headers: { 'content-type': 'application/problem+json' },
          });
        }
        return envelope(stored.receipt);
      }
      const proposals = z.array(record).parse(body['proposals']);
      const base = 300 + epics.length;
      const epicIds = Object.fromEntries(proposals.map((proposal, i) => [z.string().parse(proposal['key']), id('epc', base + i)]));
      for (const [i, proposal] of proposals.entries()) {
        epics.push(epicToWire(epicFixture(1, { id: uuid(base + i), name: z.string().parse(proposal['name']) }), emptyProgress));
        const tree = z.array(z.string()).parse(proposal['rootTaskIds']);
        for (const node of tree) for (const [childId, child] of tasks) if (child['parentId'] === node) tree.push(childId);
        for (const node of tree) {
          const task = tasks.get(node);
          if (task !== undefined) tasks.set(node, { ...task, epicId: id('epc', base + i) });
        }
      }
      const receipt = { epics: [], epicIds, revertAuditId: id('aud', 400 + batches.size) };
      batches.set(key, { body, receipt });
      writes.push({ key, path, body });
      if (loseBatchResponse) {
        loseBatchResponse = false;
        return unavailableProblem();
      }
      return envelope(receipt);
    }
    const replayed = updates.get(key);
    if (replayed !== undefined) {
      if (JSON.stringify(replayed.body) !== JSON.stringify(body)) return problem('idempotency_key_reused', 'Idempotency key was used for a different request');
      if (expiredUpdates) return problem('conflict', 'Replay response expired', { reason: 'idempotency_receipt_retained' });
      return envelope(replayed.response);
    }
    const [, eventLog] = /^\/api\/v1\/worklogs\/([^/]+)\/events$/u.exec(path) ?? [];
    const recorded = eventLog === undefined ? undefined : storedEvents.get(eventLog)?.find((event) => event['sourceEventId'] === body['sourceEventId']);
    if (eventLog !== undefined && recorded !== undefined) return envelope({ workLog: storedLogs.get(eventLog), event: recorded, duplicate: true });
    expect(writes.some((call) => call.key === key)).toBe(false);
    writes.push({ key, path, body });
    const n = counter++;
    if (path === API_PATHS.projectCreate) {
      const project = { ...body, id: id('prj', n), isInbox: false, archivedAt: null, createdAt: at, updatedAt: at, version: 1 };
      projects.push(project);
      return respond(key, envelope(project));
    }
    if (path === API_PATHS.statusCreate) return envelope({ ...body, id: id('sts', n), archivedAt: null, rank: 'V' });
    if (path === API_PATHS.sectionCreate) {
      const section = { ...body, id: id('sec', n), archivedAt: null, rank: 'V' };
      sections.push(section);
      return respond(key, envelope(section));
    }
    if (path === API_PATHS.labelCreate) return envelope({ ...body, id: id('lbl', n), workspaceId, createdAt: at, updatedAt: at, rank: 'V', version: 1 });
    if (path === API_PATHS.tasks) {
      const parent = typeof body['parentId'] === 'string' ? tasks.get(body['parentId']) : undefined;
      if (parent !== undefined && parent['projectId'] !== body['projectId']) {
        return Response.json(toProblem(appError('validation', 'Parent must be a live task in the same project'), { requestId: 'fixture', instance: '/mock' }), {
          status: 422, headers: { 'content-type': 'application/problem+json' },
        });
      }
      const task = {
        ...taskToWire(taskFixture({ id: uuid(n), ref: `TEST-${n}`, title: z.string().parse(body['title']) })),
        projectId: body['projectId'], parentId: body['parentId'] ?? null, ...(body['statusId'] === undefined ? {} : { statusId: body['statusId'] }), externalRefs: body['externalRefs'],
      };
      tasks.set(task.id, task);
      return respond(key, envelope({ task }));
    }
    const [, patched] = /^\/api\/v1\/tasks\/([^/]+)$/u.exec(path) ?? [];
    const current = patched === undefined ? undefined : tasks.get(patched);
    if (current !== undefined && patched !== undefined) {
      const done = doneStatuses();
      if (typeof body['statusId'] === 'string' && done.has(body['statusId'])
        && [...tasks.values()].some((task) => task['parentId'] === patched && !done.has(String(task['statusId'])))) {
        return Response.json(toProblem(appError('conflict', 'Open subtasks', { reason: 'open_subtasks' }), { requestId: 'fixture', instance: '/mock' }), {
          status: 409, headers: { 'content-type': 'application/problem+json' },
        });
      }
      const response = { task: { ...current, ...body } };
      tasks.set(patched, response.task);
      updates.set(key, { body, response });
      return respond(key, envelope(response));
    }
    const [, auditTask] = /^\/api\/v1\/tasks\/([^/]+)\/imported-audit-events$/u.exec(path) ?? [];
    if (auditTask !== undefined) {
      const events = z.array(record).parse(body['events']);
      return envelope({ taskId: auditTask, recorded: events.map((event, i) => ({ sourceId: event['sourceId'], auditId: id('aud', 500 + n + i) })), skipped: [] });
    }
    const [, cmtTask] = /^\/api\/v1\/tasks\/([^/]+)\/comments$/u.exec(path) ?? [];
    if (cmtTask !== undefined) {
      const comment = {
        ...newCommentSchema.parse(body), id: id('cmt', n), taskId: cmtTask, authorActorId: id('act', 2), createdAt: at, version: 1, editedAt: null, deletedAt: null,
      };
      comments.set(cmtTask, [...(comments.get(cmtTask) ?? []), comment]);
      return respond(key, envelope({ comment }));
    }
    const [, kind, session] = /^\/api\/v1\/worklogs\/by-session\/(claude-code|codex|other)\/([^/]+)$/u.exec(path) ?? [];
    if (session !== undefined) {
      const log = workLog(body, id('wl', n), z.enum(['claude-code', 'codex', 'other']).parse(kind), decodeURIComponent(session));
      storedLogs.set(log.id, log);
      return respond(key, envelope({ workLog: log }));
    }
    const [, logId] = /^\/api\/v1\/worklogs\/([^/]+)\/events$/u.exec(path) ?? [];
    if (logId !== undefined) {
      const event = { ...body, receivedAt: at };
      storedEvents.set(logId, [...(storedEvents.get(logId) ?? []), event]);
      const response = { workLog: storedLogs.get(logId), event, duplicate: false };
      updates.set(key, { body, response });
      return respond(key, envelope(response));
    }
    throw new Error(`Unexpected Taskoid write: ${path}`);
  });
  const apiFor = vi.fn((key: string) => createApiClient({ baseUrl: 'https://mock.taskoid.test', fetchImpl, headers: () => ({ 'Idempotency-Key': key }) }));
  return {
    writes, apiFor, fetchImpl, projects, sections, comments, tasks, epics, statusIds, storedLogs, storedEvents,
    expireUpdates: () => { expiredUpdates = true; }, failNextAudit: () => { audit = 'fail-once'; }, forbidAudit: () => { audit = 'forbidden'; }, setDefaultStatus: (name: string) => { defaultStatus = name; }, loseNext: (pattern: RegExp) => { loseMatching = pattern; },
  };
};

const withTasks = async (edit: (tasks: Record<string, unknown>[]) => Record<string, unknown>[]) => {
  const data = record.parse(JSON.parse(await readFile(fixture, 'utf8')));
  const text = JSON.stringify({ ...data, tasks: edit(z.array(record).parse(data['tasks'])) });
  return async () => text;
};
const retitled = (taskId: string, title: string) => withTasks((tasks) => tasks.map((task) => task['id'] === taskId ? { ...task, content: title } : task));
const withNewEpic = (roots = ['e-new']) => withTasks((tasks) => [
  ...tasks, ...roots.flatMap((root) => [
    { id: root, project_id: 'home', content: `New epic root ${root}`, priority: 1 },
    { id: `${root}-a`, project_id: 'home', parent_id: root, content: 'A', priority: 1 }, { id: `${root}-b`, project_id: 'home', parent_id: root, content: 'B', priority: 1 },
  ]),
]);
const patches = (mock: ReturnType<typeof mockTaskoid>) => mock.fetchImpl.mock.calls.filter(([, init]) => init?.method === 'PATCH')
  .map(([input, init]) => ({ path: new URL(String(input)).pathname, key: String(new Headers(init?.headers).get('idempotency-key')), body: record.parse(JSON.parse(String(init?.body))) }));
const batchWrites = (mock: ReturnType<typeof mockTaskoid>) => mock.writes.filter(({ path }) => path === API_PATHS.epicBatch);
const fullBatchKey = async () => {
  const probe = mockTaskoid();
  await runTodoistImport(options({ commit: true, proposeEpics: true }), { apiFor: probe.apiFor, fetchImpl: unexpectedFetch(), receipts: memoryReceipts() });
  const [batch] = batchWrites(probe);
  if (batch === undefined) throw new Error('Missing epic batch key');
  return batch.key;
};

const unexpectedFetch = () => vi.fn<typeof fetch>(async () => { throw new Error('Unexpected Todoist request'); });

describe('Todoist import executor', () => {
  it('previews without a transport call, even when both commit and dry-run are supplied', async () => {
    const mock = mockTaskoid();
    const fetchImpl = unexpectedFetch();
    for (const flags of [{}, { commit: true, dryRun: true }]) {
      const result = await runTodoistImport(options({ ...flags, proposeEpics: true }), { apiFor: mock.apiFor, receipts: memoryReceipts(), fetchImpl });
      expect(result).toMatchObject({ ok: true, value: { dryRun: true, blockingIssues: [], counts: { projects: 7, tasks: 12, workLogs: 6 } } });
      if (result.ok) expect(result.value.epicProposals).toHaveLength(3);
    }
    expect(mock.apiFor).not.toHaveBeenCalled();
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('applies actual typed Taskoid requests in order and has zero duplicates across receipt reloads', async () => {
    const mock = mockTaskoid();
    const fetchImpl = unexpectedFetch();
    const first = memoryReceipts();
    const result = await runTodoistImport(options({ commit: true }), { apiFor: mock.apiFor, receipts: first, fetchImpl });
    expect(result).toMatchObject({ ok: true, value: { dryRun: false, counts: { tasks: 12, projects: 7, workLogs: 6 } } });
    expect(mock.writes.slice(0, 7).every(({ path }) => path === API_PATHS.projectCreate)).toBe(true);
    expect(mock.writes.filter(({ path }) => path === API_PATHS.statusCreate).map(({ body }) => body['name'])).toEqual(['Blocked', 'Blocked', 'Blocked']);
    const receipts = memoryReceipts(first.read());
    const data = receipts.read();
    const taskInput = (sourceId: string) => mock.writes.find(({ key }) => key === `todoist:v1:task:${sourceId}`)?.body ?? {};
    expect(taskInput('root')).toMatchObject({
      sectionId: data.markers['todoist:v1:section:t-issues'], labelIds: [data.markers['todoist:v1:label:label-test']],
      priority: 1, due: { kind: 'instant', at: '2026-12-05T09:00:00.000Z', tz: 'Europe/Warsaw' }, deadline: { kind: 'date', date: '2026-12-08' },
      externalRefs: [{ source: 'todoist', id: 'root' }],
    });
    expect(taskInput('child-a')).toMatchObject({ parentId: data.markers['todoist:v1:task:root'], priority: 2 });
    expect(taskInput('child-b')).toMatchObject({ parentId: data.markers['todoist:v1:task:root'], priority: 3, blocked: true });
    expect(taskInput('grandchild')).toMatchObject({ parentId: data.markers['todoist:v1:task:child-a'], priority: 4, allowTerminal: true });
    const audit = mock.writes.find(({ key }) => key === 'todoist:v1:comment:audit');
    expect(audit?.path).toMatch(/^\/api\/v1\/tasks\/tsk_[^/]+\/imported-audit-events$/u);
    expect(audit?.body).toMatchObject({ events: [{ sourceId: 'todoist:comment:audit', at: '2026-11-29T10:00:00Z' }] });
    expect(mock.writes.find(({ key }) => key === 'todoist:v1:comment:discussion')?.body['body']).toContain('"kind":"discussion"');
    expect(mock.writes.find(({ key }) => key === 'todoist:v1:worklog:together:claude-code:session-101')?.body).toMatchObject({
      t3ThreadId: 'thread-101', resume: { executable: 'claude', args: ['--resume', 'session-101'] }, endedAt: '2026-12-01T09:30:00.000Z',
    });
    expect(mock.writes.find(({ key }) => key === 'todoist:v1:worklog-event:todoist:comment:condensed')?.body).toMatchObject({
      eventName: 'imported_note', data: { sourceKey: 'todoist:comment:condensed', text: '2026-11-29/30 · topic: moved older tests\nMore history.' },
    });
    const before = mock.fetchImpl.mock.calls.length;
    const retry = await runTodoistImport(options({ commit: true }), { apiFor: mock.apiFor, receipts, fetchImpl });
    expect(retry).toMatchObject({ ok: true, value: { counts: { projects: 0, statuses: 0, tasks: 0, comments: 0, workLogs: 0, workLogEvents: 0 } } });
    expect(mock.fetchImpl).toHaveBeenCalledTimes(before);
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('keeps the receipts of a first import in a 0600 file that makes a retry from a fresh reload write nothing', async () => {
    const folder = mkdtempSync(join(tmpdir(), 'taskoid-import-'));
    try {
      const file = todoistReceiptFile('https://mock.taskoid.test', 'test', folder);
      const source = record.parse(JSON.parse(await readFile(fixture, 'utf8')));
      const ofHome = (list: string, field: string) => z.array(record).parse(source[list]).filter((item) => item[field] === 'home');
      const text = JSON.stringify({ ...source, projects: ofHome('projects', 'id'), sections: ofHome('sections', 'project_id'), tasks: ofHome('tasks', 'project_id'), comments: [] });
      const mock = mockTaskoid();
      const deps = { apiFor: mock.apiFor, fetchImpl: unexpectedFetch(), readText: async () => text };
      const result = await runTodoistImport(options({ commit: true }), { ...deps, receipts: fileTodoistImportReceipts(file) });
      expect(result).toMatchObject({ ok: true, value: { dryRun: false, counts: { projects: 1, tasks: 1 } } });
      expect(mock.writes.map(({ key }) => key)).toEqual(['todoist:v1:project:home', 'todoist:v1:section:h-buy', 'todoist:v1:label:label-test', 'todoist:v1:task:h-one']);
      expect(statSync(file).mode & 0o777).toBe(0o600);
      const reloaded = fileTodoistImportReceipts(file);
      expect(Object.keys(reloaded.read().markers)).toEqual(expect.arrayContaining(mock.writes.map(({ key }) => key)));
      expect(reloaded.read().pending).toEqual({});
      const before = mock.fetchImpl.mock.calls.length;
      const retry = await runTodoistImport(options({ commit: true }), { ...deps, receipts: reloaded });
      expect(retry).toMatchObject({ ok: true, value: { counts: { projects: 0, statuses: 0, tasks: 0 } } });
      expect(mock.fetchImpl).toHaveBeenCalledTimes(before);
    } finally { rmSync(folder, { recursive: true, force: true }); }
  });

  it('resumes an interrupted import with the same keys and rejects a different workspace before any pending write', async () => {
    const receipts = memoryReceipts();
    const mock = mockTaskoid({ failOnce: 'todoist:v1:task:child-b' });
    const base = { apiFor: mock.apiFor, receipts, fetchImpl: unexpectedFetch() };
    const result = await runTodoistImport(options({ commit: true }), base);
    expect(result).toMatchObject({ ok: false, error: { code: 'unavailable', message: expect.stringContaining('todoist:v1:task:child-b') } });
    expect(receipts.read().markers['todoist:v1:task:child-a']).toBeDefined();
    expect(receipts.read().markers['todoist:v1:task:child-b']).toBeUndefined();
    const different = mockTaskoid({ workspace: id('wsp', 5) });
    await expect(runTodoistImport(options({ commit: true }), { ...base, apiFor: different.apiFor })).resolves.toMatchObject({ ok: false, error: { code: 'conflict' } });
    expect(different.writes).toEqual([]);
    await expect(runTodoistImport(options({ commit: true }), base)).resolves.toMatchObject({ ok: true, value: { counts: { tasks: 2, subtasks: 2 } } });
    expect(mock.writes.map(({ key }) => key)).toEqual(expect.arrayContaining(['todoist:v1:task:child-b', 'todoist:v1:task:grandchild']));
  });

  it('commits all proposals as one atomic batch with a deterministic key and persists its single revert audit ID', async () => {
    const receipts = memoryReceipts();
    const mock = mockTaskoid();
    const deps = { apiFor: mock.apiFor, fetchImpl: unexpectedFetch(), receipts };
    const revertAuditId = id('aud', 400);
    const committed = await runTodoistImport(options({ commit: true, proposeEpics: true }), deps);
    expect(committed).toMatchObject({ ok: true, value: { dryRun: false, revertAuditId } });
    const batches = mock.writes.filter(({ path }) => path === API_PATHS.epicBatch);
    expect(batches).toHaveLength(1);
    expect(mock.writes.at(-1)?.path).toBe(API_PATHS.epicBatch);
    const [batch] = batches;
    if (!batch) throw new Error('Missing epic batch');
    const { markers } = receipts.read();
    expect(batch.key).toMatch(/^todoist:v1:epic-batch:[a-f0-9]{64}$/u);
    expect(markers[batch.key]).toBe(revertAuditId);
    const proposals = z.array(record).parse(batch.body['proposals']);
    expect(proposals).toHaveLength(3);
    expect(proposals).toEqual(expect.arrayContaining([expect.objectContaining({
      name: 'Make release tests repeatable', projectId: expect.stringMatching(/^prj_/u), rootTaskIds: [markers['todoist:v1:task:root']],
    })]));
    for (const proposal of proposals) expect(markers[z.string().parse(proposal['key'])]).toMatch(/^epc_/u);
    const links = z.array(record).parse(batch.body['workLogLinks']);
    expect(links).toHaveLength(6);
    for (const link of links) expect(link).toEqual({ workLogId: expect.stringMatching(/^wl_/u), taskId: markers['todoist:v1:task:root'] });
    expect(new Set(links.map((link) => link['workLogId'])).size).toBe(6);
    const before = mock.fetchImpl.mock.calls.length;
    await expect(runTodoistImport(options({ commit: true, proposeEpics: true }), deps)).resolves.toMatchObject({ ok: true, value: { epicProposals: [], counts: { tasks: 0 } } });
    expect(mock.fetchImpl).toHaveBeenCalledTimes(before);
  });

  it('derives the same batch key on every run, and a retry after a lost response reconciles the created epics instead of duplicating them', async () => {
    const keys = [];
    for (const lose of [false, true]) {
      const receipts = memoryReceipts();
      const mock = mockTaskoid({ loseBatchResponse: lose });
      const deps = { apiFor: mock.apiFor, fetchImpl: unexpectedFetch(), receipts };
      const first = await runTodoistImport(options({ commit: true, proposeEpics: true }), deps);
      if (lose) {
        expect(first).toMatchObject({ ok: false, error: { code: 'unavailable' } });
        expect(Object.keys(receipts.read().markers).some((key) => key.startsWith('todoist:v1:epic-batch:'))).toBe(false);
        expect(receipts.read().markers['todoist:v1:task:root']).toBeDefined();
        const retry = await runTodoistImport(options({ commit: true, proposeEpics: true }), deps);
        expect(retry).toMatchObject({ ok: true, value: { counts: { tasks: 0 }, revertAuditId: id('aud', 400) } });
        if (retry.ok) expect(retry.value.recovered).toHaveLength(3);
        expect(Object.values(receipts.read().markers).filter((marker) => marker.startsWith('epc_'))).toHaveLength(3);
        expect(Object.values(receipts.read().markers)).toContain(id('aud', 400));
        expect(receipts.read().pending).toEqual({});
      } else expect(first).toMatchObject({ ok: true });
      const batchCalls = mock.fetchImpl.mock.calls.filter(([input]) => new URL(String(input)).pathname === API_PATHS.epicBatch);
      expect(batchCalls).toHaveLength(lose ? 2 : 1);
      expect(new Set(batchCalls.map(([, init]) => new Headers(init?.headers).get('idempotency-key'))).size).toBe(1);
      expect(mock.epics).toHaveLength(3);
      expect(mock.writes.filter(({ path }) => path === API_PATHS.epicBatch)).toHaveLength(1);
      keys.push(mock.writes.find(({ path }) => path === API_PATHS.epicBatch)?.key);
    }
    expect(keys[0]).toBeDefined();
    expect(keys[1]).toBe(keys[0]);
  });

  it('records nothing for the batch when the server refuses it, and a retry sends the same key and body', async () => {
    const receipts = memoryReceipts();
    const probe = mockTaskoid();
    await runTodoistImport(options({ commit: true, proposeEpics: true }), { apiFor: probe.apiFor, fetchImpl: unexpectedFetch(), receipts: memoryReceipts() });
    const key = probe.writes.find(({ path }) => path === API_PATHS.epicBatch)?.key;
    if (key === undefined) throw new Error('Missing epic batch key');
    const mock = mockTaskoid({ failOnce: key });
    const deps = { apiFor: mock.apiFor, fetchImpl: unexpectedFetch(), receipts };
    await expect(runTodoistImport(options({ commit: true, proposeEpics: true }), deps)).resolves.toMatchObject({ ok: false, error: { code: 'unavailable' } });
    expect(receipts.read().markers[key]).toBeUndefined();
    expect(mock.writes.some(({ path }) => path === API_PATHS.epicBatch)).toBe(false);
    await expect(runTodoistImport(options({ commit: true, proposeEpics: true }), deps)).resolves.toMatchObject({ ok: true, value: { revertAuditId: id('aud', 400) } });
    expect(mock.writes.filter(({ path }) => path === API_PATHS.epicBatch).map((write) => write.key)).toEqual([key]);
  });

  it('previews proposed epics under --dry-run without any Taskoid call', async () => {
    const mock = mockTaskoid();
    const result = await runTodoistImport(options({ proposeEpics: true, commit: true, dryRun: true }), { apiFor: mock.apiFor, fetchImpl: unexpectedFetch(), receipts: memoryReceipts() });
    expect(result).toMatchObject({ ok: true, value: { dryRun: true, epicProposals: expect.arrayContaining([expect.objectContaining({ name: 'Make release tests repeatable' })]) } });
    expect(result.ok && 'revertAuditId' in result.value).toBe(false);
    expect(mock.apiFor).not.toHaveBeenCalled();
  });

  it('validates all Taskoid payloads before writing any operation', async () => {
    const fixtureData = record.parse(JSON.parse(await readFile(fixture, 'utf8')));
    const tasks = z.array(record).parse(fixtureData['tasks']);
    const readText = async () => JSON.stringify({ ...fixtureData, tasks: tasks.map((task) => task['id'] === 'root' ? { ...task, content: 'a'.repeat(501) } : task) });
    const mock = mockTaskoid();
    await expect(runTodoistImport(options({ commit: true }), { apiFor: mock.apiFor, receipts: memoryReceipts(), fetchImpl: unexpectedFetch(), readText })).resolves.toMatchObject({
      ok: false, error: { code: 'validation', details: [expect.stringContaining('todoist:v1:task:root (title)')] },
    });
    expect(mock.apiFor).not.toHaveBeenCalled();
  });

  it.each([
    'todoist:v1:project:camper', 'todoist:v1:section:t-issues', 'todoist:v1:comment:discussion', 'todoist:v1:task:child-a',
    'todoist:v1:worklog:together:codex:session-099', 'todoist:v1:worklog-event:todoist:comment:current',
  ])('recovers the write %s whose response was lost from the live Taskoid lists instead of writing it twice', async (lost) => {
    const receipts = memoryReceipts();
    const mock = mockTaskoid({ loseResponse: lost });
    const deps = { apiFor: mock.apiFor, receipts, fetchImpl: unexpectedFetch() };
    await expect(runTodoistImport(options({ commit: true }), deps)).resolves.toMatchObject({ ok: false, error: { code: 'unavailable' } });
    expect(receipts.read().pending[lost]).toBeDefined();
    expect(receipts.read().markers[lost]).toBeUndefined();
    const retry = await runTodoistImport(options({ commit: true }), deps);
    expect(retry).toMatchObject({ ok: true, value: { recovered: [lost] } });
    expect(mock.writes.filter(({ key }) => key === lost)).toHaveLength(1);
    expect(receipts.read().pending[lost]).toBeUndefined();
    expect(receipts.read().markers[lost]).toMatch(/^(prj|sec|cmt|tsk|wl)_/u);
  });

  it('falls back to reconciling the created epics when the pending batch receipt has expired', async () => {
    const receipts = memoryReceipts();
    const mock = mockTaskoid({ loseBatchResponse: true, expireBatchReplay: true });
    const deps = { apiFor: mock.apiFor, fetchImpl: unexpectedFetch(), receipts };
    await expect(runTodoistImport(options({ commit: true, proposeEpics: true }), deps)).resolves.toMatchObject({ ok: false, error: { code: 'unavailable' } });
    expect(Object.keys(receipts.read().pending).some((key) => key.startsWith('todoist:v1:epic-batch:'))).toBe(true);
    mock.failNextAudit();
    await expect(runTodoistImport(options({ commit: true, proposeEpics: true }), deps)).resolves.toMatchObject({ ok: false, error: { code: 'unavailable' } });
    expect(Object.keys(receipts.read().pending).some((key) => key.startsWith('todoist:v1:epic-batch:'))).toBe(true);
    expect(Object.values(receipts.read().markers).some((marker) => marker.startsWith('epc_'))).toBe(false);
    const retry = await runTodoistImport(options({ commit: true, proposeEpics: true }), deps);
    const revertAuditId = id('aud', 400);
    expect(retry).toMatchObject({ ok: true, value: { revertAuditId } });
    expect(retry.ok && retry.value.revertAuditId).toMatch(/^aud_/u);
    if (retry.ok) expect(retry.value.recovered).toHaveLength(3);
    expect(mock.epics).toHaveLength(3);
    const batchKey = mock.writes.find(({ path }) => path === API_PATHS.epicBatch)?.key ?? '';
    expect(receipts.read().markers[batchKey]).toBe(revertAuditId);
    expect(receipts.read().pending).toEqual({});
  });

  it('keys every update by a persisted revision so A, B, A never replays a stale receipt, and a crash retry reuses its key', async () => {
    const fixtureData = record.parse(JSON.parse(await readFile(fixture, 'utf8')));
    const tasks = z.array(record).parse(fixtureData['tasks']);
    const titled = (title: string) => async () => JSON.stringify({ ...fixtureData, tasks: tasks.map((task) => task['id'] === 'root' ? { ...task, content: title } : task) });
    const receipts = memoryReceipts();
    const mock = mockTaskoid({ loseUpdate: true });
    const deps = { apiFor: mock.apiFor, receipts, fetchImpl: unexpectedFetch() };
    await expect(runTodoistImport(options({ commit: true }), { ...deps, readText: titled('A') })).resolves.toMatchObject({ ok: true });
    await expect(runTodoistImport(options({ commit: true }), { ...deps, readText: titled('B') })).resolves.toMatchObject({ ok: false, error: { code: 'unavailable' } });
    expect(receipts.read().updates['todoist:v1:task:root']).toMatchObject({ revision: 1, pending: true });
    for (const title of ['B', 'A', 'B']) {
      await expect(runTodoistImport(options({ commit: true }), { ...deps, readText: titled(title) })).resolves.toMatchObject({ ok: true, value: { counts: { updates: 1 } } });
    }
    const sent = mock.fetchImpl.mock.calls.filter(([, init]) => init?.method === 'PATCH').map(([, init]) => new Headers(init?.headers).get('idempotency-key'));
    expect(sent).toHaveLength(4);
    expect(sent[1]).toBe(sent[0]);
    expect(new Set(sent).size).toBe(3);
    expect(receipts.read().updates['todoist:v1:task:root']).toEqual({ revision: 3, digest: expect.stringMatching(/^[a-f0-9]{64}$/u), pending: false });
    expect(mock.tasks.get(String(receipts.read().markers['todoist:v1:task:root']))).toMatchObject({ title: 'B' });
  });

  it('converges A, then a B whose response was lost after the server applied it, then A back to A on the server and confirms it', async () => {
    const fixtureData = record.parse(JSON.parse(await readFile(fixture, 'utf8')));
    const tasks = z.array(record).parse(fixtureData['tasks']);
    const titled = (title: string) => async () => JSON.stringify({ ...fixtureData, tasks: tasks.map((task) => task['id'] === 'root' ? { ...task, content: title } : task) });
    const receipts = memoryReceipts();
    const mock = mockTaskoid({ loseUpdate: true });
    const deps = { apiFor: mock.apiFor, receipts, fetchImpl: unexpectedFetch() };
    await expect(runTodoistImport(options({ commit: true }), { ...deps, readText: titled('A') })).resolves.toMatchObject({ ok: true });
    const rootId = String(receipts.read().markers['todoist:v1:task:root']);
    await expect(runTodoistImport(options({ commit: true }), { ...deps, readText: titled('B') })).resolves.toMatchObject({ ok: false, error: { code: 'unavailable' } });
    expect(mock.tasks.get(rootId)).toMatchObject({ title: 'B' });
    await expect(runTodoistImport(options({ commit: true }), { ...deps, readText: titled('A') })).resolves.toMatchObject({
      ok: true, value: { updates: [{ key: 'todoist:v1:task:root', fields: ['title'] }] },
    });
    expect(mock.tasks.get(rootId)).toMatchObject({ title: 'A' });
    expect(receipts.read().updates['todoist:v1:task:root']).toEqual({ revision: 2, digest: expect.stringMatching(/^[a-f0-9]{64}$/u), pending: false });
    await expect(runTodoistImport(options({ commit: true }), { ...deps, readText: titled('A') })).resolves.toMatchObject({ ok: true, value: { counts: { updates: 0 } } });
  });

  it('recovers a lost work log only from a log with the same agent, installation and session identity', async () => {
    const lost = 'todoist:v1:worklog:together:codex:session-099';
    const receipts = memoryReceipts();
    const mock = mockTaskoid({ loseResponse: lost });
    const ours = 'todoist-import:todoist:v1:project:together';
    const foreign = [workLog({ agentId: 'someone-else' }, id('wl', 900), 'codex', 'session-099'), workLog({ agentId: ours, installationId: id('ins', 1) }, id('wl', 901), 'codex', 'session-099')];
    for (const log of foreign) mock.storedLogs.set(log.id, log);
    const deps = { apiFor: mock.apiFor, receipts, fetchImpl: unexpectedFetch() };
    await expect(runTodoistImport(options({ commit: true }), deps)).resolves.toMatchObject({ ok: false, error: { code: 'unavailable' } });
    await expect(runTodoistImport(options({ commit: true }), deps)).resolves.toMatchObject({ ok: true, value: { recovered: [lost] } });
    const marker = String(receipts.read().markers[lost]);
    expect(foreign.map((log) => log.id)).not.toContain(marker);
    expect(mock.storedLogs.get(marker)).toMatchObject({ agentId: ours, installationId: null, nativeSessionId: 'session-099' });
    expect(mock.writes.filter(({ key }) => key === lost)).toHaveLength(1);
  });

  it('recovers a lost work log event that is no longer among the 200 latest events without writing it twice, even after its text changed', async () => {
    const lost = 'todoist:v1:worklog-event:todoist:comment:current';
    const fixtureData = record.parse(JSON.parse(await readFile(fixture, 'utf8')));
    const edited = async () => JSON.stringify({
      ...fixtureData, comments: z.array(record).parse(fixtureData['comments']).map((comment) => comment['id'] === 'current' ? { ...comment, content: String(comment['content']).replace('Ran tests', 'Ran all tests') } : comment),
    });
    const receipts = memoryReceipts();
    const mock = mockTaskoid({ loseResponse: lost });
    const deps = { apiFor: mock.apiFor, receipts, fetchImpl: unexpectedFetch() };
    await expect(runTodoistImport(options({ commit: true }), deps)).resolves.toMatchObject({ ok: false, error: { code: 'unavailable' } });
    const ours = (event: Record<string, unknown>) => String(event['sourceEventId']).startsWith('todoist:comment:current:part:');
    const [logId, events] = [...mock.storedEvents].find(([, logged]) => logged.some(ours)) ?? [];
    if (logId === undefined || events === undefined) throw new Error('Missing the lost event');
    mock.storedEvents.set(logId, [...events, ...Array.from({ length: 250 }, (_, i) => ({ sourceEventId: `agent-${i}`, eventName: 'turn.end', occurredAt: at, data: {}, receivedAt: at }))]);
    const posts = () => mock.fetchImpl.mock.calls.filter(([, init]) => init?.method === 'POST' && new Headers(init.headers).get('idempotency-key') === lost);
    expect(posts()).toHaveLength(1);
    await expect(runTodoistImport(options({ commit: true }), { ...deps, readText: edited })).resolves.toMatchObject({ ok: true });
    expect(posts()).toHaveLength(1);
    expect(mock.storedEvents.get(logId)?.filter(ours)).toHaveLength(events.filter(ours).length);
    expect(receipts.read().pending[lost]).toBeUndefined();
    expect(receipts.read().markers[lost]).toBe(logId);
  });

  it('moves an existing parent to another project before creating a new subtask under it', async () => {
    const fixtureData = record.parse(JSON.parse(await readFile(fixture, 'utf8')));
    const tasks = z.array(record).parse(fixtureData['tasks']);
    const receipts = memoryReceipts();
    const mock = mockTaskoid();
    const deps = { apiFor: mock.apiFor, receipts, fetchImpl: unexpectedFetch() };
    await expect(runTodoistImport(options({ commit: true }), deps)).resolves.toMatchObject({ ok: true });
    const moved = async () => JSON.stringify({ ...fixtureData, tasks: [
      ...tasks.map((task) => task['id'] === 'c-one' ? { ...task, project_id: 'strzelectwo', section_id: 's-backlog' } : task),
      { id: 'c-new', project_id: 'strzelectwo', parent_id: 'c-one', content: 'Check backups', priority: 1 },
    ] });
    await expect(runTodoistImport(options({ commit: true }), { ...deps, readText: moved })).resolves.toMatchObject({ ok: true, value: { counts: { tasks: 1, updates: 1 } } });
    const { markers } = receipts.read();
    const parentId = String(markers['todoist:v1:task:c-one']);
    expect(mock.tasks.get(String(markers['todoist:v1:task:c-new']))).toMatchObject({ parentId, projectId: markers['todoist:v1:project:strzelectwo'] });
    const order = mock.writes.map(({ key, path }) => key === 'todoist:v1:task:c-new' ? 'create' : path === `/api/v1/tasks/${parentId}` ? 'move' : null).filter(Boolean);
    expect(order).toEqual(['move', 'create']);
  });

  it('completes existing subtasks before their existing parent in one import', async () => {
    const fixtureData = record.parse(JSON.parse(await readFile(fixture, 'utf8')));
    const tasks = z.array(record).parse(fixtureData['tasks']);
    const receipts = memoryReceipts();
    const mock = mockTaskoid();
    const deps = { apiFor: mock.apiFor, receipts, fetchImpl: unexpectedFetch() };
    await expect(runTodoistImport(options({ commit: true }), deps)).resolves.toMatchObject({ ok: true });
    const family = ['root', 'child-a', 'child-b'];
    const completed = async () => JSON.stringify({ ...fixtureData, tasks: tasks.map((task) => family.includes(String(task['id'])) ? { ...task, checked: true, completed_at: '2026-12-06T10:00:00Z' } : task) });
    await expect(runTodoistImport(options({ commit: true }), { ...deps, readText: completed })).resolves.toMatchObject({ ok: true, value: { counts: { updates: 3 } } });
    const { markers, updates } = receipts.read();
    const ids = new Map(family.map((key) => [`/api/v1/tasks/${String(markers[`todoist:v1:task:${key}`])}`, key]));
    expect(mock.writes.filter(({ key }) => key.startsWith('todoist:v1:update:')).map(({ path }) => ids.get(path))).toEqual(['child-a', 'child-b', 'root']);
    const done = mock.statusIds.get(`${String(markers['todoist:v1:project:together'])}:Done`);
    for (const key of family) {
      expect(mock.tasks.get(String(markers[`todoist:v1:task:${key}`]))).toMatchObject({ statusId: done });
      expect(updates[`todoist:v1:task:${key}`]).toMatchObject({ pending: false });
      expect(receipts.read().completed[`todoist:v1:task:${key}`]).toBe('2026-12-06T10:00:00.000Z');
    }
  });

  it('moves a task across projects and parents and reopens a task completed in Todoist into the default open status', async () => {
    const fixtureData = record.parse(JSON.parse(await readFile(fixture, 'utf8')));
    const tasks = z.array(record).parse(fixtureData['tasks']);
    const edit = (changes: Record<string, Record<string, unknown>>) => async () => JSON.stringify({ ...fixtureData, tasks: tasks.map((task) => ({ ...task, ...changes[String(task['id'])] })) });
    const receipts = memoryReceipts();
    const mock = mockTaskoid();
    const deps = { apiFor: mock.apiFor, receipts, fetchImpl: unexpectedFetch() };
    const completed = { section_id: 't-issues', checked: true, completed_at: '2026-11-20T10:00:00Z' };
    await expect(runTodoistImport(options({ commit: true }), { ...deps, readText: edit({ grandchild: completed }) })).resolves.toMatchObject({ ok: true });
    const moved = await runTodoistImport(options({ commit: true }), {
      ...deps, readText: edit({ 'c-one': { project_id: 'strzelectwo', section_id: 's-backlog' }, 'child-b': { parent_id: 'child-a' }, grandchild: { section_id: 't-issues' } }),
    });
    expect(moved).toMatchObject({ ok: true, value: { counts: { updates: 3 } } });
    const { markers } = receipts.read();
    const patches = new Map(mock.writes.filter(({ key }) => key.startsWith('todoist:v1:update:')).map(({ path, body }) => [path, body]));
    expect(patches.get(`/api/v1/tasks/${String(markers['todoist:v1:task:c-one'])}`)).toEqual({
      projectId: markers['todoist:v1:project:strzelectwo'], statusId: markers['todoist:v1:status:strzelectwo:backlog'],
    });
    expect(patches.get(`/api/v1/tasks/${String(markers['todoist:v1:task:child-b'])}`)).toEqual({ parentId: markers['todoist:v1:task:child-a'] });
    const reopened = mock.statusIds.get(`${String(markers['todoist:v1:project:together'])}:In progress`);
    expect(reopened).toBeDefined();
    expect(patches.get(`/api/v1/tasks/${String(markers['todoist:v1:task:grandchild'])}`)).toEqual({ statusId: reopened });
    expect(receipts.read().completed['todoist:v1:task:grandchild']).toBeUndefined();
  });

  it('keeps tasks completed before a narrowed --completed-since window, and their comments, out of the deleted-in-source report', async () => {
    const fixtureData = record.parse(JSON.parse(await readFile(fixture, 'utf8')));
    const tasks = z.array(record).parse(fixtureData['tasks']);
    const comments = z.array(record).parse(fixtureData['comments']);
    const old = async () => JSON.stringify({
      ...fixtureData, tasks: tasks.map((task) => task['id'] === 'h-one' ? { ...task, checked: true, completed_at: '2026-06-01T10:00:00Z' } : task),
      comments: [...comments, { id: 'h-note', task_id: 'h-one', content: 'Bought it.', posted_at: '2026-06-01T09:00:00Z', posted_uid: 'account-2' }],
    });
    const narrowed = async () => JSON.stringify({ ...fixtureData, tasks: tasks.filter((task) => task['id'] !== 'h-one') });
    const receipts = memoryReceipts();
    const deps = { apiFor: mockTaskoid().apiFor, receipts, fetchImpl: unexpectedFetch() };
    await expect(runTodoistImport(options({ commit: true }), { ...deps, readText: old })).resolves.toMatchObject({ ok: true });
    expect(receipts.read().completed['todoist:v1:task:h-one']).toBe('2026-06-01T10:00:00.000Z');
    expect(receipts.read().commentTasks['todoist:v1:comment:h-note']).toBe('todoist:v1:task:h-one');
    const kept = await runTodoistImport(options({ dryRun: true, completedSince: '2026-09-01' }), { ...deps, readText: narrowed });
    expect(kept).toMatchObject({ ok: true });
    if (kept.ok) expect(kept.value.deletedInSource.filter((key) => key.includes('h-'))).toEqual([]);
    const wide = await runTodoistImport(options({ dryRun: true }), { ...deps, readText: narrowed });
    if (wide.ok) expect(wide.value.deletedInSource).toEqual(expect.arrayContaining(['todoist:v1:task:h-one', 'todoist:v1:comment:h-note']));
    expect(wide.ok).toBe(true);
  });

  it('patches only the fields changed in Todoist since the last import and baselines a ledger without field digests', async () => {
    const fixtureData = record.parse(JSON.parse(await readFile(fixture, 'utf8')));
    const tasks = z.array(record).parse(fixtureData['tasks']);
    const renamed = async () => JSON.stringify({ ...fixtureData, tasks: tasks.map((task) => task['id'] === 'root' ? { ...task, content: 'Renamed in Todoist' } : task) });
    const receipts = memoryReceipts();
    const mock = mockTaskoid();
    const deps = { apiFor: mock.apiFor, receipts, fetchImpl: unexpectedFetch() };
    await expect(runTodoistImport(options({ commit: true }), deps)).resolves.toMatchObject({ ok: true });
    const rootId = receipts.read().markers['todoist:v1:task:root'];
    const preview = await runTodoistImport(options({ dryRun: true }), { ...deps, readText: renamed });
    expect(preview).toMatchObject({ ok: true, value: { counts: { updates: 1, tasks: 0 }, updates: [{ key: 'todoist:v1:task:root', fields: ['title'] }] } });
    const updated = await runTodoistImport(options({ commit: true }), { ...deps, readText: renamed });
    expect(updated).toMatchObject({ ok: true, value: { counts: { updates: 1 } } });
    const patch = mock.writes.find(({ key }) => key.startsWith('todoist:v1:update:'));
    expect(patch).toMatchObject({ path: `/api/v1/tasks/${String(rootId)}`, body: { title: 'Renamed in Todoist' } });
    await expect(runTodoistImport(options({ commit: true }), { ...deps, readText: renamed })).resolves.toMatchObject({ ok: true, value: { counts: { updates: 0 } } });

    const legacy = memoryReceipts({ ...receipts.read(), fields: {} });
    const writes = mock.writes.length;
    await expect(runTodoistImport(options({ commit: true }), { ...deps, receipts: legacy, readText: async () => JSON.stringify(fixtureData) })).resolves.toMatchObject({
      ok: true, value: { counts: { updates: 0 } },
    });
    expect(mock.writes).toHaveLength(writes);
    expect(legacy.read().fields['todoist:v1:task:root']).toMatchObject({ title: expect.stringMatching(/^[a-f0-9]{64}$/u) });
  });

  it('skips shared Todoist projects unless --include-shared is given', async () => {
    const result = await runTodoistImport(options({ dryRun: true, includeShared: false }), { apiFor: mockTaskoid().apiFor, receipts: memoryReceipts(), fetchImpl: unexpectedFetch() });
    expect(result).toMatchObject({ ok: true, value: { counts: { projects: 4 } } });
    if (result.ok) expect(result.value.skippedSharedProjects.map(({ id: projectId }) => projectId).sort()).toEqual(['camper', 'life', 'together']);
  });

  it('blocks a commit whose epic proposals exceed the atomic batch limit before any write', async () => {
    const fixtureData = record.parse(JSON.parse(await readFile(fixture, 'utf8')));
    const extra = Array.from({ length: 101 }, (_, i) => [
      { id: `bulk-${i}`, project_id: 'home', content: `Bulk root ${i}`, priority: 1 },
      { id: `bulk-${i}-a`, project_id: 'home', parent_id: `bulk-${i}`, content: 'A', priority: 1 },
      { id: `bulk-${i}-b`, project_id: 'home', parent_id: `bulk-${i}`, content: 'B', priority: 1 },
    ]).flat();
    const readText = async () => JSON.stringify({ ...fixtureData, tasks: [...z.array(record).parse(fixtureData['tasks']), ...extra] });
    const mock = mockTaskoid();
    const result = await runTodoistImport(options({ commit: true, proposeEpics: true }), { apiFor: mock.apiFor, receipts: memoryReceipts(), fetchImpl: unexpectedFetch(), readText });
    expect(result).toMatchObject({ ok: false, error: { code: 'validation', details: expect.arrayContaining([expect.stringContaining('epic batch (proposals)')]) } });
    expect(mock.apiFor).not.toHaveBeenCalled();
  });

  it('refuses symbolic links, FIFOs and a symlinked receipts directory without reading them', async () => {
    const folder = mkdtempSync(join(tmpdir(), 'taskoid-unsafe-'));
    try {
      const link = join(folder, 'fixture-link.json');
      symlinkSync(fixture, link);
      const fifo = join(folder, 'fixture.fifo');
      execFileSync('mkfifo', [fifo]);
      const deps = { apiFor: mockTaskoid().apiFor, receipts: memoryReceipts(), fetchImpl: unexpectedFetch() };
      for (const path of [link, fifo]) {
        await expect(runTodoistImport({ ...todoistImportOptionsSchema.parse({ fixture: path }), dryRun: true }, deps)).resolves.toMatchObject({
          ok: false, error: { code: 'validation', message: expect.stringMatching(/symbolic link|not a regular file/u) },
        });
      }
      const tokenLink = join(folder, 'token');
      symlinkSync(fifo, tokenLink);
      await expect(runTodoistImport({ ...todoistImportOptionsSchema.parse({ tokenFile: tokenLink }), dryRun: true }, deps)).resolves.toMatchObject({
        ok: false, error: { code: 'validation', message: expect.stringContaining('symbolic link') },
      });
      const home = join(folder, 'home');
      mkdirSync(join(home, 'real'), { recursive: true });
      mkdirSync(join(home, '.config', 'taskoid'), { recursive: true });
      symlinkSync(join(home, 'real'), join(home, '.config', 'taskoid', 'todoist-import'));
      const receipts = fileTodoistImportReceipts(todoistReceiptFile('https://mock.taskoid.test', 'test', home));
      await expect(runTodoistImport(options({ dryRun: true }), { ...deps, receipts })).resolves.toMatchObject({
        ok: false, error: { code: 'validation', message: expect.stringContaining('Refusing an unsafe local import file') },
      });
    } finally { rmSync(folder, { recursive: true, force: true }); }
  });

  it('replays a legacy pending update without a field list with its original fields only, and refuses one whose source changed since', async () => {
    const key = 'todoist:v1:task:root';
    const receipts = memoryReceipts();
    const mock = mockTaskoid({ loseUpdate: true });
    const deps = { apiFor: mock.apiFor, receipts, fetchImpl: unexpectedFetch() };
    await expect(runTodoistImport(options({ commit: true }), { ...deps, readText: await retitled('root', 'A') })).resolves.toMatchObject({ ok: true });
    await expect(runTodoistImport(options({ commit: true }), { ...deps, readText: await retitled('root', 'B') })).resolves.toMatchObject({ ok: false, error: { code: 'unavailable' } });
    const data = receipts.read();
    const entry = data.updates[key];
    if (entry === undefined) throw new Error('Missing the pending update');
    const legacy = { ...data, updates: { ...data.updates, [key]: { revision: entry.revision, digest: entry.digest, pending: true } } };
    const rootId = String(data.markers[key]);
    mock.tasks.set(rootId, { ...mock.tasks.get(rootId), description: 'Edited in Taskoid' });
    const lost = patches(mock).at(-1);
    expect(lost?.body).toEqual({ title: 'B' });

    const changed = memoryReceipts(legacy);
    const preview = await runTodoistImport(options({ dryRun: true }), { ...deps, receipts: changed, readText: await retitled('root', 'C') });
    expect(preview).toMatchObject({ ok: true, value: { blockingIssues: [expect.stringContaining('"pending": false')] } });
    if (preview.ok) expect(preview.value.blockingIssues.join('\n')).not.toMatch(/remove|delete/iu);
    const refused = await runTodoistImport(options({ commit: true }), { ...deps, receipts: changed, readText: await retitled('root', 'C') });
    expect(refused).toMatchObject({ ok: false, error: { code: 'conflict', message: expect.stringContaining(key) } });
    if (!refused.ok) expect(refused.error.message).toMatch(/"pending": false[^]*"revision"/u);
    if (!refused.ok) expect(refused.error.message).not.toMatch(/remove|delete/iu);
    expect(patches(mock)).toHaveLength(1);
    expect(mock.tasks.get(rootId)).toMatchObject({ title: 'B', description: 'Edited in Taskoid' });
    expect(changed.read().updates[key]).toEqual(legacy.updates[key]);

    const unchanged = memoryReceipts(legacy);
    await expect(runTodoistImport(options({ commit: true }), { ...deps, receipts: unchanged, readText: await retitled('root', 'B') })).resolves.toMatchObject({
      ok: true, value: { updates: [{ key, fields: ['title'] }] },
    });
    expect(patches(mock).slice(1)).toEqual([{ path: lost?.path, key: lost?.key, body: { title: 'B' } }]);
    expect(mock.tasks.get(rootId)).toMatchObject({ title: 'B', description: 'Edited in Taskoid' });
    expect(unchanged.read().updates[key]).toEqual({ revision: entry.revision, digest: entry.digest, pending: false });
  });

  it('records a confirmed first pass of a completing update so a retry after the receipts expired only completes the task', async () => {
    const key = 'todoist:v1:task:c-two';
    const finished = await withTasks((tasks) => tasks.map((task) => task['id'] === 'c-two' ? { ...task, content: 'Renamed and done', checked: true, completed_at: '2026-12-06T10:00:00Z' } : task));
    const cases: { setup: MockSetup; pending: string[]; reported: string[]; leading: number; complete: number }[] = [
      { setup: { failMatching: /:complete$/u }, pending: ['statusId'], reported: ['statusId'], leading: 1, complete: 2 },
      { setup: { loseUpdate: true }, pending: ['statusId', 'title'], reported: ['statusId', 'title'], leading: 2, complete: 1 },
      { setup: { loseMatching: /:complete$/u }, pending: ['statusId'], reported: ['statusId'], leading: 1, complete: 2 },
      { setup: { loseUpdate: true, loseMatching: /:complete$/u }, pending: ['statusId', 'title'], reported: ['statusId'], leading: 2, complete: 2 },
    ];
    for (const { setup, pending, reported, leading, complete } of cases) {
      const receipts = memoryReceipts();
      const mock = mockTaskoid(setup);
      const deps = { apiFor: mock.apiFor, receipts, fetchImpl: unexpectedFetch() };
      await expect(runTodoistImport(options({ commit: true }), deps)).resolves.toMatchObject({ ok: true });
      await expect(runTodoistImport(options({ commit: true }), { ...deps, readText: finished })).resolves.toMatchObject({ ok: false, error: { code: 'unavailable' } });
      expect(receipts.read().updates[key]).toMatchObject({ pending: true, fields: pending });
      mock.expireUpdates();
      let result = await runTodoistImport(options({ commit: true }), { ...deps, readText: finished });
      for (let attempt = 0; !result.ok && attempt < 2; attempt += 1) {
        expect(result).toMatchObject({ ok: false, error: { code: 'unavailable' } });
        result = await runTodoistImport(options({ commit: true }), { ...deps, readText: finished });
      }
      expect(result).toMatchObject({ ok: true, value: { updates: [{ key, fields: reported }] } });
      const sent = patches(mock);
      const first = sent.filter((patch) => !patch.key.endsWith(':complete'));
      const last = sent.filter((patch) => patch.key.endsWith(':complete'));
      expect(first.map(({ body }) => body)).toEqual(Array.from({ length: leading }, () => ({ title: 'Renamed and done' })));
      expect(new Set(first.map((patch) => patch.key)).size).toBe(1);
      expect(last).toHaveLength(complete);
      expect(new Set(last.map((patch) => patch.key)).size).toBe(1);
      const { markers, updates, completed } = receipts.read();
      expect(mock.tasks.get(String(markers[key]))).toMatchObject({ title: 'Renamed and done', statusId: mock.statusIds.get(`${String(markers['todoist:v1:project:contabo'])}:Done`) });
      expect(updates[key]).toEqual({ revision: 1, digest: expect.stringMatching(/^[a-f0-9]{64}$/u), pending: false });
      expect(completed[key]).toBe('2026-12-06T10:00:00.000Z');
    }
  });

  it('sends a legacy pending update that also completes the task as one combined patch under its original key', async () => {
    const key = 'todoist:v1:task:c-two';
    const title = 'Renamed and done';
    const finished = await withTasks((tasks) => tasks.map((task) => task['id'] === 'c-two' ? { ...task, content: title, checked: true, completed_at: '2026-12-06T10:00:00Z' } : task));
    const receipts = memoryReceipts();
    const mock = mockTaskoid({ failMatching: /^todoist:v1:update:/u });
    const deps = { apiFor: mock.apiFor, receipts, fetchImpl: unexpectedFetch() };
    await expect(runTodoistImport(options({ commit: true }), deps)).resolves.toMatchObject({ ok: true });
    await expect(runTodoistImport(options({ commit: true }), { ...deps, readText: finished })).resolves.toMatchObject({ ok: false, error: { code: 'unavailable' } });
    const lost = patches(mock).at(-1);
    if (lost === undefined) throw new Error('Missing the refused patch');
    const data = receipts.read();
    const entry = data.updates[key];
    if (entry === undefined) throw new Error('Missing the pending update');
    const taskId = String(data.markers[key]);
    const body = taskUpdateInputSchema.parse({ title, statusId: mock.statusIds.get(`${String(data.markers['todoist:v1:project:contabo'])}:Done`) });
    await expect(mock.apiFor(lost.key).updateTask(taskId, body)).resolves.toMatchObject({ ok: true });
    const legacy = memoryReceipts({ ...data, updates: { ...data.updates, [key]: { revision: entry.revision, digest: entry.digest, pending: true } } });
    const before = patches(mock).length;
    await expect(runTodoistImport(options({ commit: true }), { ...deps, receipts: legacy, readText: finished })).resolves.toMatchObject({
      ok: true, value: { updates: [{ key, fields: ['statusId', 'title'] }] },
    });
    expect(patches(mock).slice(before)).toEqual([{ path: lost.path, key: lost.key, body }]);
    expect(mock.tasks.get(taskId)).toMatchObject(body);
    expect(legacy.read().updates[key]).toEqual({ revision: entry.revision, digest: entry.digest, pending: false });
  });

  it('reopens into the open status chosen before a lost response, even after the project default changed', async () => {
    const edit = (changes: Record<string, unknown>) => withTasks((tasks) => tasks.map((task) => task['id'] === 'grandchild' ? { ...task, ...changes } : task));
    const receipts = memoryReceipts();
    const mock = mockTaskoid();
    const deps = { apiFor: mock.apiFor, receipts, fetchImpl: unexpectedFetch() };
    await expect(runTodoistImport(options({ commit: true }), { ...deps, readText: await edit({ section_id: 't-issues', checked: true, completed_at: '2026-11-20T10:00:00Z' }) })).resolves.toMatchObject({ ok: true });
    const reopened = await edit({ section_id: 't-issues' });
    mock.loseNext(/^todoist:v1:update:/u);
    await expect(runTodoistImport(options({ commit: true }), { ...deps, readText: reopened })).resolves.toMatchObject({ ok: false, error: { code: 'unavailable' } });
    const { markers } = receipts.read();
    const inProgress = mock.statusIds.get(`${String(markers['todoist:v1:project:together'])}:In progress`);
    expect(receipts.read().updates['todoist:v1:task:grandchild']).toMatchObject({ pending: true, reopenStatusId: inProgress });
    mock.setDefaultStatus('Backlog');
    await expect(runTodoistImport(options({ commit: true }), { ...deps, readText: reopened })).resolves.toMatchObject({ ok: true, value: { counts: { updates: 1 } } });
    const sent = patches(mock).filter((patch) => patch.key.startsWith('todoist:v1:update:'));
    expect(sent).toHaveLength(2);
    expect(sent[1]).toEqual(sent[0]);
    expect(sent[0]?.body).toEqual({ statusId: inProgress });
    expect(receipts.read().updates['todoist:v1:task:grandchild']).toEqual({ revision: 1, digest: expect.stringMatching(/^[a-f0-9]{64}$/u), pending: false });
  });

  it('never settles a pending batch from an audit event with another key, another principal or a partial proposal map, nor without one', async () => {
    for (const batchAudit of ['foreign', 'drop', 'impostor', 'incomplete'] as const) {
      const receipts = memoryReceipts();
      const mock = mockTaskoid({ loseBatchResponse: true, expireBatchReplay: true, batchAudit });
      const deps = { apiFor: mock.apiFor, fetchImpl: unexpectedFetch(), receipts };
      await expect(runTodoistImport(options({ commit: true, proposeEpics: true }), deps)).resolves.toMatchObject({ ok: false, error: { code: 'unavailable' } });
      const { pending, pendingBatches } = receipts.read();
      const [batch] = Object.keys(pendingBatches);
      expect(pendingBatches[String(batch)]?.proposals).toHaveLength(3);
      await expect(runTodoistImport(options({ commit: true, proposeEpics: true }), deps)).resolves.toMatchObject({
        ok: false, error: { code: 'conflict', message: expect.stringContaining(String(batch)) },
      });
      expect(receipts.read()).toMatchObject({ pending, pendingBatches });
      expect(Object.values(receipts.read().markers).some((marker) => marker.startsWith('epc_') || marker.startsWith('aud_4'))).toBe(false);
      expect(batchWrites(mock)).toHaveLength(1);
    }
  });

  it('settles an interrupted batch by its own audit event before committing a new proposal under a new batch key', async () => {
    const receipts = memoryReceipts();
    const mock = mockTaskoid({ loseBatchResponse: true });
    const deps = { apiFor: mock.apiFor, fetchImpl: unexpectedFetch(), receipts };
    await expect(runTodoistImport(options({ commit: true, proposeEpics: true }), deps)).resolves.toMatchObject({ ok: false, error: { code: 'unavailable' } });
    const [first] = Object.keys(receipts.read().pendingBatches);
    const result = await runTodoistImport(options({ commit: true, proposeEpics: true }), { ...deps, readText: await withNewEpic() });
    expect(result).toMatchObject({ ok: true, value: { revertAuditId: id('aud', 401) } });
    if (result.ok) expect(result.value.recovered).toHaveLength(3);
    const [b1, b2] = batchWrites(mock);
    expect(b1?.key).toBe(first);
    expect(b2?.key).not.toBe(first);
    const { markers, pending, pendingBatches } = receipts.read();
    expect(z.array(record).parse(b2?.body['proposals'])).toEqual([expect.objectContaining({ rootTaskIds: [markers['todoist:v1:task:e-new']] })]);
    expect(markers[String(first)]).toBe(id('aud', 400));
    expect(markers[String(b2?.key)]).toBe(id('aud', 401));
    expect(pending).toEqual({});
    expect(pendingBatches).toEqual({});
    expect(mock.epics).toHaveLength(4);
  });

  it('leaves an interrupted batch untouched, without a Taskoid call, on a run without --propose-epics', async () => {
    const receipts = memoryReceipts();
    const mock = mockTaskoid({ loseBatchResponse: true });
    const deps = { apiFor: mock.apiFor, fetchImpl: unexpectedFetch(), receipts };
    await expect(runTodoistImport(options({ commit: true, proposeEpics: true }), deps)).resolves.toMatchObject({ ok: false, error: { code: 'unavailable' } });
    const before = receipts.read();
    const calls = mock.fetchImpl.mock.calls.length;
    await expect(runTodoistImport(options({ commit: true }), deps)).resolves.toMatchObject({ ok: true });
    expect(receipts.read()).toEqual(before);
    expect(mock.fetchImpl).toHaveBeenCalledTimes(calls);
    await expect(runTodoistImport(options({ commit: true, proposeEpics: true }), deps)).resolves.toMatchObject({ ok: true, value: { revertAuditId: id('aud', 400) } });
    expect(receipts.read()).toEqual(expect.objectContaining({ pending: {}, pendingBatches: {} }));
    expect(batchWrites(mock)).toHaveLength(1);
  });

  it('blocks a new proposal while an interrupted batch whose epics exist is missing from the audit log', async () => {
    const receipts = memoryReceipts();
    const mock = mockTaskoid({ loseBatchResponse: true, batchAudit: 'drop' });
    const deps = { apiFor: mock.apiFor, fetchImpl: unexpectedFetch(), receipts };
    await expect(runTodoistImport(options({ commit: true, proposeEpics: true }), deps)).resolves.toMatchObject({ ok: false, error: { code: 'unavailable' } });
    const [first] = Object.keys(receipts.read().pendingBatches);
    const writes = mock.writes.length;
    await expect(runTodoistImport(options({ commit: true, proposeEpics: true }), { ...deps, readText: await withNewEpic() })).resolves.toMatchObject({
      ok: false, error: { code: 'conflict', message: expect.stringContaining(String(first)) },
    });
    const { markers, pending, pendingBatches } = receipts.read();
    expect(pending[String(first)]).toBeDefined();
    expect(pendingBatches[String(first)]?.proposals).toHaveLength(3);
    expect(markers['todoist:v1:task:e-new']).toBeUndefined();
    expect(mock.writes).toHaveLength(writes);
    expect(Object.values(markers).some((marker) => marker.startsWith('epc_'))).toBe(false);
    expect(batchWrites(mock)).toHaveLength(1);
    expect(mock.epics).toHaveLength(3);
  });

  it('blocks a grown plan before any write when every epic of an interrupted batch missing from the audit log was renamed in Taskoid', async () => {
    const receipts = memoryReceipts();
    const mock = mockTaskoid({ loseBatchResponse: true, batchAudit: 'drop' });
    const deps = { apiFor: mock.apiFor, fetchImpl: unexpectedFetch(), receipts };
    await expect(runTodoistImport(options({ commit: true, proposeEpics: true }), deps)).resolves.toMatchObject({ ok: false, error: { code: 'unavailable' } });
    const [first] = Object.keys(receipts.read().pendingBatches);
    for (const [i, epic] of mock.epics.entries()) mock.epics[i] = { ...record.parse(epic), name: `Renamed in Taskoid ${String(i)}` };
    const writes = mock.writes.length;
    await expect(runTodoistImport(options({ commit: true, proposeEpics: true }), { ...deps, readText: await withNewEpic() })).resolves.toMatchObject({
      ok: false, error: { code: 'conflict', message: expect.stringContaining(String(first)) },
    });
    const { markers, pending } = receipts.read();
    expect(markers['todoist:v1:task:e-new']).toBeUndefined();
    expect(mock.writes).toHaveLength(writes);
    expect(Object.keys(pending)).toEqual([first]);
    expect(Object.values(markers).some((marker) => marker.startsWith('epc_'))).toBe(false);
    expect(mock.epics).toHaveLength(3);
  });

  const contaboOnly = async (extra: Record<string, unknown>[] = []) => {
    const data = record.parse(JSON.parse(await readFile(fixture, 'utf8')));
    const tasks = [...z.array(record).parse(data['tasks']).filter((task) => task['project_id'] === 'contabo'), ...extra];
    const text = JSON.stringify({ ...data, tasks, comments: z.array(record).parse(data['comments']).filter((comment) => tasks.some((task) => task['id'] === comment['task_id'])) });
    return async () => text;
  };
  const withNewOpenWork = () => contaboOnly([{ id: 'c-new', project_id: 'contabo', section_id: 'c-blocked', content: 'Cancel the backup plan', priority: 1 }]);
  const projectProposal = 'todoist:v1:epic:project:todoist:v1:project:contabo';

  it('blocks a retry before any write when the only proposal of an interrupted batch missing from the audit log gained an unimported root task', async () => {
    const receipts = memoryReceipts();
    const mock = mockTaskoid({ loseBatchResponse: true, batchAudit: 'drop' });
    const deps = { apiFor: mock.apiFor, fetchImpl: unexpectedFetch(), receipts };
    await expect(runTodoistImport(options({ commit: true, proposeEpics: true }), { ...deps, readText: await contaboOnly() })).resolves.toMatchObject({
      ok: false, error: { code: 'unavailable' },
    });
    const [first] = Object.keys(receipts.read().pendingBatches);
    expect(receipts.read().pendingBatches[String(first)]?.proposals).toEqual([projectProposal]);
    const readText = await withNewOpenWork();
    const preview = await runTodoistImport(options({ dryRun: true, proposeEpics: true }), { ...deps, readText });
    expect(preview).toMatchObject({ ok: true, value: { counts: { tasks: 1 }, epicProposals: [expect.objectContaining({ idempotencyKey: projectProposal })] } });
    const writes = mock.writes.length;
    await expect(runTodoistImport(options({ commit: true, proposeEpics: true }), { ...deps, readText })).resolves.toMatchObject({
      ok: false, error: { code: 'conflict', message: expect.stringContaining(String(first)) },
    });
    const { markers, pending } = receipts.read();
    expect(mock.writes).toHaveLength(writes);
    expect(markers['todoist:v1:task:c-new']).toBeUndefined();
    expect(Object.keys(pending)).toEqual([first]);
    expect(Object.values(markers).some((marker) => marker.startsWith('epc_'))).toBe(false);
    expect(batchWrites(mock)).toHaveLength(1);
    expect(mock.epics).toHaveLength(1);
  });

  it('settles an interrupted batch from its audit event before creating a new root task of its only proposal', async () => {
    const receipts = memoryReceipts();
    const mock = mockTaskoid({ loseBatchResponse: true });
    const deps = { apiFor: mock.apiFor, fetchImpl: unexpectedFetch(), receipts };
    await expect(runTodoistImport(options({ commit: true, proposeEpics: true }), { ...deps, readText: await contaboOnly() })).resolves.toMatchObject({
      ok: false, error: { code: 'unavailable' },
    });
    const [first] = Object.keys(receipts.read().pendingBatches);
    const calls = mock.fetchImpl.mock.calls.length;
    await expect(runTodoistImport(options({ commit: true, proposeEpics: true }), { ...deps, readText: await withNewOpenWork() })).resolves.toMatchObject({ ok: true });
    const paths = mock.fetchImpl.mock.calls.slice(calls).map(([input, init]) => `${String(init?.method)} ${new URL(String(input)).pathname}`);
    const audit = paths.indexOf(`GET ${API_PATHS.audit}`);
    const created = paths.findIndex((path) => path.startsWith('POST') && path.endsWith('/tasks'));
    expect(audit).toBeGreaterThanOrEqual(0);
    expect(created).toBeGreaterThan(audit);
    expect(paths).not.toContain(`POST ${API_PATHS.epicBatch}`);
    const { markers, pending, pendingBatches } = receipts.read();
    expect(markers[String(first)]).toBe(id('aud', 400));
    expect(markers['todoist:v1:task:c-new']).toMatch(/^tsk_/u);
    expect(markers[projectProposal]).toMatch(/^epc_/u);
    expect(pending).toEqual({});
    expect(pendingBatches).toEqual({});
    expect(batchWrites(mock)).toHaveLength(1);
    expect(mock.epics).toHaveLength(1);
  });

  it('stops a fresh --propose-epics import before any write when the token cannot read the audit log', async () => {
    const receipts = memoryReceipts();
    const mock = mockTaskoid();
    mock.forbidAudit();
    await expect(runTodoistImport(options({ commit: true, proposeEpics: true }), { apiFor: mock.apiFor, fetchImpl: unexpectedFetch(), receipts })).resolves.toMatchObject({
      ok: false, error: { code: 'forbidden' },
    });
    expect(mock.writes).toEqual([]);
    expect(receipts.read().markers).toEqual({});
    expect(receipts.read().pending).toEqual({});
  });

  it('resumes an interrupted batch by its retained receipt under the same key without reading the audit log', async () => {
    const receipts = memoryReceipts();
    const mock = mockTaskoid({ loseBatchResponse: true });
    const deps = { apiFor: mock.apiFor, fetchImpl: unexpectedFetch(), receipts };
    await expect(runTodoistImport(options({ commit: true, proposeEpics: true }), deps)).resolves.toMatchObject({ ok: false, error: { code: 'unavailable' } });
    const [batch] = Object.keys(receipts.read().pendingBatches);
    mock.forbidAudit();
    const calls = mock.fetchImpl.mock.calls.length;
    const result = await runTodoistImport(options({ commit: true, proposeEpics: true }), deps);
    expect(result).toMatchObject({ ok: true, value: { revertAuditId: id('aud', 400) } });
    if (result.ok) expect(result.value.recovered).toHaveLength(3);
    expect(receipts.read()).toEqual(expect.objectContaining({ pending: {}, pendingBatches: {} }));
    expect(receipts.read().markers[String(batch)]).toBe(id('aud', 400));
    expect(Object.values(receipts.read().markers).filter((marker) => marker.startsWith('epc_'))).toHaveLength(3);
    expect(mock.fetchImpl.mock.calls.slice(calls).some(([input]) => new URL(String(input)).pathname === API_PATHS.audit)).toBe(false);
    expect(batchWrites(mock)).toHaveLength(1);
    expect(mock.epics).toHaveLength(3);
  });

  it('updates the task tree before it replays an interrupted batch, so a subtask detached since is not linked to the epic', async () => {
    const first = await fullBatchKey();
    const receipts = memoryReceipts();
    const mock = mockTaskoid({ failOnce: first });
    const deps = { apiFor: mock.apiFor, fetchImpl: unexpectedFetch(), receipts };
    await expect(runTodoistImport(options({ commit: true, proposeEpics: true }), deps)).resolves.toMatchObject({ ok: false, error: { code: 'unavailable' } });
    expect(Object.keys(receipts.read().pendingBatches)).toEqual([first]);
    const detached = await withTasks((tasks) => tasks.map((task) => task['id'] === 'child-b' ? { ...task, parent_id: null } : task));
    const writes = mock.writes.length;
    const result = await runTodoistImport(options({ commit: true, proposeEpics: true }), { ...deps, readText: detached });
    expect(result).toMatchObject({ ok: true, value: { revertAuditId: id('aud', 400) } });
    const childB = receipts.read().markers['todoist:v1:task:child-b'];
    const root = receipts.read().markers['todoist:v1:task:root'];
    const later = mock.writes.slice(writes);
    const detach = later.findIndex(({ path, body }) => path === `/api/v1/tasks/${String(childB)}` && body['parentId'] === null);
    const batch = later.findIndex(({ path }) => path === API_PATHS.epicBatch);
    expect(detach).toBeGreaterThanOrEqual(0);
    expect(batch).toBeGreaterThan(detach);
    expect(batchWrites(mock).map(({ key }) => key)).toEqual([first]);
    expect(mock.tasks.get(String(childB))).toMatchObject({ parentId: null, epicId: null });
    expect(mock.tasks.get(String(root))?.['epicId']).toEqual(expect.stringMatching(/^epc_/u));
    expect(receipts.read()).toEqual(expect.objectContaining({ pending: {}, pendingBatches: {} }));
  });

  it('returns the conflict of a replayed interrupted batch without sending it a second time, with and without task updates', async () => {
    const first = await fullBatchKey();
    for (const readText of [undefined, await retitled('h-one', 'Buy two lamps')]) {
      const receipts = memoryReceipts();
      const mock = mockTaskoid({ failOnce: first, batchConflict: 'Workspace epic reference range is exhausted' });
      const deps = { apiFor: mock.apiFor, fetchImpl: unexpectedFetch(), receipts };
      await expect(runTodoistImport(options({ commit: true, proposeEpics: true }), deps)).resolves.toMatchObject({ ok: false, error: { code: 'unavailable' } });
      const calls = mock.fetchImpl.mock.calls.length;
      const writes = mock.writes.length;
      const result = await runTodoistImport(options({ commit: true, proposeEpics: true }), { ...deps, ...(readText === undefined ? {} : { readText }) });
      expect(result).toMatchObject({ ok: false, error: { code: 'conflict', message: 'Workspace epic reference range is exhausted' } });
      const posts = mock.fetchImpl.mock.calls.slice(calls).filter(([input, init]) => init?.method === 'POST' && new URL(String(input)).pathname === API_PATHS.epicBatch);
      expect(posts).toHaveLength(1);
      expect(mock.writes.length - writes).toBe(readText === undefined ? 0 : 1);
      expect(receipts.read().pending[first]).toBeDefined();
      expect(Object.keys(receipts.read().pendingBatches)).toEqual([first]);
      expect(mock.epics).toHaveLength(0);
    }
  });

  it('retires a superseded batch when the batch that replaced it settles, even after the replacing response was lost', async () => {
    const first = await fullBatchKey();
    const receipts = memoryReceipts();
    const mock = mockTaskoid({ failOnce: first, loseBatchResponse: true });
    const deps = { apiFor: mock.apiFor, fetchImpl: unexpectedFetch(), receipts };
    const grown = await withNewEpic();
    await expect(runTodoistImport(options({ commit: true, proposeEpics: true }), deps)).resolves.toMatchObject({ ok: false, error: { code: 'unavailable' } });
    await expect(runTodoistImport(options({ commit: true, proposeEpics: true }), { ...deps, readText: grown })).resolves.toMatchObject({ ok: false, error: { code: 'unavailable' } });
    const [second] = batchWrites(mock);
    if (second === undefined) throw new Error('Missing the replacing batch');
    expect(receipts.read().pendingBatches[second.key]).toEqual({ proposals: expect.any(Array), supersedes: [first] });
    const result = await runTodoistImport(options({ commit: true, proposeEpics: true }), { ...deps, readText: grown });
    expect(result).toMatchObject({ ok: true, value: { revertAuditId: id('aud', 400) } });
    if (result.ok) expect(result.value.recovered).toHaveLength(4);
    expect(receipts.read()).toEqual(expect.objectContaining({ pending: {}, pendingBatches: {} }));
    expect(batchWrites(mock)).toHaveLength(1);
    expect(mock.epics).toHaveLength(4);
  });

  it('does not stop at a replayed batch while another interrupted batch stays unsettled', async () => {
    const first = await fullBatchKey();
    const receipts = memoryReceipts();
    const mock = mockTaskoid({ failOnce: first, loseBatchResponse: true });
    const deps = { apiFor: mock.apiFor, fetchImpl: unexpectedFetch(), receipts };
    const grown = await withNewEpic();
    await expect(runTodoistImport(options({ commit: true, proposeEpics: true }), deps)).resolves.toMatchObject({ ok: false, error: { code: 'unavailable' } });
    await expect(runTodoistImport(options({ commit: true, proposeEpics: true }), { ...deps, readText: grown })).resolves.toMatchObject({ ok: false, error: { code: 'unavailable' } });
    const data = receipts.read();
    const [second] = batchWrites(mock);
    const proposals = second === undefined ? undefined : data.pendingBatches[second.key]?.proposals;
    if (second === undefined || proposals === undefined) throw new Error('Missing the replacing batch');
    receipts.save({ ...data, pendingBatches: { ...data.pendingBatches, [second.key]: { proposals } } });
    await expect(runTodoistImport(options({ commit: true, proposeEpics: true }), { ...deps, readText: grown })).resolves.toMatchObject({
      ok: false, error: { code: 'conflict', message: expect.stringContaining(first) },
    });
    const { markers, pending } = receipts.read();
    expect(markers[second.key]).toBe(id('aud', 400));
    expect(Object.keys(pending)).toEqual([first]);
    expect(batchWrites(mock)).toHaveLength(1);
  });

  it('keeps an unsettled batch pending when one of its proposals left the plan', async () => {
    const first = await fullBatchKey();
    const receipts = memoryReceipts();
    const mock = mockTaskoid({ failOnce: first });
    const deps = { apiFor: mock.apiFor, fetchImpl: unexpectedFetch(), receipts };
    await expect(runTodoistImport(options({ commit: true, proposeEpics: true }), deps)).resolves.toMatchObject({ ok: false, error: { code: 'unavailable' } });
    const members = receipts.read().pendingBatches[first]?.proposals ?? [];
    const preview = await runTodoistImport(options({ dryRun: true, proposeEpics: true, includeShared: false }), deps);
    if (preview.ok) expect(members.filter((member) => !preview.value.epicProposals.some((proposal) => proposal.idempotencyKey === member)).length).toBeGreaterThan(0);
    expect(preview.ok).toBe(true);
    await expect(runTodoistImport(options({ commit: true, proposeEpics: true, includeShared: false }), deps)).resolves.toMatchObject({
      ok: false, error: { code: 'conflict', message: expect.stringContaining(first) },
    });
    expect(receipts.read().pendingBatches[first]?.proposals).toEqual(members);
    expect(batchWrites(mock)).toHaveLength(0);
  });

  it('settles a batch from its audit event before reconciling, so an epic renamed in Taskoid is never sent again', async () => {
    const receipts = memoryReceipts();
    const mock = mockTaskoid({ loseBatchResponse: true, expireBatchReplay: true });
    const deps = { apiFor: mock.apiFor, fetchImpl: unexpectedFetch(), receipts };
    await expect(runTodoistImport(options({ commit: true, proposeEpics: true }), deps)).resolves.toMatchObject({ ok: false, error: { code: 'unavailable' } });
    mock.epics[0] = { ...record.parse(mock.epics[0]), name: 'Renamed in Taskoid' };
    const result = await runTodoistImport(options({ commit: true, proposeEpics: true }), deps);
    expect(result).toMatchObject({ ok: true, value: { revertAuditId: id('aud', 400) } });
    if (result.ok) expect(result.value.recovered).toHaveLength(3);
    expect(Object.values(receipts.read().markers).filter((marker) => marker.startsWith('epc_'))).toHaveLength(3);
    expect(receipts.read()).toEqual(expect.objectContaining({ pending: {}, pendingBatches: {} }));
    expect(batchWrites(mock)).toHaveLength(1);
    expect(mock.epics).toHaveLength(3);
  });

  it('settles a pending batch from a legacy audit event that records only epic IDs when every member matches exactly one created epic', async () => {
    for (const variant of ['exact', 'recorded', 'grown', 'renamed'] as const) {
      const receipts = memoryReceipts();
      const mock = mockTaskoid({ loseBatchResponse: true, expireBatchReplay: true, batchAudit: 'legacy' });
      const deps = { apiFor: mock.apiFor, fetchImpl: unexpectedFetch(), receipts };
      await expect(runTodoistImport(options({ commit: true, proposeEpics: true }), deps)).resolves.toMatchObject({ ok: false, error: { code: 'unavailable' } });
      const data = receipts.read();
      const [batch] = Object.keys(data.pendingBatches);
      if (variant !== 'recorded') receipts.save({ ...data, pendingBatches: {} });
      if (variant === 'renamed') mock.epics[0] = { ...record.parse(mock.epics[0]), name: 'Renamed in Taskoid' };
      const readText = variant === 'grown' ? await withNewEpic() : undefined;
      const result = await runTodoistImport(options({ commit: true, proposeEpics: true }), { ...deps, ...(readText === undefined ? {} : { readText }) });
      if (variant === 'exact' || variant === 'recorded') {
        expect(result).toMatchObject({ ok: true, value: { revertAuditId: id('aud', 400) } });
        expect(receipts.read()).toEqual(expect.objectContaining({ pending: {}, pendingBatches: {} }));
        expect(receipts.read().markers[String(batch)]).toBe(id('aud', 400));
        expect(Object.values(receipts.read().markers).filter((marker) => marker.startsWith('epc_')).sort()).toEqual([300, 301, 302].map((n) => id('epc', n)).sort());
      } else {
        expect(result).toMatchObject({ ok: false, error: { code: 'conflict', message: expect.stringContaining(String(batch)) } });
        expect(Object.keys(receipts.read().pending)).toEqual([batch]);
        expect(Object.values(receipts.read().markers).some((marker) => marker.startsWith('epc_') || marker.startsWith('aud_4'))).toBe(false);
      }
      expect(batchWrites(mock)).toHaveLength(1);
      expect(mock.epics).toHaveLength(3);
    }
  });

  it('never replays a pending batch while a batch that superseded it is unsettled, after the plan shrank back to the replayed batch', async () => {
    const first = await fullBatchKey();
    const receipts = memoryReceipts();
    const mock = mockTaskoid({ refuseBatches: 2 });
    const deps = { apiFor: mock.apiFor, fetchImpl: unexpectedFetch(), receipts };
    const batchCalls = () => mock.fetchImpl.mock.calls.filter(([input]) => new URL(String(input)).pathname === API_PATHS.epicBatch).length;
    await expect(runTodoistImport(options({ commit: true, proposeEpics: true }), deps)).resolves.toMatchObject({ ok: false, error: { code: 'unavailable' } });
    await expect(runTodoistImport(options({ commit: true, proposeEpics: true }), { ...deps, readText: await withNewEpic() })).resolves.toMatchObject({ ok: false, error: { code: 'unavailable' } });
    const before = receipts.read();
    const [grown] = Object.keys(before.pendingBatches).filter((key) => key !== first);
    expect(before.pendingBatches[String(grown)]).toEqual({ proposals: expect.any(Array), supersedes: [first] });
    expect(Object.keys(before.pending).sort()).toEqual([first, String(grown)].sort());
    const calls = batchCalls();
    await expect(runTodoistImport(options({ commit: true, proposeEpics: true }), deps)).resolves.toMatchObject({
      ok: false, error: { code: 'conflict', message: expect.stringContaining(String(grown)) },
    });
    expect(batchCalls()).toBe(calls);
    expect(batchWrites(mock)).toHaveLength(0);
    expect(mock.epics).toHaveLength(0);
    expect(receipts.read()).toMatchObject({ pending: before.pending, pendingBatches: before.pendingBatches });
    expect(Object.values(receipts.read().markers).some((marker) => marker.startsWith('epc_'))).toBe(false);
  });

  const batchPrincipals: { me: string; audit: string; setup: MockSetup; settles: boolean }[] = [
    { me: 'a public user ID', audit: 'its raw UUID', setup: { meUser: id('usr', 7), auditUser: uuid(7) }, settles: true },
    { me: 'a public user ID', audit: 'its raw UUID in upper case', setup: { meUser: id('usr', 7), auditUser: uuid(7).toUpperCase() }, settles: true },
    { me: 'a raw user UUID', audit: 'the same UUID', setup: { meUser: uuid(7), auditUser: uuid(7) }, settles: true },
    { me: 'a public user ID and no actor', audit: 'its raw UUID and no actor', setup: { meUser: id('usr', 7), auditUser: uuid(7), meActor: null, auditActor: null }, settles: true },
    { me: 'a public user ID', audit: 'the raw UUID of another user', setup: { meUser: id('usr', 7), auditUser: uuid(8) }, settles: false },
    { me: 'a public actor ID as the user', audit: 'the raw UUID it encodes', setup: { meUser: id('act', 7), auditUser: uuid(7) }, settles: false },
    { me: 'a public user ID and another actor', audit: 'its raw UUID', setup: { meUser: id('usr', 7), auditUser: uuid(7), meActor: id('act', 3) }, settles: false },
    { me: 'a public user ID and no actor', audit: 'its raw UUID and an actor', setup: { meUser: id('usr', 7), auditUser: uuid(7), meActor: null }, settles: false },
    { me: 'a public user ID and an actor', audit: 'its raw UUID and no actor', setup: { meUser: id('usr', 7), auditUser: uuid(7), auditActor: null }, settles: false },
    { me: 'a legacy user ID', audit: 'the same legacy ID', setup: { meUser: 'id_legacy', auditUser: 'id_legacy' }, settles: true },
    { me: 'a legacy user ID', audit: 'another legacy ID', setup: { meUser: 'id_legacy', auditUser: 'id_other' }, settles: false },
    { me: 'a public actor ID as the user', audit: 'the same actor ID', setup: { meUser: id('act', 7), auditUser: id('act', 7) }, settles: false },
  ];

  it.each(batchPrincipals)('matches the batch audit principal by canonical UUID when /me returns $me and the audit log stores $audit', async ({ setup, settles }) => {
    const receipts = memoryReceipts();
    const mock = mockTaskoid({ loseBatchResponse: true, expireBatchReplay: true, ...setup });
    const deps = { apiFor: mock.apiFor, fetchImpl: unexpectedFetch(), receipts };
    await expect(runTodoistImport(options({ commit: true, proposeEpics: true }), deps)).resolves.toMatchObject({ ok: false, error: { code: 'unavailable' } });
    const [batch] = Object.keys(receipts.read().pendingBatches);
    const result = await runTodoistImport(options({ commit: true, proposeEpics: true }), deps);
    if (settles) {
      expect(result).toMatchObject({ ok: true, value: { revertAuditId: id('aud', 400) } });
      expect(receipts.read()).toEqual(expect.objectContaining({ pending: {}, pendingBatches: {} }));
    } else {
      expect(result).toMatchObject({ ok: false, error: { code: 'conflict', message: expect.stringContaining(String(batch)) } });
      expect(Object.values(receipts.read().markers).some((marker) => marker.startsWith('epc_'))).toBe(false);
    }
    expect(batchWrites(mock)).toHaveLength(1);
  });

  const longNote = 'a'.repeat(2500);

  it.each([
    { note: 'a short note that was edited', before: 'Short note.', after: 'Short note, edited.', settles: true, parts: 1 },
    { note: 'a short note that grew to two parts', before: 'Short note.', after: longNote, settles: false, parts: 1 },
    { note: 'a two-part note that shrank to one', before: longNote, after: 'Short note.', settles: false, parts: 1 },
    { note: 'an unchanged two-part note', before: longNote, after: longNote, settles: true, parts: 2 },
    { note: 'a two-part note whose first part changed', before: longNote, after: `b${longNote.slice(1)}`, settles: false, parts: 1 },
  ])('settles or continues a lost multi-part work log note only when the parts already stored belong to the planned version: $note', async ({ before, after, settles, parts }) => {
    const key = 'todoist:v1:worklog-event:todoist:comment:condensed';
    const data = record.parse(JSON.parse(await readFile(fixture, 'utf8')));
    const noted = (content: string) => {
      const text = JSON.stringify({ ...data, comments: z.array(record).parse(data['comments']).map((comment) => comment['id'] === 'condensed' ? { ...comment, content } : comment) });
      return async () => text;
    };
    const receipts = memoryReceipts();
    const mock = mockTaskoid({ loseResponse: key });
    const deps = { apiFor: mock.apiFor, receipts, fetchImpl: unexpectedFetch() };
    const posts = (idempotencyKey: string) => mock.fetchImpl.mock.calls.filter(([, init]) => init?.method === 'POST' && new Headers(init.headers).get('idempotency-key') === idempotencyKey);
    await expect(runTodoistImport(options({ commit: true }), { ...deps, readText: noted(before) })).resolves.toMatchObject({ ok: false, error: { code: 'unavailable' } });
    expect(posts(key)).toHaveLength(1);
    const result = await runTodoistImport(options({ commit: true }), { ...deps, readText: noted(after) });
    const logged = [...mock.storedEvents.values()].flat().filter((event) => String(event['sourceEventId']).startsWith('todoist:comment:condensed:part:'));
    expect(posts(key)).toHaveLength(1);
    expect(logged.map((event) => event['sourceEventId'])).toEqual(Array.from({ length: parts }, (_, i) => `todoist:comment:condensed:part:${i + 1}`));
    if (settles) {
      expect(result).toMatchObject({ ok: true });
      expect(receipts.read().pending[key]).toBeUndefined();
      expect(receipts.read().markers[key]).toMatch(/^wl_/u);
      expect(posts(`${key}:part:2`)).toHaveLength(parts - 1);
    } else {
      expect(result).toMatchObject({ ok: false, error: { code: 'conflict', message: expect.stringContaining(key) } });
      expect(receipts.read().pending[key]).toBeDefined();
      expect(receipts.read().markers[key]).toBeUndefined();
      expect(posts(`${key}:part:2`)).toHaveLength(0);
    }
  });

  it('refuses to retry or extend two interrupted batches when neither records that it supersedes the other', async () => {
    const receipts = memoryReceipts();
    const mock = mockTaskoid({ refuseBatches: 2 });
    const deps = { apiFor: mock.apiFor, fetchImpl: unexpectedFetch(), receipts };
    const batchCalls = () => mock.fetchImpl.mock.calls.filter(([input]) => new URL(String(input)).pathname === API_PATHS.epicBatch).length;
    await expect(runTodoistImport(options({ commit: true, proposeEpics: true }), deps)).resolves.toMatchObject({ ok: false, error: { code: 'unavailable' } });
    const grown = await withNewEpic();
    await expect(runTodoistImport(options({ commit: true, proposeEpics: true }), { ...deps, readText: grown })).resolves.toMatchObject({ ok: false, error: { code: 'unavailable' } });
    const data = receipts.read();
    const legacy = Object.fromEntries(Object.entries(data.pendingBatches).map(([key, { proposals }]) => [key, { proposals }]));
    expect(Object.keys(legacy)).toHaveLength(2);
    receipts.save({ ...data, pendingBatches: legacy });
    const before = receipts.read();
    const writes = mock.writes.length;
    const calls = batchCalls();
    for (const readText of [await withNewEpic(['e-new', 'e-new2']), grown]) {
      await expect(runTodoistImport(options({ commit: true, proposeEpics: true }), { ...deps, readText })).resolves.toMatchObject({
        ok: false, error: { code: 'conflict', message: expect.stringContaining('no single interrupted batch supersedes all the others') },
      });
      expect(receipts.read()).toMatchObject({ pending: before.pending, pendingBatches: legacy });
      expect(receipts.read().markers['todoist:v1:task:e-new2']).toBeUndefined();
      expect(mock.writes).toHaveLength(writes);
      expect(batchCalls()).toBe(calls);
    }
    expect(mock.epics).toHaveLength(0);
  });

  it('retires every batch down a supersede chain when its tip settles', async () => {
    const receipts = memoryReceipts();
    const mock = mockTaskoid({ refuseBatches: 2, loseBatchResponse: true });
    const deps = { apiFor: mock.apiFor, fetchImpl: unexpectedFetch(), receipts };
    const tip = await withNewEpic(['e-new', 'e-new2']);
    await expect(runTodoistImport(options({ commit: true, proposeEpics: true }), deps)).resolves.toMatchObject({ ok: false, error: { code: 'unavailable' } });
    const [a] = Object.keys(receipts.read().pendingBatches);
    await expect(runTodoistImport(options({ commit: true, proposeEpics: true }), { ...deps, readText: await withNewEpic() })).resolves.toMatchObject({ ok: false, error: { code: 'unavailable' } });
    const [b] = Object.keys(receipts.read().pendingBatches).filter((key) => key !== a);
    await expect(runTodoistImport(options({ commit: true, proposeEpics: true }), { ...deps, readText: tip })).resolves.toMatchObject({ ok: false, error: { code: 'unavailable' } });
    const [c] = batchWrites(mock);
    const data = receipts.read();
    const proposals = c === undefined ? undefined : data.pendingBatches[c.key]?.proposals;
    if (a === undefined || b === undefined || c === undefined || proposals === undefined) throw new Error('Missing a batch of the chain');
    expect(data.pendingBatches[b]?.supersedes).toEqual([a]);
    receipts.save({ ...data, pendingBatches: { ...data.pendingBatches, [c.key]: { proposals, supersedes: [b] } } });
    const result = await runTodoistImport(options({ commit: true, proposeEpics: true }), { ...deps, readText: tip });
    expect(result).toMatchObject({ ok: true, value: { revertAuditId: id('aud', 400) } });
    expect(receipts.read()).toEqual(expect.objectContaining({ pending: {}, pendingBatches: {} }));
    expect(receipts.read().markers[c.key]).toBe(id('aud', 400));
    expect(batchWrites(mock)).toHaveLength(1);
    expect(mock.epics).toHaveLength(5);
  });

  it('blocks a grown plan before any write when a legacy batch audit no longer matches the epics of its unlinked roots', async () => {
    const receipts = memoryReceipts();
    const mock = mockTaskoid({ loseBatchResponse: true, expireBatchReplay: true, batchAudit: 'legacy' });
    const deps = { apiFor: mock.apiFor, fetchImpl: unexpectedFetch(), receipts };
    await expect(runTodoistImport(options({ commit: true, proposeEpics: true }), deps)).resolves.toMatchObject({ ok: false, error: { code: 'unavailable' } });
    const [batch] = Object.keys(receipts.read().pendingBatches);
    for (const [taskId, task] of mock.tasks) mock.tasks.set(taskId, { ...task, epicId: null });
    const writes = mock.writes.length;
    await expect(runTodoistImport(options({ commit: true, proposeEpics: true }), { ...deps, readText: await withNewEpic() })).resolves.toMatchObject({
      ok: false, error: { code: 'conflict', message: expect.stringContaining(String(batch)) },
    });
    expect(mock.writes).toHaveLength(writes);
    expect(receipts.read().markers['todoist:v1:task:e-new']).toBeUndefined();
    expect(Object.keys(receipts.read().pending)).toEqual([batch]);
    expect(Object.values(receipts.read().markers).some((marker) => marker.startsWith('epc_'))).toBe(false);
  });

  it('never lets two interrupted batches claim the same epics from their audit events', async () => {
    const duplicate = `todoist:v1:epic-batch:${'f'.repeat(64)}`;
    const receipts = memoryReceipts();
    const mock = mockTaskoid({ loseBatchResponse: true, expireBatchReplay: true, batchAudit: 'legacy', duplicateAudit: duplicate });
    const deps = { apiFor: mock.apiFor, fetchImpl: unexpectedFetch(), receipts };
    await expect(runTodoistImport(options({ commit: true, proposeEpics: true }), deps)).resolves.toMatchObject({ ok: false, error: { code: 'unavailable' } });
    const data = receipts.read();
    const [batch] = Object.keys(data.pendingBatches);
    const members = data.pendingBatches[String(batch)]?.proposals;
    if (batch === undefined || members === undefined) throw new Error('Missing the interrupted batch');
    receipts.save({
      ...data, pending: { ...data.pending, [duplicate]: at }, pendingBatches: { ...data.pendingBatches, [duplicate]: { proposals: members, supersedes: [batch] } },
    });
    await expect(runTodoistImport(options({ commit: true, proposeEpics: true }), deps)).resolves.toMatchObject({
      ok: false, error: { code: 'conflict', message: expect.stringContaining('already claimed') },
    });
    expect(Object.keys(receipts.read().pending).sort()).toEqual([batch, duplicate].sort());
    expect(Object.values(receipts.read().markers).some((marker) => marker.startsWith('epc_') || marker.startsWith('aud_4'))).toBe(false);
    expect(batchWrites(mock)).toHaveLength(1);
  });

  it('keeps a lost work log note pending when its stored parts are redacted or do not carry the planned part numbering', async () => {
    const key = 'todoist:v1:worklog-event:todoist:comment:condensed';
    const sourceEventId = 'todoist:comment:condensed:part:1';
    const data = record.parse(JSON.parse(await readFile(fixture, 'utf8')));
    const text = JSON.stringify({ ...data, comments: z.array(record).parse(data['comments']).map((comment) => comment['id'] === 'condensed' ? { ...comment, content: 'Short note.' } : comment) });
    const readText = async () => text;
    const cases: { name: string; setup: MockSetup; stored?: (event: Record<string, unknown>) => Record<string, unknown>; code: string }[] = [
      { name: 'forbidden', setup: { redactEvents: 'forbidden' }, code: 'forbidden' },
      { name: 'legacy redaction', setup: { redactEvents: 'legacy' }, code: 'conflict' },
      { name: 'no part numbering', setup: {}, stored: (event) => Object.fromEntries(Object.entries(event).filter(([field]) => field !== 'part' && field !== 'parts')), code: 'conflict' },
      { name: 'another source', setup: {}, stored: (event) => ({ ...event, sourceKey: 'todoist:comment:other' }), code: 'conflict' },
      { name: 'another part', setup: {}, stored: (event) => ({ ...event, part: 2 }), code: 'conflict' },
    ];
    for (const { name, setup, stored, code } of cases) {
      const receipts = memoryReceipts();
      const mock = mockTaskoid({ loseResponse: key, ...setup });
      const deps = { apiFor: mock.apiFor, receipts, fetchImpl: unexpectedFetch(), readText };
      const posts = () => mock.fetchImpl.mock.calls.filter(([, init]) => init?.method === 'POST' && new Headers(init.headers).get('idempotency-key')?.startsWith(key) === true).length;
      await expect(runTodoistImport(options({ commit: true }), deps), name).resolves.toMatchObject({ ok: false, error: { code: 'unavailable' } });
      if (stored !== undefined) {
        for (const [logId, events] of mock.storedEvents) {
          mock.storedEvents.set(logId, events.map((event) => event['sourceEventId'] === sourceEventId ? { ...event, data: stored(record.parse(event['data'])) } : event));
        }
      }
      const sent = posts();
      await expect(runTodoistImport(options({ commit: true }), deps), name).resolves.toMatchObject({ ok: false, error: { code } });
      expect(posts(), name).toBe(sent);
      expect(receipts.read().pending[key], name).toBeDefined();
      expect(receipts.read().markers[key], name).toBeUndefined();
    }
  });
});
