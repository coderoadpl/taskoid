import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createApiClient } from '@taskoid/client';
import {
  API_PATHS, problemSchema, projectCreateInputSchema, taskBulkEnvelopeSchema, taskBulkInputSchema, taskToWire, toProblem,
} from '@taskoid/contract';
import {
  appError, encodePublicId, newLabelSchema, quickWinsFileSchema, quickWinsLabelSourceKey,
  quickWinsProjectSourceKey, quickWinsTaskSourceKey, type AppError,
} from '@taskoid/domain';
import { taskFixture } from '@taskoid/domain/task-fixture.js';
import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod';

vi.mock('@taskoid/mcp', (importOriginal) => importOriginal());
vi.mock('@taskoid/contract', (importOriginal) => importOriginal());
vi.mock('@taskoid/domain', (importOriginal) => importOriginal());
vi.mock('@taskoid/auth-client', () => ({
  createCliAuthAdapter: () => ({}),
  followMagicLink: () => Promise.resolve(),
}));
import { quickWinsImportOptionsSchema, renderQuickWinsImport, runQuickWinsImport } from './quick-wins-import.js';
import {
  emptyQuickWinsReceipts, fileQuickWinsImportReceipts, quickWinsReceiptFile,
  type QuickWinsImportReceipts, type QuickWinsReceiptData,
} from './quick-wins-import-receipts.js';

const fixturePath = fileURLToPath(new URL('../../domain/src/quick-wins-import-fixture.json', import.meta.url));
const fixtureObject = () => quickWinsFileSchema.parse(JSON.parse(readFileSync(fixturePath, 'utf8')));

const at = '2026-12-30T00:00:00.000Z';
const uuid = (n: number) => `018f1234-5678-7000-8000-${String(n).padStart(12, '0')}`;
const pubId = (prefix: Parameters<typeof encodePublicId>[0], n: number) => z.string().parse(encodePublicId(prefix, uuid(n)));

const WORKSPACE_ID = pubId('wsp', 1);
const OTHER_WORKSPACE_ID = pubId('wsp', 99);
const P_WEB = pubId('prj', 10);
const P_OPS = pubId('prj', 11);
const P_INB = pubId('prj', 12);
const ST_WEB_TODO = pubId('sts', 30);
const ST_WEB_PROG = pubId('sts', 31);
const ST_OPS_TODO = pubId('sts', 32);
const ST_INB_TODO = pubId('sts', 33);
const L_ALPHA = pubId('lbl', 40);
const L_FLAG = pubId('lbl', 41);

const envelope = (data: unknown) => Response.json({ ok: true, data });
const page = (items: unknown[]) => envelope({ items, nextCursor: null });
const problem = (code: AppError['code'], message: string, details?: unknown) => {
  const body = toProblem(appError(code, message, details), { requestId: 'req-mock', instance: '/mock' });
  return Response.json(body, { status: body.status, headers: { 'content-type': 'application/problem+json' } });
};

const memoryReceipts = (initial: QuickWinsReceiptData = emptyQuickWinsReceipts()): QuickWinsImportReceipts & {
  snapshot: () => QuickWinsReceiptData;
  saveCount: () => number;
  exclusiveCount: () => number;
} => {
  let state = structuredClone(initial);
  let saves = 0;
  let locks = 0;
  return {
    read: () => structuredClone(state),
    save: (data) => {
      saves += 1;
      state = structuredClone(data);
    },
    exclusive: async (run) => {
      locks += 1;
      return run();
    },
    snapshot: () => structuredClone(state),
    saveCount: () => saves,
    exclusiveCount: () => locks,
  };
};

interface MockOptions {
  workspaceId?: string;
  forbidNonGet?: boolean;
  failProjectPostOn?: number;
  failLabelPostOn?: number;
  failBulkPostBeforeOn?: number;
  loseBulkResponseAfterOn?: number;
  failSingleBulkClientItemId?: { id: string; code: AppError['code']; message: string; once?: boolean };
  omitBulkResultClientItemId?: string;
  failGetTaskCode?: AppError['code'];
  initialLabels?: { id: string; name: string; color: string }[];
  initialTasks?: ReturnType<typeof taskToWire>[];
}

