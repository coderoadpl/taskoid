import { mkdtempSync, rmSync, statSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createApiClient } from '@taskoid/client';
import { API_PATHS, taskToWire, toProblem, workLogWireSchema } from '@taskoid/contract';
import { appError, encodePublicId, newCommentSchema, type WorkLogAgentKind } from '@taskoid/domain';
import { taskFixture } from '@taskoid/domain/task-fixture.js';
import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { runTodoistImport, todoistImportOptionsSchema } from './todoist-import.js';
import { fileTodoistImportReceipts, todoistReceiptFile, type TodoistImportReceipts } from './todoist-import-receipts.js';

const fixture = fileURLToPath(new URL('../../domain/src/todoist-import-fixture.json', import.meta.url));
const at = '2026-12-30T00:00:00.000Z';
const uuid = (n: number) => `018f1234-5678-7000-8000-${String(n).padStart(12, '0')}`;
const id = (prefix: Parameters<typeof encodePublicId>[0], n: number) => z.string().parse(encodePublicId(prefix, uuid(n)));
const workspaceId = id('wsp', 1);
const envelope = (data: unknown) => Response.json({ ok: true, data });
const page = (items: unknown[]) => envelope({ items, nextCursor: null });
const record = z.record(z.string(), z.unknown());
const options = (overrides: { dryRun?: boolean; commit?: boolean; proposeEpics?: boolean } = {}) => ({
  ...todoistImportOptionsSchema.parse({ fixture, ...overrides }), dryRun: overrides.dryRun ?? false,
});

const memoryReceipts = (): TodoistImportReceipts => {
  let value: ReturnType<TodoistImportReceipts['read']> = { workspaceId: null, markers: {} };
  return { read: () => structuredClone(value), save: (data) => { value = structuredClone(data); }, exclusive: (run) => run() };
};

const workLog = (values: Record<string, unknown>, workLogId: string, agentKind: WorkLogAgentKind, nativeSessionId: string) =>
  workLogWireSchema.parse({
    id: workLogId, projectId: null, actorId: null, installationId: null, agentKind, provider: null,
    nativeSessionId, nativeThreadId: null, rootSessionId: null, forkedFromThreadId: null, agentId: null, agentType: null, parentWorkLogId: null,
    t3EnvironmentId: null, t3ThreadId: null, threadUrl: null, host: 'mock', cwd: null, repoRoot: null, repositoryUrl: null,
    gitBranch: null, commitSha: null, worktreePath: null, resume: null, modelRequested: null, modelServed: null, title: null, summary: null,
    artifacts: [], state: 'ended', startedAt: at, lastActivityAt: at, endedAt: at, localSequence: 0, version: 1, evidenceLevel: 'client-reported', ...values,
  });

const unavailableProblem = () => Response.json(toProblem(appError('unavailable', 'Injected failure'), { requestId: 'fixture', instance: '/mock' }), {
  status: 503, headers: { 'content-type': 'application/problem+json' },
});