const createMockServer = (opts: MockOptions = {}) => {
  const workspaceId = opts.workspaceId ?? WORKSPACE_ID;
  let nextNum = 100;
  let projectPostCount = 0;
  let labelPostCount = 0;
  let bulkPostCount = 0;
  let failedProjectOnce = false;
  let failedLabelOnce = false;
  let failedBulkOnce = false;
  let lostBulkOnce = false;
  let failedSingleItemOnce = false;
  const methodsSeen: string[] = [];
  const requestLog: { method: string; path: string; idempotencyKey: string | null }[] = [];
  const tasks = new Map<string, ReturnType<typeof taskToWire>>(
    (opts.initialTasks ?? []).map((task) => [task.id, task]),
  );
  interface MockProjectRow {
    id: string;
    key: string;
    name: string;
    description: string;
    color: string;
    icon: string | null;
    sensitivity: 'normal' | 'sensitive';
    parentId: string | null;
    estimateScheme: 'count' | 'points' | 'minutes';
    isInbox: boolean;
    archivedAt: string | null;
    createdAt: string;
    updatedAt: string;
    version: number;
  }
  const projectMap = new Map<string, MockProjectRow>([
    [P_WEB, { id: P_WEB, key: 'WEB', name: 'Website', description: 'The public site', color: 'gray', icon: null, sensitivity: 'normal', parentId: null, estimateScheme: 'count', isInbox: false, archivedAt: null, createdAt: at, updatedAt: at, version: 1 }],
    [P_OPS, { id: P_OPS, key: 'OPS', name: 'Operations', description: '', color: 'gray', icon: null, sensitivity: 'normal', parentId: null, estimateScheme: 'count', isInbox: false, archivedAt: null, createdAt: at, updatedAt: at, version: 1 }],
    [P_INB, { id: P_INB, key: 'INB', name: 'Inbox', description: '', color: 'gray', icon: null, sensitivity: 'normal', parentId: null, estimateScheme: 'count', isInbox: true, archivedAt: null, createdAt: at, updatedAt: at, version: 1 }],
  ]);
  const statusRows: { id: string; projectId: string; name: string; category: string; color: string; rank: string; isDefault: boolean; wipLimit: null; archivedAt: null; version: number }[] = [
    { id: ST_WEB_TODO, projectId: P_WEB, name: 'Todo', category: 'unstarted', color: 'gray', rank: 'V', isDefault: true, wipLimit: null, archivedAt: null, version: 1 },
    { id: ST_WEB_PROG, projectId: P_WEB, name: 'In progress', category: 'started', color: 'blue', rank: 'W', isDefault: false, wipLimit: null, archivedAt: null, version: 1 },
    { id: ST_OPS_TODO, projectId: P_OPS, name: 'Todo', category: 'unstarted', color: 'gray', rank: 'V', isDefault: true, wipLimit: null, archivedAt: null, version: 1 },
    { id: ST_INB_TODO, projectId: P_INB, name: 'Todo', category: 'unstarted', color: 'gray', rank: 'V', isDefault: true, wipLimit: null, archivedAt: null, version: 1 },
  ];
  const labelRows = (opts.initialLabels ?? []).map((lbl, idx) => ({
    ...lbl, workspaceId, rank: `V${String(idx + 1)}`, createdAt: at, updatedAt: at, version: 1,
  }));
  const refCounters = new Map<string, number>();

  const fetchImpl = vi.fn<typeof fetch>(async (input, init) => {
    const method = (init?.method ?? 'GET').toUpperCase();
    const idempotencyKey = new Headers(init?.headers).get('idempotency-key');
    const url = new URL(String(input));
    const path = url.pathname;
    methodsSeen.push(method);
    requestLog.push({ method, path, idempotencyKey });

    if (opts.forbidNonGet && method !== 'GET') {
      throw new Error(`Dry run attempted forbidden ${method} request to ${path}`);
    }

    if (method === 'GET') {
      if (path === API_PATHS.workspace) {
        return envelope({ id: workspaceId, name: 'Acme', locale: 'en', timezone: 'UTC', weekStart: 1, slug: 'acme', createdAt: at });
      }
      if (path === API_PATHS.projects) return page([...projectMap.values()]);
      if (path === API_PATHS.labels) return page(labelRows);
      if (path === API_PATHS.sections) return page([]);
      if (path === API_PATHS.statuses) {
        const projectId = url.searchParams.get('projectId');
        return page(statusRows.filter((row) => row.projectId === projectId));
      }
      if (path === API_PATHS.tasks) {
        return page([...tasks.values()].map((task) => ({
          ...Object.fromEntries(Object.entries(task).filter(([field]) => field !== 'description')),
          openBlockerCount: 0,
          openBlockerRef: null,
        })));
      }
      const match = /^\/api\/v1\/tasks\/([^/]+)$/u.exec(path);
      if (match?.[1] !== undefined) {
        if (opts.failGetTaskCode !== undefined) return problem(opts.failGetTaskCode, 'Injected getTask error');
        const task = tasks.get(match[1]);
        if (!task) return problem('not_found', 'Task not found');
        return envelope({ task: { ...task, openBlockerCount: 0, openBlockerRef: null }, labels: [], relations: [] });
      }
      throw new Error(`Unexpected GET ${path}`);
    }

    if (method === 'POST' && path === API_PATHS.projectCreate) {
      if (idempotencyKey === null) throw new Error('Missing Idempotency-Key');
      projectPostCount += 1;
      if (opts.failProjectPostOn === projectPostCount && !failedProjectOnce) {
        failedProjectOnce = true;
        return problem('unavailable', 'Injected project create failure');
      }
      const body = projectCreateInputSchema.parse(JSON.parse(String(init?.body)));
      const existing = [...projectMap.values()].find((p) => p.key === body.key);
      if (existing) return problem('conflict', 'Project key already exists');
      const id = pubId('prj', nextNum++);
      const created = {
        id, key: body.key, name: body.name, description: body.description, color: body.color, icon: body.icon,
        sensitivity: body.sensitivity, parentId: body.parentId, estimateScheme: body.estimateScheme,
        isInbox: false, archivedAt: null, createdAt: at, updatedAt: at, version: 1,
      };
      projectMap.set(id, created);
      for (const [name, category, isDefault] of [
        ['Backlog', 'backlog', false],
        ['Todo', 'unstarted', true],
        ['In progress', 'started', false],
        ['Review', 'started', false],
        ['Done', 'completed', false],
        ['Cancelled', 'cancelled', false],
      ] as const) {
        statusRows.push({
          id: pubId('sts', nextNum++), projectId: id, name, category, color: 'gray',
          rank: 'V', isDefault, wipLimit: null, archivedAt: null, version: 1,
        });
      }
      return envelope(created);
    }

    if (method === 'POST' && path === API_PATHS.labelCreate) {
      if (idempotencyKey === null) throw new Error('Missing Idempotency-Key');
      labelPostCount += 1;
      if (opts.failLabelPostOn === labelPostCount && !failedLabelOnce) {
        failedLabelOnce = true;
        return problem('unavailable', 'Injected label create failure');
      }
      const body = newLabelSchema.parse(JSON.parse(String(init?.body)));
      const created = { id: pubId('lbl', nextNum++), workspaceId, name: body.name, color: body.color, rank: 'V', createdAt: at, updatedAt: at, version: 1 };
      labelRows.push(created);
      return envelope(created);
    }

    if (method === 'POST' && path === API_PATHS.tasksBulk) {
      if (idempotencyKey === null) throw new Error('Missing Idempotency-Key');
      bulkPostCount += 1;
      if (opts.failBulkPostBeforeOn === bulkPostCount && !failedBulkOnce) {
        failedBulkOnce = true;
        return problem('unavailable', 'Injected bulk write failure');
      }
      const rawBody: unknown = JSON.parse(String(init?.body));
      taskBulkEnvelopeSchema.parse(rawBody);
      const parsed = taskBulkInputSchema.parse(rawBody);
      const results = [];
      for (const op of parsed.ops) {
        if (op.op !== 'create') throw new Error(`Importer must never send non-create bulk op: ${op.op}`);
        if (opts.failSingleBulkClientItemId?.id === op.clientItemId && (!opts.failSingleBulkClientItemId.once || !failedSingleItemOnce)) {
          failedSingleItemOnce = true;
          results.push({
            clientItemId: op.clientItemId,
            op: 'create' as const,
            ok: false as const,
            problem: toProblem(
              appError(opts.failSingleBulkClientItemId.code, opts.failSingleBulkClientItemId.message),
              { requestId: 'req-bulk', instance: API_PATHS.tasksBulk },
            ),
          });
          continue;
        }
        const existingByRef = [...tasks.values()].find((candidate) =>
          op.input.externalRefs.some((ref) => candidate.externalRefs.some((other) => other.source === ref.source && other.id === ref.id)));
        if (existingByRef) {
          results.push({ clientItemId: op.clientItemId, op: 'create' as const, ok: true as const, task: existingByRef });
          continue;
        }
        const project = projectMap.get(op.input.projectId ?? P_INB);
        if (!project) {
          results.push({
            clientItemId: op.clientItemId, op: 'create' as const, ok: false as const,
            problem: toProblem(appError('not_found', 'Project not found'), { requestId: 'req-bulk', instance: API_PATHS.tasksBulk }),
          });
          continue;
        }
        const count = (refCounters.get(project.key) ?? 0) + 1;
        refCounters.set(project.key, count);
        const defaultStatus = statusRows.find((status) => status.projectId === project.id && status.isDefault);
        const taskNum = nextNum++;
        const wire = taskToWire(taskFixture({
          id: uuid(taskNum),
          workspaceId: uuid(1),
          projectId: uuid(10),
          statusId: uuid(30),
          ref: `${project.key}-${String(count)}`,
          title: op.input.title,
          description: op.input.description,
          priority: op.input.priority,
          due: op.input.due,
          deadline: op.input.deadline,
          start: op.input.start,
          durationMinutes: op.input.durationMinutes,
          estimate: op.input.estimate,
          blocked: op.input.blocked,
          blockedReason: op.input.blockedReason,
          externalRefs: op.input.externalRefs,
        }));
        const stored = {
          ...wire,
          projectId: project.id,
          statusId: op.input.statusId ?? defaultStatus?.id ?? ST_INB_TODO,
          sectionId: op.input.sectionId,
          labelIds: op.input.labelIds,
        };
        tasks.set(stored.id, stored);
        results.push({ clientItemId: op.clientItemId, op: 'create' as const, ok: true as const, task: stored });
      }
      if (opts.loseBulkResponseAfterOn === bulkPostCount && !lostBulkOnce) {
        lostBulkOnce = true;
        return problem('unavailable', 'Connection dropped after bulk commit');
      }
      const filtered = opts.omitBulkResultClientItemId === undefined
        ? results
        : results.filter((item) => item.clientItemId !== opts.omitBulkResultClientItemId);
      return envelope({ mode: parsed.mode, results: filtered });
    }

    throw new Error(`Unexpected write ${method} ${path}`);
  });

  const apiFor = (key: string) => createApiClient({
    baseUrl: 'https://mock.taskoid.test',
    fetchImpl,
    headers: () => ({ 'Idempotency-Key': key }),
  });

  return { fetchImpl, apiFor, methodsSeen, requestLog, tasks, projectMap, labelRows };
};

const makeExistingWireTask = (overrides: Partial<ReturnType<typeof taskToWire>> = {}): ReturnType<typeof taskToWire> => ({
  ...taskToWire(taskFixture({
    id: uuid(50),
    workspaceId: uuid(1),
    projectId: uuid(10),
    statusId: uuid(30),
    ref: 'WEB-1',
    title: 'Fix hero heading spacing',
    description: 'Tighten top margin on narrow screens.',
    priority: 2,
    due: { kind: 'date', date: '2027-02-10' },
    durationMinutes: 15,
    estimate: 1,
    externalRefs: [{ source: 'quick-wins', id: 'qw-alpha-1' }],
  })),
  projectId: P_WEB,
  statusId: ST_WEB_TODO,
  sectionId: null,
  labelIds: [L_ALPHA, L_FLAG],
  ...overrides,
});

describe('runQuickWinsImport', () => {
  it('parses CLI options with apply defaulting to false and rejects unknown flags', () => {
    expect(quickWinsImportOptionsSchema.parse({})).toEqual({ apply: false });
    expect(quickWinsImportOptionsSchema.parse({ apply: true })).toEqual({ apply: true });
    expect(quickWinsImportOptionsSchema.safeParse({ unknown: true }).success).toBe(false);
  });

  it('defaults to dry run, prints per-bucket diff report with projects/labels/totals, and sends ZERO non-GET requests', async () => {
    const server = createMockServer({ forbidNonGet: true });
    const receipts = memoryReceipts();
    const result = await runQuickWinsImport(
      { file: fixturePath, apply: false, dryRun: false },
      { apiFor: server.apiFor, receipts },
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.dryRun).toBe(true);
    expect(result.value.applied).toBe(false);
    expect(result.value.projects.counts).toMatchObject({ total: 3, create: 1, alreadyThere: 2, created: 0 });
    expect(result.value.labels.counts).toMatchObject({ total: 5, create: 5, created: 0 });
    expect(result.value.totals).toEqual({
      total: 4, create: 4, alreadyThere: 0, changed: 0, conflict: 0, invalid: 0, created: 0, recovered: 0, failed: 0,
    });
    expect(result.value.buckets[3]?.entries).toEqual([]);
    expect(server.methodsSeen.every((method) => method === 'GET')).toBe(true);
    expect(server.tasks.size).toBe(0);
    expect(receipts.saveCount()).toBe(0);
    expect(receipts.exclusiveCount()).toBe(0);

    const rendered = renderQuickWinsImport(result.value);
    expect(rendered).toContain('dry run — nothing written');
    expect(rendered).toContain('Bucket 4: BUCKET_DELTA');
    expect(rendered).toContain('(empty bucket)');
  });

  it('honors global --dry-run even when --apply is passed and sends zero non-GET requests', async () => {
    const server = createMockServer({ forbidNonGet: true });
    const result = await runQuickWinsImport(
      { file: fixturePath, apply: true, dryRun: true },
      { apiFor: server.apiFor, receipts: memoryReceipts() },
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.dryRun).toBe(true);
    expect(server.methodsSeen.every((method) => method === 'GET')).toBe(true);
  });

  it('validates the entire file against Zod and bulk contract schemas before the first HTTP request', async () => {
    const cases: { name: string; content: string; expectedPaths?: string[] }[] = [
      { name: 'broken JSON', content: '{not-json' },
      { name: 'unknown top-level field', content: JSON.stringify({ ...fixtureObject(), extraField: true }), expectedPaths: ['$.extraField'] },
      {
        name: 'non-create op in taskoidPayload',
        content: JSON.stringify({
          ...fixtureObject(),
          taskoidPayload: [{ mode: 'partial', ops: [{ clientItemId: 'x', op: 'delete', id: 'WEB-1', input: {} }] }],
        }),
        expectedPaths: ['$.taskoidPayload[0].ops[0].op'],
      },
      {
        name: 'duplicate clientItemId across batches',
        content: (() => {
          const dup = fixtureObject();
          if (dup.taskoidPayload[1]?.ops[0] && dup.taskoidPayload[0]?.ops[0]) {
            dup.taskoidPayload[1].ops[0].clientItemId = dup.taskoidPayload[0].ops[0].clientItemId;
          }
          return JSON.stringify(dup);
        })(),
        expectedPaths: ['$.taskoidPayload[1].ops[0].clientItemId'],
      },
      {
        name: 'batch exceeding 50 ops',
        content: JSON.stringify({
          ...fixtureObject(),
          taskoidPayload: [{
            mode: 'partial',
            ops: Array.from({ length: 51 }, (_, i) => ({
              clientItemId: `op-${String(i)}`, op: 'create', input: { title: `T${String(i)}`, projectId: 'WEB', labelIds: ['BUCKET_ALPHA'] },
            })),
          }],
        }),
        expectedPaths: ['$.taskoidPayload[0].ops'],
      },
      {
        name: 'unsupported placeholder syntax in projectId',
        content: JSON.stringify({
          ...fixtureObject(),
          taskoidPayload: [{
            mode: 'partial',
            ops: [{ clientItemId: 'p1', op: 'create', input: { title: 'Placeholder test', projectId: '{{DOC}}', labelIds: ['BUCKET_ALPHA'] } }],
          }],
        }),
        expectedPaths: ['$.taskoidPayload[0].ops[0].input.projectId'],
      },
      {
        name: 'contract-level invalid UUID inside public IDs',
        content: JSON.stringify({
          ...fixtureObject(),
          projects: [{ key: 'SUB', name: 'Sub', parentId: 'prj_00000000000000000000000001' }],
          taskoidPayload: [{
            mode: 'partial',
            ops: [{
              clientItemId: 'bad-uuid-parent',
              op: 'create',
              input: { title: 'Bad parent UUID', projectId: 'WEB', parentId: 'tsk_00000000000000000000000001', labelIds: ['BUCKET_ALPHA'] },
            }],
          }],
        }),
        expectedPaths: ['$.projects[0].parentId', '$.taskoidPayload[0].ops[0].input.parentId'],
      },
    ];

    for (const testCase of cases) {
      const server = createMockServer({ forbidNonGet: true });
      const receipts = memoryReceipts();
      const result = await runQuickWinsImport(
        { file: 'in-memory.json', apply: true, dryRun: false },
        { apiFor: server.apiFor, receipts, readText: () => testCase.content },
      );
      expect(result.ok, testCase.name).toBe(false);
      if (result.ok) continue;
      expect(result.error.code, testCase.name).toBe('validation');
      expect(server.fetchImpl, testCase.name).not.toHaveBeenCalled();
      expect(receipts.saveCount(), testCase.name).toBe(0);
      if (testCase.expectedPaths) {
        const parsed = z.object({ errors: z.array(z.object({ path: z.string(), message: z.string() })) }).parse(result.error.details);
        expect(parsed.errors.map((e) => e.path), testCase.name).toEqual(expect.arrayContaining(testCase.expectedPaths));
      }
    }
  });

  it.each([
    ['no bucket', { labelIds: ['flag-review'] }, 'labelIds'],
    ['ambiguous bucket', { labelIds: ['BUCKET_ALPHA', 'BUCKET_BETA'] }, 'labelIds'],
    ['future completion', { completedAt: '2032-01-01T00:00:00.000Z', statusId: 'Done', allowTerminal: true }, 'completedAt'],
    ['unverifiable assignee', { assigneeActorId: pubId('act', 42) }, 'assigneeActorId'],
    ['subtask epic', { parentId: pubId('tsk', 77), epicId: pubId('epc', 5) }, 'epicId'],
    ['full external references', { externalRefs: Array.from({ length: 100 }, (_, i) => ({ source: 'other', id: String(i) })) }, 'externalRefs'],
  ] as const)('rejects %s in the final batch before making any request', async (_label, fields, field) => {
    const file = fixtureObject();
    const op = file.taskoidPayload[1]?.ops[1];
    if (!op) throw new Error('Bad fixture');
    Object.assign(op.input, fields);
    const server = createMockServer();
    const receipts = memoryReceipts();
    const result = await runQuickWinsImport({ file: fixturePath, apply: true, dryRun: false }, {
      apiFor: server.apiFor, receipts, readText: () => JSON.stringify(file), now: () => new Date(at),
    });
    expect(result).toMatchObject({ ok: false, error: { code: 'validation', details: {
      errors: expect.arrayContaining([expect.objectContaining({ path: `$.taskoidPayload[1].ops[1].input.${field}` })]),
    } } });
    expect(server.fetchImpl).not.toHaveBeenCalled();
    expect(receipts.saveCount()).toBe(0);
  });

  it('rejects shared external identities within the file and against existing tasks', async () => {
    const file = fixtureObject();
    const first = file.taskoidPayload[0]?.ops[0];
    const last = file.taskoidPayload[1]?.ops[1];
    if (!first || !last) throw new Error('Bad fixture');
    const ref = { source: 'other', id: 'foreign-1' };
    first.input.externalRefs.push(ref);
    last.input.externalRefs.push(ref);
    const server = createMockServer({ initialTasks: [makeExistingWireTask({ title: 'Unrelated', externalRefs: [ref] })] });
    const receipts = memoryReceipts();
    const run = (apply: boolean) => runQuickWinsImport({ file: fixturePath, apply, dryRun: false }, {
      apiFor: server.apiFor, receipts, readText: () => JSON.stringify(file),
    });
    expect(await run(true)).toMatchObject({ ok: false, error: { code: 'validation' } });
    expect(server.fetchImpl).not.toHaveBeenCalled();
    last.input.externalRefs.pop();
    for (const apply of [false, true]) expect(await run(apply)).toMatchObject({ ok: false, error: { code: 'conflict' } });
    expect(server.methodsSeen.every((method) => method === 'GET')).toBe(true);
    expect(receipts.saveCount()).toBe(0);
  });

  it('rotates a cached all-failure key but preserves the key after an unknown outcome', async () => {
    const file = fixtureObject();
    file.taskoidPayload = file.taskoidPayload.slice(0, 1);
    const batch = file.taskoidPayload[0];
    if (!batch) throw new Error('Bad fixture');
    batch.ops = batch.ops.slice(0, 1);
    const server = createMockServer({
      failBulkPostBeforeOn: 1,
      failSingleBulkClientItemId: { id: 'qw-alpha-1', code: 'conflict', message: 'Unavailable item', once: true },
    });
    const receipts = memoryReceipts();
    const run = () => runQuickWinsImport({ file: fixturePath, apply: true, dryRun: false }, {
      apiFor: server.apiFor, receipts, readText: () => JSON.stringify(file),
    });
    expect(await run()).toMatchObject({ ok: false, error: { code: 'unavailable' } });
    expect(await run()).toMatchObject({ ok: false, error: { code: 'conflict' } });
    expect(await run()).toMatchObject({ ok: true, value: { totals: { created: 1 } } });
    const keys = server.requestLog.filter((row) => row.path === API_PATHS.tasksBulk).map((row) => row.idempotencyKey);
    expect(keys).toHaveLength(3);
    expect(keys[0]).toBeTruthy();
    expect(keys[1]).toBe(keys[0]);
    expect(keys[2]).not.toBe(keys[1]);
    expect(server.tasks.size).toBe(1);
  });

  it('creates missing projects, reads their statuses, creates labels, submits 2 bulk batches (50 + 19 scale supported), and makes a second run a GET-only no-op', async () => {
    const server = createMockServer();
    const receipts = memoryReceipts();

    const first = await runQuickWinsImport(
      { file: fixturePath, apply: true, dryRun: false },
      { apiFor: server.apiFor, receipts },
    );
    expect(first.ok).toBe(true);
    if (!first.ok) return;
    expect(first.value.projects.counts).toMatchObject({ create: 1, alreadyThere: 2, created: 1, recovered: 2 });
    expect(first.value.labels.counts).toMatchObject({ create: 5, created: 5 });
    expect(first.value.totals).toMatchObject({ total: 4, create: 4, created: 4, failed: 0 });
    expect(server.tasks.size).toBe(4);
    expect(server.requestLog.filter((r) => r.method === 'POST' && r.path === API_PATHS.projectCreate)).toHaveLength(1);
    expect(server.requestLog.filter((r) => r.method === 'POST' && r.path === API_PATHS.labelCreate)).toHaveLength(5);
    expect(server.requestLog.filter((r) => r.method === 'POST' && r.path === API_PATHS.tasksBulk)).toHaveLength(2);
    expect(receipts.snapshot().pending).toEqual({});

    const logLenBeforeSecond = server.requestLog.length;
    const second = await runQuickWinsImport(
      { file: fixturePath, apply: true, dryRun: false },
      { apiFor: server.apiFor, receipts },
    );
    expect(second.ok).toBe(true);
    if (!second.ok) return;
    expect(second.value.projects.counts).toMatchObject({ alreadyThere: 3, created: 0 });
    expect(second.value.labels.counts).toMatchObject({ alreadyThere: 5, created: 0 });
    expect(second.value.totals).toMatchObject({ total: 4, alreadyThere: 4, create: 0, created: 0 });
    expect(server.requestLog.slice(logLenBeforeSecond).every((r) => r.method === 'GET')).toBe(true);
    expect(server.tasks.size).toBe(4);

    const sixtyNineFile = {
      projects: [{ key: 'DOC', name: 'Documentation', color: 'blue' }],
      labels: [
        { name: 'BUCKET_ALPHA', color: 'red' },
        { name: 'BUCKET_BETA', color: 'orange' },
        { name: 'BUCKET_GAMMA', color: 'blue' },
        { name: 'BUCKET_DELTA', color: 'gray' },
      ],
      bucketLabels: ['BUCKET_ALPHA', 'BUCKET_BETA', 'BUCKET_GAMMA', 'BUCKET_DELTA'],
      taskoidPayload: [
        {
          mode: 'partial',
          ops: Array.from({ length: 50 }, (_, i) => ({
            clientItemId: `batch69-${String(i + 1)}`,
            op: 'create',
            input: { title: `Batch task ${String(i + 1)}`, projectId: 'DOC', labelIds: ['BUCKET_ALPHA'] },
          })),
        },
        {
          mode: 'partial',
          ops: Array.from({ length: 19 }, (_, i) => ({
            clientItemId: `batch69-${String(i + 51)}`,
            op: 'create',
            input: { title: `Batch task ${String(i + 51)}`, projectId: 'DOC', labelIds: ['BUCKET_BETA'] },
          })),
        },
      ],
    };
    const bigServer = createMockServer();
    const bigReceipts = memoryReceipts();
    const bigRes = await runQuickWinsImport(
      { file: '69.json', apply: true, dryRun: false },
      { apiFor: bigServer.apiFor, receipts: bigReceipts, readText: () => JSON.stringify(sixtyNineFile) },
    );
    expect(bigRes.ok).toBe(true);
    if (bigRes.ok) expect(bigRes.value.totals).toMatchObject({ total: 69, created: 69, failed: 0 });
    expect(bigServer.tasks.size).toBe(69);
    expect(bigServer.requestLog.filter((r) => r.method === 'POST' && r.path === API_PATHS.tasksBulk)).toHaveLength(2);
  });

  it('reports differing existing tasks (including description) as changed and NEVER overwrites them during --apply', async () => {
    const differing = makeExistingWireTask({ description: 'Edited directly in Taskoid', priority: 1 });
    const server = createMockServer({
      initialLabels: [
        { id: L_ALPHA, name: 'BUCKET_ALPHA', color: 'red' },
        { id: L_FLAG, name: 'flag-review', color: 'purple' },
      ],
      initialTasks: [differing],
    });
    const receipts = memoryReceipts({
      workspaceId: WORKSPACE_ID,
      markers: { [quickWinsTaskSourceKey('qw-alpha-1')]: differing.id },
      pending: {},
    });

    const applied = await runQuickWinsImport(
      { file: fixturePath, apply: true, dryRun: false },
      { apiFor: server.apiFor, receipts },
    );
    expect(applied.ok).toBe(true);
    if (!applied.ok) return;
    expect(applied.value.totals).toMatchObject({ total: 4, create: 3, changed: 1, created: 3 });
    expect(applied.value.buckets[0]?.entries[0]?.diffs?.map((d) => d.field)).toEqual(['description', 'priority']);
    expect(server.methodsSeen.some((m) => m === 'PATCH' || m === 'PUT' || m === 'DELETE')).toBe(false);
    expect(server.tasks.get(differing.id)).toMatchObject({ description: 'Edited directly in Taskoid', priority: 1 });
    expect(server.tasks.size).toBe(4);
  });

  it('reports per-operation failures in partial mode, records succeeded ops, and retries only failed ops safely on rerun', async () => {
    const server = createMockServer({
      failSingleBulkClientItemId: { id: 'qw-alpha-2', code: 'conflict', message: 'External ref belongs to trashed task', once: true },
    });
    const receipts = memoryReceipts();

    const first = await runQuickWinsImport(
      { file: fixturePath, apply: true, dryRun: false },
      { apiFor: server.apiFor, receipts },
    );
    expect(first.ok).toBe(false);
    if (first.ok) return;
    expect(first.error.code).toBe('conflict');
    expect(first.error.message).toContain('qw-alpha-2');
    expect(server.tasks.size).toBe(3);
    expect(Object.keys(receipts.snapshot().markers)).toEqual(expect.arrayContaining([
      quickWinsProjectSourceKey('DOC'),
      quickWinsLabelSourceKey('BUCKET_ALPHA'),
      quickWinsTaskSourceKey('qw-alpha-1'),
      quickWinsTaskSourceKey('qw-beta-1'),
      quickWinsTaskSourceKey('qw-gamma-1'),
    ]));
    expect(receipts.snapshot().markers[quickWinsTaskSourceKey('qw-alpha-2')]).toBeUndefined();
    expect(receipts.snapshot().pending).toEqual({});

    const rerun = await runQuickWinsImport(
      { file: fixturePath, apply: true, dryRun: false },
      { apiFor: server.apiFor, receipts },
    );
    expect(rerun.ok).toBe(true);
    if (!rerun.ok) return;
    expect(rerun.value.totals).toMatchObject({ total: 4, create: 1, alreadyThere: 3, created: 1, failed: 0 });
    expect(server.tasks.size).toBe(4);
  });

  it('recovers cleanly from interruption before bulk batch #2 and from lost bulk HTTP response after commit without duplicates', async () => {
    const serverA = createMockServer({ failBulkPostBeforeOn: 2 });
    const receiptsA = memoryReceipts();
    const failA = await runQuickWinsImport({ file: fixturePath, apply: true, dryRun: false }, { apiFor: serverA.apiFor, receipts: receiptsA });
    expect(failA.ok).toBe(false);
    if (!failA.ok) expect(failA.error.code).toBe('unavailable');
    expect(serverA.tasks.size).toBe(2);
    expect(Object.keys(receiptsA.snapshot().pending)).toEqual([
      quickWinsTaskSourceKey('qw-beta-1'),
      quickWinsTaskSourceKey('qw-gamma-1'),
    ]);

    const resumeA = await runQuickWinsImport({ file: fixturePath, apply: true, dryRun: false }, { apiFor: serverA.apiFor, receipts: receiptsA });
    expect(resumeA.ok).toBe(true);
    if (resumeA.ok) expect(resumeA.value.totals).toMatchObject({ create: 2, alreadyThere: 2, created: 2 });
    expect(serverA.tasks.size).toBe(4);
    expect(receiptsA.snapshot().pending).toEqual({});

    const serverB = createMockServer({ loseBulkResponseAfterOn: 1 });
    const receiptsB = memoryReceipts();
    const failB = await runQuickWinsImport({ file: fixturePath, apply: true, dryRun: false }, { apiFor: serverB.apiFor, receipts: receiptsB });
    expect(failB.ok).toBe(false);
    expect(serverB.tasks.size).toBe(2);
    expect(receiptsB.snapshot().markers[quickWinsTaskSourceKey('qw-alpha-1')]).toBeUndefined();

    const resumeB = await runQuickWinsImport({ file: fixturePath, apply: true, dryRun: false }, { apiFor: serverB.apiFor, receipts: receiptsB });
    expect(resumeB.ok).toBe(true);
    if (resumeB.ok) expect(resumeB.value.totals).toMatchObject({ create: 2, alreadyThere: 2, created: 2, recovered: 2 });
    expect(serverB.tasks.size).toBe(4);
    expect(receiptsB.snapshot().pending).toEqual({});
  });

  it('blocks --apply with zero writes on invalid server references, conflicts, mismatched workspace, symlinks, and errors', async () => {
    const missingProject = fixtureObject();
    missingProject.projects = [];
    const serverA = createMockServer({ forbidNonGet: true });
    const invalidRes = await runQuickWinsImport(
      { file: 'bad-ref.json', apply: true, dryRun: false },
      { apiFor: serverA.apiFor, receipts: memoryReceipts(), readText: () => JSON.stringify(missingProject) },
    );
    expect(invalidRes.ok).toBe(false);
    if (!invalidRes.ok) expect(invalidRes.error.code).toBe('validation');

    const unlinked = makeExistingWireTask({ id: pubId('tsk', 77), ref: 'WEB-7', title: 'Check footer links', externalRefs: [] });
    const serverB = createMockServer({ forbidNonGet: true, initialTasks: [unlinked] });
    const conflictRes = await runQuickWinsImport(
      { file: fixturePath, apply: true, dryRun: false },
      { apiFor: serverB.apiFor, receipts: memoryReceipts() },
    );
    expect(conflictRes.ok).toBe(false);
    if (!conflictRes.ok) expect(conflictRes.error.code).toBe('conflict');

    const wrongWsServer = createMockServer({ workspaceId: OTHER_WORKSPACE_ID, forbidNonGet: true });
    const wrongWsRes = await runQuickWinsImport(
      { file: fixturePath, apply: true, dryRun: false },
      { apiFor: wrongWsServer.apiFor, receipts: memoryReceipts({ workspaceId: WORKSPACE_ID, markers: {}, pending: {} }) },
    );
    expect(wrongWsRes.ok).toBe(false);
    if (!wrongWsRes.ok) expect(wrongWsRes.error.code).toBe('conflict');

    const failProjServer = createMockServer({ failProjectPostOn: 1 });
    const failProjRes = await runQuickWinsImport(
      { file: fixturePath, apply: true, dryRun: false },
      { apiFor: failProjServer.apiFor, receipts: memoryReceipts() },
    );
    expect(failProjRes.ok).toBe(false);
    if (!failProjRes.ok) expect(failProjRes.error.code).toBe('unavailable');

    const failLabelServer = createMockServer({ failLabelPostOn: 2 });
    const failLabelReceipts = memoryReceipts();
    const failLabelRes = await runQuickWinsImport(
      { file: fixturePath, apply: true, dryRun: false },
      { apiFor: failLabelServer.apiFor, receipts: failLabelReceipts },
    );
    expect(failLabelRes.ok).toBe(false);
    if (!failLabelRes.ok) expect(failLabelRes.error.message).toContain('label "BUCKET_BETA"');
    const resumeAfterLabel = await runQuickWinsImport(
      { file: fixturePath, apply: true, dryRun: false },
      { apiFor: failLabelServer.apiFor, receipts: failLabelReceipts },
    );
    expect(resumeAfterLabel.ok).toBe(true);
    expect(failLabelServer.tasks.size).toBe(4);

    const omittedServer = createMockServer({ omitBulkResultClientItemId: 'qw-alpha-2' });
    const omittedRes = await runQuickWinsImport(
      { file: fixturePath, apply: true, dryRun: false },
      { apiFor: omittedServer.apiFor, receipts: memoryReceipts() },
    );
    expect(omittedRes.ok).toBe(false);
    if (!omittedRes.ok) expect(omittedRes.error.code).toBe('internal');

    const unauthApi = () => createApiClient({
      baseUrl: 'https://mock.taskoid.test',
      fetchImpl: vi.fn<typeof fetch>(async () => problem('unauthorized', 'Authentication required')),
    });
    const unauth = await runQuickWinsImport({ file: fixturePath, apply: false, dryRun: false }, { apiFor: unauthApi, receipts: memoryReceipts() });
    expect(unauth.ok).toBe(false);
    if (!unauth.ok) expect(unauth.error.code).toBe('unauthorized');

    const vanished = createMockServer({ forbidNonGet: true, initialTasks: [makeExistingWireTask()], failGetTaskCode: 'not_found' });
    const vanishedRes = await runQuickWinsImport({ file: fixturePath, apply: false, dryRun: false }, { apiFor: vanished.apiFor, receipts: memoryReceipts() });
    expect(vanishedRes).toMatchObject({ ok: false, error: { code: 'not_found' } });

    const errGet = createMockServer({ forbidNonGet: true, initialTasks: [makeExistingWireTask()], failGetTaskCode: 'unavailable' });
    const errGetRes = await runQuickWinsImport({ file: fixturePath, apply: false, dryRun: false }, { apiFor: errGet.apiFor, receipts: memoryReceipts() });
    expect(errGetRes.ok).toBe(false);

    const dir = mkdtempSync(join(tmpdir(), 'taskoid-qw-fs-'));
    try {
      const link = join(dir, 'link.json');
      symlinkSync(fixturePath, link);
      const symRes = await runQuickWinsImport({ file: link, apply: false, dryRun: false }, { apiFor: serverA.apiFor, receipts: memoryReceipts() });
      expect(symRes.ok).toBe(false);
      if (!symRes.ok) expect(symRes.error.message).toContain('symbolic link');

      const dirRes = await runQuickWinsImport({ file: dir, apply: false, dryRun: false }, { apiFor: serverA.apiFor, receipts: memoryReceipts() });
      expect(dirRes.ok).toBe(false);
      if (!dirRes.ok) expect(dirRes.error.message).toContain('not a regular file');

      const realTarget = join(dir, 'target.json');
      writeFileSync(realTarget, '{}');
      const symlinkReceipt = join(dir, 'receipt-link.json');
      symlinkSync(realTarget, symlinkReceipt);
      const badRec = await runQuickWinsImport({ file: fixturePath, apply: false, dryRun: false }, { apiFor: serverA.apiFor, receipts: fileQuickWinsImportReceipts(symlinkReceipt) });
      expect(badRec.ok).toBe(false);
      if (!badRec.ok) expect(badRec.error.code).toBe('validation');

      const missing = await runQuickWinsImport({ file: join(dir, 'missing.json'), apply: false, dryRun: false }, { apiFor: serverA.apiFor, receipts: memoryReceipts() });
      expect(missing.ok).toBe(false);

      const badRecPath = join(dir, 'corrupt-rec.json');
      writeFileSync(badRecPath, '{broken');
      const corruptRun = await runQuickWinsImport({ file: fixturePath, apply: false, dryRun: false }, { apiFor: serverA.apiFor, receipts: fileQuickWinsImportReceipts(badRecPath) });
      expect(corruptRun.ok).toBe(false);
      if (!corruptRun.ok) expect(corruptRun.error.code).toBe('internal');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }

    const childProjectFile = {
      projects: [
        { key: 'CHILD', name: 'Child', parentId: 'PAR' },
        { key: 'PAR', name: 'Parent' },
      ],
      labels: [
        { name: 'BUCKET_ALPHA', color: 'red' },
        { name: 'BUCKET_BETA', color: 'orange' },
        { name: 'BUCKET_GAMMA', color: 'blue' },
        { name: 'BUCKET_DELTA', color: 'gray' },
      ],
      bucketLabels: ['BUCKET_ALPHA', 'BUCKET_BETA', 'BUCKET_GAMMA', 'BUCKET_DELTA'],
      taskoidPayload: [{
        mode: 'partial',
        ops: [
          { clientItemId: 'inb-task', op: 'create', input: { title: 'Inbox task', labelIds: ['BUCKET_ALPHA'] } },
          { clientItemId: 'pub-proj-task', op: 'create', input: { title: 'Public project task', projectId: P_WEB, labelIds: ['BUCKET_BETA'] } },
          { clientItemId: 'child-proj-task', op: 'create', input: { title: 'Child project task', projectId: 'CHILD', labelIds: ['BUCKET_GAMMA'] } },
        ],
      }],
    };
    const childServer = createMockServer();
    const childRes = await runQuickWinsImport(
      { file: 'child.json', apply: true, dryRun: false },
      { apiFor: childServer.apiFor, receipts: memoryReceipts(), readText: () => JSON.stringify(childProjectFile) },
    );
    expect(childRes.ok).toBe(true);
    if (childRes.ok) expect(childRes.value.projects.counts.created).toBe(2);
    const parentProj = [...childServer.projectMap.values()].find((p) => p.key === 'PAR');
    const childProj = [...childServer.projectMap.values()].find((p) => p.key === 'CHILD');
    expect(childProj?.parentId).toBe(parentProj?.id);
  });

  it('renders human-readable reports covering projects, labels, all task statuses, failures, and unassigned entries', () => {
    const output = renderQuickWinsImport({
      version: 1,
      dryRun: false,
      applied: true,
      workspaceId: WORKSPACE_ID,
      projects: {
        counts: { total: 5, create: 1, alreadyThere: 1, changed: 1, conflict: 1, invalid: 1, created: 1, recovered: 1 },
        items: [
          { key: 'DOC', name: 'Docs', jsonPath: '$.projects[0]', status: 'create', projectId: P_WEB, created: true },
          { key: 'WEB', name: 'Web', jsonPath: '$.projects[1]', status: 'alreadyThere', projectId: P_WEB, recovered: true },
          { key: 'OPS', name: 'Ops', jsonPath: '$.projects[2]', status: 'changed', projectId: P_OPS, diffs: [{ field: 'color', current: 'gray', desired: 'blue' }], recovered: true },
          { key: 'OLD', name: 'Old', jsonPath: '$.projects[3]', status: 'conflict', reasons: ['Archived'] },
          { key: 'BAD', name: 'Bad', jsonPath: '$.projects[4]', status: 'invalid', reasons: ['Cycle'] },
        ],
      },
      labels: {
        counts: { total: 5, create: 1, alreadyThere: 1, changed: 1, conflict: 1, invalid: 1, created: 1, recovered: 1 },
        items: [
          { name: 'L1', jsonPath: '$.labels[0]', status: 'create', labelId: L_ALPHA, created: true },
          { name: 'L2', jsonPath: '$.labels[1]', status: 'alreadyThere', labelId: L_ALPHA, recovered: true },
          { name: 'L3', jsonPath: '$.labels[2]', status: 'changed', labelId: L_FLAG, diffs: [{ field: 'color', current: 'gray', desired: 'red' }], recovered: true },
          { name: 'L4', jsonPath: '$.labels[3]', status: 'conflict', reasons: ['Deleted'] },
          { name: 'L5', jsonPath: '$.labels[4]', status: 'invalid', reasons: ['Bad'] },
        ],
      },
      totals: { total: 6, create: 2, alreadyThere: 1, changed: 1, conflict: 1, invalid: 1, created: 1, recovered: 1, failed: 1 },
      buckets: [
        {
          label: 'BUCKET_ALPHA',
          labelId: L_ALPHA,
          counts: { total: 5, create: 2, alreadyThere: 1, changed: 1, conflict: 1, invalid: 0 },
          entries: [
            { clientItemId: 'e1', title: 'Created', projectKey: 'WEB', batchIndex: 0, opIndex: 0, jsonPath: '$.taskoidPayload[0].ops[0]', status: 'create', taskRef: 'WEB-1', created: true },
            { clientItemId: 'e2', title: 'Failed', projectKey: 'WEB', batchIndex: 0, opIndex: 1, jsonPath: '$.taskoidPayload[0].ops[1]', status: 'create', applyError: { code: 'conflict', message: 'Trashed' } },
            { clientItemId: 'e3', title: 'Existing', projectKey: 'WEB', batchIndex: 0, opIndex: 2, jsonPath: '$.taskoidPayload[0].ops[2]', status: 'alreadyThere', taskRef: 'WEB-2', recovered: true },
            { clientItemId: 'e4', title: 'Changed', projectKey: 'WEB', batchIndex: 0, opIndex: 3, jsonPath: '$.taskoidPayload[0].ops[3]', status: 'changed', taskRef: 'WEB-3', diffs: [{ field: 'priority', current: 1, desired: 2 }], recovered: true },
            { clientItemId: 'e5', title: 'Conflict', projectKey: 'WEB', batchIndex: 0, opIndex: 4, jsonPath: '$.taskoidPayload[0].ops[4]', status: 'conflict', taskRef: 'WEB-4', reasons: ['Duplicate title'] },
          ],
        },
      ],
      unassigned: [
        { clientItemId: 'e6', title: 'Invalid', projectKey: null, batchIndex: 0, opIndex: 5, jsonPath: '$.taskoidPayload[0].ops[5]', status: 'invalid', reasons: ['Missing bucket label'] },
      ],
    });
    expect(output).toContain('1 failed');
    expect(output).toContain('! [failed:conflict] e2 [WEB]: Failed — Trashed');
    expect(output).toContain('Unassigned / invalid bucket label:');
    expect(output).toContain('x [invalid] e6: Invalid — Missing bucket label');
  });
});