const mockTaskoid = (failOnce?: string, destinationWorkspace = workspaceId, loseBatchResponse = false) => {
  const writes: { key: string; path: string; body: Record<string, unknown> }[] = [];
  const batches = new Map<string, { body: Record<string, unknown>; receipt: unknown }>();
  const storedLogs = new Map<string, ReturnType<typeof workLog>>();
  let counter = 20;
  const fetchImpl = vi.fn<typeof fetch>(async (input, init) => {
    const url = new URL(String(input));
    expect(url.origin).toBe('https://mock.taskoid.test');
    const path = url.pathname;
    if (init?.method === 'GET') {
      if (path === API_PATHS.workspace) return envelope({ id: destinationWorkspace, name: 'Test', locale: 'en', timezone: 'UTC', weekStart: 1, slug: 'test', createdAt: at });
      if (path === API_PATHS.labels) return page([]);
      if (path === API_PATHS.statuses) {
        return page([['Backlog', 'backlog'], ['In progress', 'started'], ['Done', 'completed']].map(([name, category]) => ({
          name, category, id: id('sts', counter++), projectId: url.searchParams.get('projectId'), rank: 'V', color: 'gray', isDefault: false, archivedAt: null,
        })));
      }
      throw new Error(`Unexpected Taskoid read: ${path}`);
    }
    const key = new Headers(init?.headers).get('idempotency-key');
    if (key === null) throw new Error('Missing idempotency key');
    const body = record.parse(JSON.parse(String(init?.body)));
    if (failOnce === key) {
      failOnce = undefined;
      return unavailableProblem();
    }
    if (path === API_PATHS.epicBatch) {
      const stored = batches.get(key);
      if (stored !== undefined) {
        expect(body).toEqual(stored.body);
        return envelope(stored.receipt);
      }
      const proposals = z.array(record).parse(body['proposals']);
      const receipt = { epics: [], epicIds: Object.fromEntries(proposals.map((proposal, i) => [z.string().parse(proposal['key']), id('epc', 300 + i)])), revertAuditId: id('aud', 400) };
      batches.set(key, { body, receipt });
      writes.push({ key, path, body });
      if (loseBatchResponse) {
        loseBatchResponse = false;
        return unavailableProblem();
      }
      return envelope(receipt);
    }
    expect(writes.some((call) => call.key === key)).toBe(false);
    writes.push({ key, path, body });
    const n = counter++;
    if (path === API_PATHS.projectCreate) return envelope({ ...body, id: id('prj', n), isInbox: false, archivedAt: null, createdAt: at, updatedAt: at, version: 1 });
    if (path === API_PATHS.statusCreate) return envelope({ ...body, id: id('sts', n), archivedAt: null, rank: 'V' });
    if (path === API_PATHS.sectionCreate) return envelope({ ...body, id: id('sec', n), archivedAt: null, rank: 'V' });
    if (path === API_PATHS.labelCreate) return envelope({ ...body, id: id('lbl', n), workspaceId, createdAt: at, updatedAt: at, rank: 'V', version: 1 });
    if (path === API_PATHS.tasks) return envelope({ task: taskToWire(taskFixture({ id: uuid(n), ref: `TEST-${n}`, title: z.string().parse(body['title']) })) });
    const [, cmtTask] = /^\/api\/v1\/tasks\/([^/]+)\/comments$/u.exec(path) ?? [];
    if (cmtTask !== undefined) return envelope({ comment: {
      ...newCommentSchema.parse(body), id: id('cmt', n), taskId: cmtTask, authorActorId: id('act', 2), createdAt: at, version: 1, editedAt: null, deletedAt: null,
    } });
    const [, kind, session] = /^\/api\/v1\/worklogs\/by-session\/(claude-code|codex|other)\/([^/]+)$/u.exec(path) ?? [];
    if (session !== undefined) {
      const log = workLog(body, id('wl', n), z.enum(['claude-code', 'codex', 'other']).parse(kind), decodeURIComponent(session));
      storedLogs.set(log.id, log);
      return envelope({ workLog: log });
    }
    const [, logId] = /^\/api\/v1\/worklogs\/([^/]+)\/events$/u.exec(path) ?? [];
    if (logId !== undefined) return envelope({ workLog: storedLogs.get(logId), event: { ...body, receivedAt: at }, duplicate: false });
    throw new Error(`Unexpected Taskoid write: ${path}`);
  });
  const apiFor = vi.fn((key: string) => createApiClient({ baseUrl: 'https://mock.taskoid.test', fetchImpl, headers: () => ({ 'Idempotency-Key': key }) }));
  return { writes, apiFor, fetchImpl };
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
    const folder = mkdtempSync(join(tmpdir(), 'taskoid-import-'));
    try {
      const file = todoistReceiptFile('https://mock.taskoid.test', 'test', folder);
      const mock = mockTaskoid();
      const fetchImpl = unexpectedFetch();
      const result = await runTodoistImport(options({ commit: true }), { apiFor: mock.apiFor, receipts: fileTodoistImportReceipts(file), fetchImpl });
      expect(result).toMatchObject({ ok: true, value: { dryRun: false, counts: { tasks: 12, projects: 7, workLogs: 6 } } });
      expect(statSync(file).mode & 0o777).toBe(0o600);
      expect(mock.writes.slice(0, 7).every(({ path }) => path === API_PATHS.projectCreate)).toBe(true);
      expect(mock.writes.filter(({ path }) => path === API_PATHS.statusCreate).map(({ body }) => body['name'])).toEqual(['Blocked', 'Blocked', 'Blocked']);
      const receipts = fileTodoistImportReceipts(file);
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
      expect(mock.writes.find(({ key }) => key === 'todoist:v1:comment:audit')?.body['body']).toContain('"postedAt":"2026-11-29T10:00:00Z"');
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
    } finally { rmSync(folder, { recursive: true, force: true }); }
  });

  it('resumes an interrupted import with the same keys and rejects a different workspace before any pending write', async () => {
    const receipts = memoryReceipts();
    const mock = mockTaskoid('todoist:v1:task:child-b');
    const base = { apiFor: mock.apiFor, receipts, fetchImpl: unexpectedFetch() };
    const result = await runTodoistImport(options({ commit: true }), base);
    expect(result).toMatchObject({ ok: false, error: { code: 'unavailable', message: expect.stringContaining('todoist:v1:task:child-b') } });
    expect(receipts.read().markers['todoist:v1:task:child-a']).toBeDefined();
    expect(receipts.read().markers['todoist:v1:task:child-b']).toBeUndefined();
    const different = mockTaskoid(undefined, id('wsp', 5));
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
    const before = mock.fetchImpl.mock.calls.length;
    await expect(runTodoistImport(options({ commit: true, proposeEpics: true }), deps)).resolves.toMatchObject({ ok: true, value: { epicProposals: [], counts: { tasks: 0 } } });
    expect(mock.fetchImpl).toHaveBeenCalledTimes(before);
  });

  it('derives the same batch key on every run, so a retry after a lost response replays instead of duplicating epics', async () => {
    const keys = [];
    for (const lose of [false, true]) {
      const receipts = memoryReceipts();
      const mock = mockTaskoid(undefined, workspaceId, lose);
      const deps = { apiFor: mock.apiFor, fetchImpl: unexpectedFetch(), receipts };
      const first = await runTodoistImport(options({ commit: true, proposeEpics: true }), deps);
      if (lose) {
        expect(first).toMatchObject({ ok: false, error: { code: 'unavailable' } });
        expect(Object.keys(receipts.read().markers).some((key) => key.startsWith('todoist:v1:epic-batch:'))).toBe(false);
        expect(receipts.read().markers['todoist:v1:task:root']).toBeDefined();
        await expect(runTodoistImport(options({ commit: true, proposeEpics: true }), deps)).resolves.toMatchObject({ ok: true, value: { revertAuditId: id('aud', 400), counts: { tasks: 0 } } });
      } else expect(first).toMatchObject({ ok: true });
      const batchCalls = mock.fetchImpl.mock.calls.filter(([input]) => new URL(String(input)).pathname === API_PATHS.epicBatch);
      expect(batchCalls).toHaveLength(lose ? 2 : 1);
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
    const mock = mockTaskoid(key);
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
});