describe('fileQuickWinsImportReceipts', () => {
  it('writes atomically with 0600 permissions, enforces exclusive locks, and refuses corrupt receipts', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'taskoid-qw-receipts-'));
    try {
      const path = quickWinsReceiptFile('https://taskoid.example', 'acme', dir);
      const store = fileQuickWinsImportReceipts(path);
      expect(store.read()).toEqual(emptyQuickWinsReceipts());

      const locked = await store.exclusive(async () => {
        store.save({
          workspaceId: WORKSPACE_ID,
          markers: {
            [quickWinsProjectSourceKey('DOC')]: P_WEB,
            [quickWinsLabelSourceKey('BUCKET_ALPHA')]: L_ALPHA,
            [quickWinsTaskSourceKey('qw-alpha-1')]: pubId('tsk', 1),
          },
          pending: {},
        });
        const contended = await store.exclusive(async () => {
          throw new Error('Should not run while locked');
        });
        expect(contended.ok).toBe(false);
        if (!contended.ok) expect(contended.error.code).toBe('idempotency_in_progress');
        return { ok: true as const, value: true };
      });
      expect(locked.ok).toBe(true);
      expect(statSync(path).mode & 0o777).toBe(0o600);
      expect(store.read().markers[quickWinsTaskSourceKey('qw-alpha-1')]).toBe(pubId('tsk', 1));

      mkdirSync(join(dir, 'corrupt'), { recursive: true });
      const badPath = join(dir, 'corrupt', 'receipts.json');
      writeFileSync(badPath, '{corrupt');
      expect(() => fileQuickWinsImportReceipts(badPath).read()).toThrow('Cannot read the quick wins import receipts');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('taskoid import quick-wins CLI wiring', () => {
  it('routes default dry run, global --dry-run over --apply, and invalid-file validation through program.ts', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'taskoid-qw-cli-'));
    const origHome = process.env['HOME'];
    const origOrigin = process.env['TASKOID_ORIGIN'];
    const origWorkspace = process.env['TASKOID_WORKSPACE'];
    const origExit = process.exitCode;
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const runCli = async (argv: string[], fetchImpl: typeof fetch) => {
      vi.stubGlobal('fetch', fetchImpl);
      vi.resetModules();
      logSpy.mockClear();
      errSpy.mockClear();
      process.exitCode = 0;
      const { program } = await import('./program.js');
      await program.parseAsync(['node', 'taskoid', ...argv]);
    };

    try {
      process.env['HOME'] = dir;
      process.env['TASKOID_ORIGIN'] = 'https://mock.taskoid.test';
      process.env['TASKOID_WORKSPACE'] = 'acme';

      const dryServer = createMockServer({ forbidNonGet: true });
      await runCli(['--json', 'import', 'quick-wins', fixturePath], dryServer.fetchImpl);
      expect(process.exitCode).toBe(0);
      expect(logSpy).toHaveBeenCalledTimes(1);
      expect(JSON.parse(String(logSpy.mock.calls[0]?.[0]))).toMatchObject({
        ok: true,
        data: { dryRun: true, applied: false, totals: { total: 4, create: 4, created: 0 } },
      });
      expect(dryServer.methodsSeen.every((method) => method === 'GET')).toBe(true);

      const origin = 'https://mock.taskoid.test';
      const config = join(dir, '.config', 'taskoid', 'config.json');
      mkdirSync(join(dir, '.config', 'taskoid'), { recursive: true });
      const credentials = JSON.stringify({ version: 2, currentOrigin: origin, profiles: {
        [origin]: { token: null, tenant: 'acme', oauth: {
          accessToken: 'tkat_example', refreshToken: 'tkrt_example', clientId: 'taskoid-cli',
          expiresAt: '2000-01-01T00:00:00.000Z', issuer: origin, resource: origin, scopes: ['tasks:read'],
          tokenEndpoint: `${origin}/oauth/token`, revocationEndpoint: null,
        } },
      } });
      writeFileSync(config, credentials, { mode: 0o600 });
      const overrideServer = createMockServer({ forbidNonGet: true });
      await runCli(['--json', '--dry-run', 'import', 'quick-wins', fixturePath, '--apply'], overrideServer.fetchImpl);
      expect(process.exitCode).toBe(0);
      expect(readFileSync(config, 'utf8')).toBe(credentials);
      expect(new Headers(overrideServer.fetchImpl.mock.calls[0]?.[1]?.headers).get('authorization')).toBe('Bearer tkat_example');
      expect(overrideServer.methodsSeen.every((method) => method === 'GET')).toBe(true);

      const invalidPath = join(dir, 'bad.json');
      writeFileSync(invalidPath, JSON.stringify({ bucketLabels: [], taskoidPayload: [], stray: true }));
      const invalidServer = createMockServer({ forbidNonGet: true });
      await runCli(['--json', 'import', 'quick-wins', invalidPath, '--apply'], invalidServer.fetchImpl);
      expect(process.exitCode).toBe(2);
      expect(invalidServer.fetchImpl).not.toHaveBeenCalled();
      expect(logSpy).toHaveBeenCalledTimes(1);
      expect(problemSchema.parse(JSON.parse(String(logSpy.mock.calls[0]?.[0])))).toMatchObject({ code: 'validation' });
    } finally {
      vi.unstubAllGlobals();
      vi.restoreAllMocks();
      process.exitCode = origExit;
      if (origHome === undefined) delete process.env['HOME']; else process.env['HOME'] = origHome;
      if (origOrigin === undefined) delete process.env['TASKOID_ORIGIN']; else process.env['TASKOID_ORIGIN'] = origOrigin;
      if (origWorkspace === undefined) delete process.env['TASKOID_WORKSPACE']; else process.env['TASKOID_WORKSPACE'] = origWorkspace;
      rmSync(dir, { recursive: true, force: true });
    }
  }, 15_000);
});
