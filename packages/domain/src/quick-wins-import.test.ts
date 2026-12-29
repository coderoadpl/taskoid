import { describe, expect, it } from 'vitest';
import fixture from './quick-wins-import-fixture.json';
import {
  parseQuickWinsFile, planQuickWinsImport, QUICK_WINS_BULK_MAX_OPS, QUICK_WINS_EXTERNAL_SOURCE,
  quickWinsFileSchema, quickWinsLabelSourceKey, quickWinsProjectSourceKey, quickWinsTaskSourceKey,
  type QuickWinsExistingLabel, type QuickWinsExistingProject, type QuickWinsExistingTask, type QuickWinsWorkspaceState,
} from './quick-wins-import.js';

const W = 'wsp_01j0000000e008000000000001';
const P_WEB = 'prj_01j0000000e008000000000001';
const P_OPS = 'prj_01j0000000e008000000000002';
const P_INB = 'prj_01j0000000e008000000000003';
const P_ARC = 'prj_01j0000000e008000000000004';
const S_COPY = 'sec_01j0000000e008000000000001';
const S_ARC = 'sec_01j0000000e008000000000002';
const ST_WEB_TODO = 'sts_01j0000000e008000000000001';
const ST_WEB_PROG = 'sts_01j0000000e008000000000002';
const ST_WEB_DONE = 'sts_01j0000000e008000000000003';
const ST_WEB_ARC = 'sts_01j0000000e008000000000004';
const ST_OPS_TODO = 'sts_01j0000000e008000000000005';
const ST_INB_TODO = 'sts_01j0000000e008000000000006';
const L_ALPHA = 'lbl_01j0000000e008000000000001';
const L_BETA = 'lbl_01j0000000e008000000000002';
const L_GAMMA = 'lbl_01j0000000e008000000000003';
const L_DELTA = 'lbl_01j0000000e008000000000004';
const L_FLAG = 'lbl_01j0000000e008000000000005';
const T_1 = 'tsk_01j0000000e008000000000001';
const T_2 = 'tsk_01j0000000e008000000000002';
const T_3 = 'tsk_01j0000000e008000000000003';

const existingProject = (overrides: Partial<QuickWinsExistingProject>): QuickWinsExistingProject => ({
  id: P_WEB,
  key: 'WEB',
  name: 'Website',
  description: 'The public site',
  color: 'gray',
  icon: null,
  sensitivity: 'normal',
  parentId: null,
  estimateScheme: 'count',
  isInbox: false,
  archivedAt: null,
  ...overrides,
});

const existingLabel = (overrides: Partial<QuickWinsExistingLabel>): QuickWinsExistingLabel => ({
  id: L_ALPHA,
  name: 'BUCKET_ALPHA',
  color: 'red',
  ...overrides,
});

const baseState = (overrides: Partial<QuickWinsWorkspaceState> = {}): QuickWinsWorkspaceState => ({
  workspaceId: W,
  projects: [
    existingProject({ id: P_WEB, key: 'WEB', name: 'Website', description: 'The public site' }),
    existingProject({ id: P_OPS, key: 'OPS', name: 'Operations', description: '' }),
    existingProject({ id: P_INB, key: 'INB', name: 'Inbox', description: '', isInbox: true }),
    existingProject({ id: P_ARC, key: 'OLD', name: 'Legacy', description: '', archivedAt: '2026-01-01T00:00:00.000Z' }),
  ],
  sections: [
    { id: S_COPY, projectId: P_WEB, name: 'Copywriting', archivedAt: null },
    { id: S_ARC, projectId: P_WEB, name: 'Retired', archivedAt: '2026-01-01T00:00:00.000Z' },
  ],
  statuses: [
    { id: ST_WEB_TODO, projectId: P_WEB, name: 'Todo', category: 'unstarted', isDefault: true, archivedAt: null },
    { id: ST_WEB_PROG, projectId: P_WEB, name: 'In progress', category: 'started', isDefault: false, archivedAt: null },
    { id: ST_WEB_DONE, projectId: P_WEB, name: 'Done', category: 'completed', isDefault: false, archivedAt: null },
    { id: ST_WEB_ARC, projectId: P_WEB, name: 'Retired', category: 'started', isDefault: false, archivedAt: '2026-01-01T00:00:00.000Z' },
    { id: ST_OPS_TODO, projectId: P_OPS, name: 'Todo', category: 'unstarted', isDefault: true, archivedAt: null },
    { id: ST_INB_TODO, projectId: P_INB, name: 'Todo', category: 'unstarted', isDefault: true, archivedAt: null },
  ],
  labels: [
    existingLabel({ id: L_ALPHA, name: 'BUCKET_ALPHA', color: 'red' }),
    existingLabel({ id: L_BETA, name: 'BUCKET_BETA', color: 'orange' }),
    existingLabel({ id: L_GAMMA, name: 'BUCKET_GAMMA', color: 'blue' }),
    existingLabel({ id: L_DELTA, name: 'BUCKET_DELTA', color: 'gray' }),
    existingLabel({ id: L_FLAG, name: 'flag-review', color: 'purple' }),
  ],
  tasks: [],
  ...overrides,
});

const existingTask = (overrides: Partial<QuickWinsExistingTask> = {}): QuickWinsExistingTask => ({
  id: T_1,
  ref: 'WEB-1',
  title: 'Fix hero heading spacing',
  description: 'Tighten top margin on narrow screens.',
  parentId: null,
  epicId: null,
  projectId: P_WEB,
  statusId: ST_WEB_TODO,
  sectionId: null,
  priority: 2,
  labelIds: [L_ALPHA, L_FLAG],
  due: { kind: 'date', date: '2027-02-10' },
  deadline: null,
  start: null,
  durationMinutes: 15,
  estimate: 1,
  blocked: false,
  blockedReason: null,
  assigneeActorId: null,
  externalRefs: [{ source: QUICK_WINS_EXTERNAL_SOURCE, id: 'qw-alpha-1' }],
  ...overrides,
});

const parseBase = () => quickWinsFileSchema.parse(structuredClone(fixture));

describe('quickWinsFileSchema and parseQuickWinsFile', () => {
  it('accepts the valid neutral fixture with two bulk batches, projects, labels, and four bucket labels', () => {
    const parsed = parseQuickWinsFile(fixture);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.value.projects).toHaveLength(3);
    expect(parsed.value.labels).toHaveLength(5);
    expect(parsed.value.bucketLabels).toHaveLength(4);
    expect(parsed.value.taskoidPayload).toHaveLength(2);
    expect(parsed.value.taskoidPayload[0]?.mode).toBe('partial');
  });

  it('accepts a 69-task payload split across 50 + 19 ops and rejects a 51-op batch before any request', () => {
    const makeOp = (idx: number) => ({
      clientItemId: `item-${String(idx)}`,
      op: 'create' as const,
      input: {
        title: `Task ${String(idx)}`,
        projectId: 'WEB',
        labelIds: [idx % 2 === 0 ? 'BUCKET_ALPHA' : 'BUCKET_BETA'],
      },
    });
    const sixtyNine = {
      projects: [],
      labels: [],
      bucketLabels: ['BUCKET_ALPHA', 'BUCKET_BETA', 'BUCKET_GAMMA', 'BUCKET_DELTA'],
      taskoidPayload: [
        { mode: 'partial', ops: Array.from({ length: QUICK_WINS_BULK_MAX_OPS }, (_, i) => makeOp(i + 1)) },
        { mode: 'partial', ops: Array.from({ length: 19 }, (_, i) => makeOp(i + 51)) },
      ],
    };
    expect(parseQuickWinsFile(sixtyNine).ok).toBe(true);

    const fiftyOne = {
      ...sixtyNine,
      taskoidPayload: [
        { mode: 'partial', ops: Array.from({ length: QUICK_WINS_BULK_MAX_OPS + 1 }, (_, i) => makeOp(i + 1)) },
      ],
    };
    const bad = parseQuickWinsFile(fiftyOne);
    expect(bad.ok).toBe(false);
    if (!bad.ok) expect(bad.error.map((e) => e.path)).toContain('$.taskoidPayload[0].ops');
  });

  it('rejects unknown fields, non-create ops, unsupported placeholders, and bad values with exact JSON paths', () => {
    const bad = {
      extraTop: true,
      'odd-key': 1,
      projects: [{ key: 'bad', name: 'Bad', extraProj: 1 }],
      labels: [{ name: 'Valid', extraLabel: true }],
      bucketLabels: ['BUCKET_ALPHA', '{{BUCKET_BETA}}', L_GAMMA],
      taskoidPayload: [
        {
          mode: 'partial',
          extraBatch: true,
          ops: [
            {
              clientItemId: '   ',
              op: 'update',
              extraOp: 1,
              input: {
                title: '   ',
                projectId: '{{WEB_ID}}',
                statusId: '${TODO_STATUS}',
                labelIds: ['<LABEL_1>'],
                priority: 9,
                extraInput: 42,
                due: { kind: 'date', date: '2027-02-10', bonus: true },
              },
            },
            {
              clientItemId: 'bad-proj-ref',
              op: 'create',
              input: {
                title: 'Bad project key',
                projectId: 'not-a-key',
                labelIds: ['BUCKET_ALPHA'],
                durationMinutes: 0,
                estimate: -1,
                blockedReason: 'x'.repeat(281),
              },
            },
          ],
        },
      ],
    };
    const res = parseQuickWinsFile(bad);
    expect(res.ok).toBe(false);
    if (res.ok) return;
    const paths = res.error.map((issue) => issue.path);
    expect(paths).toEqual(expect.arrayContaining([
      '$.extraTop',
      '$["odd-key"]',
      '$.projects[0].key',
      '$.projects[0].extraProj',
      '$.labels[0].extraLabel',
      '$.bucketLabels',
      '$.bucketLabels[1]',
      '$.bucketLabels[2]',
      '$.taskoidPayload[0].extraBatch',
      '$.taskoidPayload[0].ops[0].clientItemId',
      '$.taskoidPayload[0].ops[0].op',
      '$.taskoidPayload[0].ops[0].extraOp',
      '$.taskoidPayload[0].ops[0].input.title',
      '$.taskoidPayload[0].ops[0].input.projectId',
      '$.taskoidPayload[0].ops[0].input.statusId',
      '$.taskoidPayload[0].ops[0].input.labelIds[0]',
      '$.taskoidPayload[0].ops[0].input.priority',
      '$.taskoidPayload[0].ops[0].input.extraInput',
      '$.taskoidPayload[0].ops[0].input.due.bonus',
      '$.taskoidPayload[0].ops[1].input.projectId',
      '$.taskoidPayload[0].ops[1].input.durationMinutes',
      '$.taskoidPayload[0].ops[1].input.estimate',
      '$.taskoidPayload[0].ops[1].input.blockedReason',
    ]));
    expect(res.error.find((i) => i.path === '$.extraTop')?.message).toContain('Unknown field');
    expect(res.error.find((i) => i.path === '$.taskoidPayload[0].ops[0].input.projectId')?.message).toContain('placeholder');
  });

  it('rejects duplicates across projects, labels, bucketLabels, clientItemId across batches, and mismatched quick-wins externalRefs', () => {
    const dup = parseBase();
    const firstProject = dup.projects[0];
    if (!firstProject) throw new Error('Bad fixture');
    dup.projects.push({ ...firstProject, name: 'Duplicate key' });
    dup.labels.push({ name: 'bucket_alpha', color: 'gray' });
    dup.bucketLabels[3] = 'bucket_alpha';
    const batch1Op = dup.taskoidPayload[1]?.ops[0];
    const batch0Op = dup.taskoidPayload[0]?.ops[0];
    if (!batch0Op || !batch1Op) throw new Error('Bad fixture');
    batch1Op.clientItemId = batch0Op.clientItemId;
    batch0Op.input.labelIds.push('bucket_alpha');
    batch0Op.input.externalRefs = [{ source: QUICK_WINS_EXTERNAL_SOURCE, id: 'wrong-id' }];

    expect(quickWinsFileSchema.safeParse(dup).success).toBe(false);
    const parsed = parseQuickWinsFile(dup);
    expect(parsed.ok).toBe(false);
    if (parsed.ok) return;
    expect(parsed.error).toEqual(expect.arrayContaining([
      expect.objectContaining({ path: '$.projects[3].key', message: expect.stringContaining('Duplicate project key') }),
      expect.objectContaining({ path: '$.labels[5].name', message: expect.stringContaining('Duplicate label') }),
      expect.objectContaining({ path: '$.bucketLabels[3]', message: expect.stringContaining('Duplicate label') }),
      expect.objectContaining({ path: '$.taskoidPayload[1].ops[0].clientItemId', message: expect.stringContaining('Duplicate clientItemId') }),
      expect.objectContaining({ path: '$.taskoidPayload[0].ops[0].input.labelIds[2]', message: expect.stringContaining('Duplicate label') }),
      expect.objectContaining({ path: '$.taskoidPayload[0].ops[0].input.externalRefs[0].id', message: expect.stringContaining('must match clientItemId') }),
    ]));

    const mixedWithSchemaErr = structuredClone(dup);
    if (mixedWithSchemaErr.taskoidPayload[0]?.ops[1]) {
      mixedWithSchemaErr.taskoidPayload[0].ops[1].input.priority = 99;
    }
    const mixed = parseQuickWinsFile(mixedWithSchemaErr);
    expect(mixed.ok).toBe(false);
    if (!mixed.ok) {
      expect(mixed.error.map((i) => i.path)).toEqual(expect.arrayContaining([
        '$.taskoidPayload[0].ops[1].input.priority',
        '$.taskoidPayload[1].ops[0].clientItemId',
        '$.projects[3].key',
        '$.labels[5].name',
      ]));
    }
    expect(parseQuickWinsFile(null).ok).toBe(false);
  });
});

describe('planQuickWinsImport', () => {
  it('plans project creates, label creates, and four buckets (including empty bucket) cleanly', () => {
    const file = parseBase();
    const plan = planQuickWinsImport(file, baseState({ labels: [] }));
    expect(plan.invalidErrors).toEqual([]);
    expect(plan.conflictErrors).toEqual([]);
    expect(plan.projects.counts).toEqual({ total: 3, create: 1, alreadyThere: 2, changed: 0, conflict: 0, invalid: 0 });
    expect(plan.projects.operations.map((op) => op.key)).toEqual(['DOC']);
    expect(plan.labels.counts).toEqual({ total: 5, create: 5, alreadyThere: 0, changed: 0, conflict: 0, invalid: 0 });
    expect(plan.totals).toEqual({ total: 4, create: 4, alreadyThere: 0, changed: 0, conflict: 0, invalid: 0 });
    expect(plan.buckets.map((b) => [b.label, b.counts.total])).toEqual([
      ['BUCKET_ALPHA', 2],
      ['BUCKET_BETA', 1],
      ['BUCKET_GAMMA', 1],
      ['BUCKET_DELTA', 0],
    ]);
    expect(plan.taskOperations[3]?.projectRef).toEqual({ kind: 'plannedKey', key: 'DOC' });
    expect(plan.taskOperations[3]?.statusRef).toEqual({ kind: 'plannedProjectStatusName', projectKey: 'DOC', name: 'Backlog' });
    expect(plan.taskOperations[0]?.baseInput.externalRefs).toEqual([{ source: QUICK_WINS_EXTERNAL_SOURCE, id: 'qw-alpha-1' }]);
  });

  it('orders parent projects before children and rejects cycles and depth > 3', () => {
    const file = parseBase();
    file.projects = [
      { key: 'CHILD', name: 'Child', description: '', color: 'gray', icon: null, sensitivity: 'normal', parentId: 'PAR', estimateScheme: 'count' },
      { key: 'PAR', name: 'Parent', description: '', color: 'gray', icon: null, sensitivity: 'normal', parentId: null, estimateScheme: 'count' },
      { key: 'DOC', name: 'Documentation', description: '', color: 'blue', icon: null, sensitivity: 'normal', parentId: null, estimateScheme: 'count' },
    ];
    const plan = planQuickWinsImport(file, baseState());
    expect(plan.projects.operations.map((op) => op.key)).toEqual(['PAR', 'CHILD', 'DOC']);

    const cyclic = parseBase();
    cyclic.projects = [
      { key: 'CYCA', name: 'A', description: '', color: 'gray', icon: null, sensitivity: 'normal', parentId: 'CYCB', estimateScheme: 'count' },
      { key: 'CYCB', name: 'B', description: '', color: 'gray', icon: null, sensitivity: 'normal', parentId: 'CYCA', estimateScheme: 'count' },
      { key: 'DOC', name: 'Documentation', description: '', color: 'blue', icon: null, sensitivity: 'normal', parentId: null, estimateScheme: 'count' },
    ];
    const cycPlan = planQuickWinsImport(cyclic, baseState());
    expect(cycPlan.projects.counts.invalid).toBe(2);

    const deep = parseBase();
    deep.projects = [
      { key: 'L1', name: 'L1', description: '', color: 'gray', icon: null, sensitivity: 'normal', parentId: null, estimateScheme: 'count' },
      { key: 'L2', name: 'L2', description: '', color: 'gray', icon: null, sensitivity: 'normal', parentId: 'L1', estimateScheme: 'count' },
      { key: 'L3', name: 'L3', description: '', color: 'gray', icon: null, sensitivity: 'normal', parentId: 'L2', estimateScheme: 'count' },
      { key: 'L4', name: 'L4', description: '', color: 'gray', icon: null, sensitivity: 'normal', parentId: 'L3', estimateScheme: 'count' },
      { key: 'DOC', name: 'Documentation', description: '', color: 'blue', icon: null, sensitivity: 'normal', parentId: null, estimateScheme: 'count' },
    ];
    const deepPlan = planQuickWinsImport(deep, baseState());
    expect(deepPlan.projects.items.find((p) => p.key === 'L4')).toMatchObject({
      status: 'invalid',
      reasons: [expect.stringContaining('maximum depth of 3')],
    });
  });

  it('matches identical existing tasks as alreadyThere, normalizes instants, ignores status when omitted, and records reconciliations', () => {
    const file = parseBase();
    const op0 = file.taskoidPayload[0]?.ops[0];
    const op1 = file.taskoidPayload[0]?.ops[1];
    if (!op0 || !op1) throw new Error('Missing ops');
    op0.input.due = { kind: 'instant', at: '2027-02-10T09:00:00Z', tz: 'Europe/Warsaw' };
    delete op0.input.statusId;

    const plan = planQuickWinsImport(file, baseState({
      tasks: [
        existingTask({
          statusId: ST_WEB_DONE,
          due: { kind: 'instant', at: '2027-02-10T09:00:00.000Z', tz: 'Europe/Warsaw' },
        }),
        existingTask({
          id: T_2,
          ref: 'WEB-2',
          title: 'Check footer links',
          description: '',
          priority: 3,
          labelIds: [L_ALPHA],
          due: null,
          durationMinutes: null,
          estimate: null,
          externalRefs: [{ source: QUICK_WINS_EXTERNAL_SOURCE, id: 'qw-alpha-2' }],
        }),
      ],
      markers: { [quickWinsTaskSourceKey('qw-alpha-1')]: T_1 },
    }));
    expect(plan.totals).toEqual({ total: 4, create: 2, alreadyThere: 2, changed: 0, conflict: 0, invalid: 0 });
    expect(plan.reconciliations).toContainEqual(expect.objectContaining({
      kind: 'task', sourceKey: quickWinsTaskSourceKey('qw-alpha-2'), entityId: T_2,
    }));
  });

  it('reports differing existing projects, labels, and tasks as changed with exact field diffs and never schedules creates for them', () => {
    const file = parseBase();
    const op0 = file.taskoidPayload[0]?.ops[0];
    if (!op0) throw new Error('Missing op0');
    op0.input.deadline = { kind: 'date', date: '2027-02-15' };
    op0.input.start = { kind: 'instant', at: '2027-02-01T08:00:00Z', tz: 'UTC' };
    op0.input.blocked = true;
    op0.input.blockedReason = 'Blocked reason';

    const state = baseState({
      projects: [
        existingProject({ id: P_WEB, key: 'WEB', name: 'Renamed Site', description: 'Other', color: 'green' }),
        existingProject({ id: P_OPS, key: 'OPS', name: 'Operations', description: '' }),
        existingProject({ id: P_INB, key: 'INB', name: 'Inbox', description: '', isInbox: true }),
      ],
      labels: [
        existingLabel({ id: L_ALPHA, name: 'BUCKET_ALPHA', color: 'blue' }),
        existingLabel({ id: L_BETA, name: 'BUCKET_BETA', color: 'orange' }),
        existingLabel({ id: L_GAMMA, name: 'BUCKET_GAMMA', color: 'blue' }),
        existingLabel({ id: L_DELTA, name: 'BUCKET_DELTA', color: 'gray' }),
        existingLabel({ id: L_FLAG, name: 'flag-review', color: 'purple' }),
      ],
      tasks: [
        existingTask({
          projectId: P_OPS,
          statusId: ST_WEB_PROG,
          sectionId: S_COPY,
          title: 'Edited in UI',
          description: 'Edited description',
          priority: 1,
          labelIds: [L_BETA],
          due: { kind: 'instant', at: '2027-02-10T09:00:00.000Z', tz: 'UTC' },
          deadline: { kind: 'date', date: '2027-02-16' },
          start: { kind: 'instant', at: '2027-02-01T09:00:00.000Z', tz: 'UTC' },
          durationMinutes: 30,
          estimate: 2,
          blocked: false,
          blockedReason: null,
          externalRefs: [],
        }),
      ],
      markers: {
        [quickWinsProjectSourceKey('WEB')]: P_WEB,
        [quickWinsLabelSourceKey('BUCKET_ALPHA')]: L_ALPHA,
        [quickWinsTaskSourceKey('qw-alpha-1')]: T_1,
      },
    });
    const plan = planQuickWinsImport(file, state);
    expect(plan.projects.items[0]).toMatchObject({ status: 'changed', diffs: [expect.objectContaining({ field: 'name' }), expect.objectContaining({ field: 'description' }), expect.objectContaining({ field: 'color' })] });
    expect(plan.labels.items[0]).toMatchObject({ status: 'changed', diffs: [expect.objectContaining({ field: 'color' })] });
    expect(plan.buckets[0]?.entries[0]).toMatchObject({ status: 'changed', taskId: T_1, taskRef: 'WEB-1' });
    expect(plan.buckets[0]?.entries[0]?.diffs?.map((d) => d.field)).toEqual([
      'project', 'section', 'status', 'title', 'description', 'priority', 'labels', 'due', 'deadline', 'start',
      'durationMinutes', 'estimate', 'blocked', 'blockedReason', 'externalRefs',
    ]);
    expect(plan.taskOperations.some((op) => op.clientItemId === 'qw-alpha-1')).toBe(false);
  });

  it('detects conflicts for unlinked title duplicates, duplicate titles in file, missing receipt targets, receipt mismatches, archived projects, and multiple externalRefs', () => {
    const file = parseBase();
    file.projects.push(
      { key: 'OLD', name: 'Legacy', description: '', color: 'gray', icon: null, sensitivity: 'normal', parentId: null, estimateScheme: 'count' },
      { key: 'EXT', name: 'External', description: '', color: 'gray', icon: null, sensitivity: 'normal', parentId: null, estimateScheme: 'count' },
    );
    file.taskoidPayload[1]?.ops.push({
      clientItemId: 'qw-beta-dup-title',
      op: 'create',
      input: {
        title: '  document  backup schedule ',
        description: '',
        parentId: null,
        projectId: 'OPS',
        sectionId: null,
        priority: 4,
        labelIds: ['BUCKET_BETA'],
        due: null,
        deadline: null,
        start: null,
        durationMinutes: null,
        estimate: null,
        blocked: false,
        blockedReason: null,
        assigneeActorId: null,
        externalRefs: [],
        allowTerminal: false,
      },
    });
    const plan = planQuickWinsImport(file, baseState({
      tasks: [
        existingTask({ id: T_2, ref: 'WEB-9', title: 'check footer links', externalRefs: [] }),
        existingTask({ id: T_3, ref: 'OPS-3', projectId: P_OPS, statusId: ST_OPS_TODO, title: 'Archive outdated drafts', externalRefs: [{ source: QUICK_WINS_EXTERNAL_SOURCE, id: 'qw-gamma-1' }] }),
      ],
      markers: {
        [quickWinsTaskSourceKey('qw-alpha-1')]: T_1,
        [quickWinsTaskSourceKey('qw-gamma-1')]: T_2,
        [quickWinsProjectSourceKey('EXT')]: 'prj_01j0000000e008000000000099',
        [quickWinsLabelSourceKey('flag-review')]: 'lbl_01j0000000e008000000000099',
      },
    }));
    expect(plan.projects.items.find((p) => p.key === 'OLD')).toMatchObject({ status: 'conflict' });
    expect(plan.projects.items.find((p) => p.key === 'EXT')).toMatchObject({ status: 'conflict' });
    expect(plan.labels.items.find((l) => l.name === 'flag-review')).toMatchObject({ status: 'conflict' });
    expect(plan.totals.conflict).toBe(5);
    expect(plan.buckets[0]?.entries[0]).toMatchObject({ status: 'conflict', reasons: [expect.stringContaining('no longer active')] });
    expect(plan.buckets[0]?.entries[1]).toMatchObject({ status: 'conflict', reasons: [expect.stringContaining('without matching external reference')] });
    expect(plan.buckets[1]?.entries[0]).toMatchObject({ status: 'conflict', reasons: [expect.stringContaining('within file')] });
    expect(plan.buckets[2]?.entries[0]).toMatchObject({ status: 'conflict', reasons: [expect.stringContaining('Local receipt points to')] });

    const multiRefPlan = planQuickWinsImport(parseBase(), baseState({
      tasks: [
        existingTask({ id: T_1, ref: 'WEB-1' }),
        existingTask({ id: T_2, ref: 'WEB-2' }),
      ],
    }));
    expect(multiRefPlan.buckets[0]?.entries[0]).toMatchObject({ status: 'conflict', reasons: [expect.stringContaining('Multiple existing tasks')] });
  });

  it('flags missing/archived projects, sections, statuses, terminal statuses, missing/multi bucket labels, and Inbox omission cleanly', () => {
    const file = parseBase();
    const b0 = file.taskoidPayload[0];
    const b1 = file.taskoidPayload[1];
    if (!b0?.ops[0] || !b0.ops[1] || !b1?.ops[0] || !b1.ops[1]) throw new Error('Bad fixture');
    b0.ops[0].input.projectId = 'NOPE';
    b0.ops[0].input.labelIds = ['flag-review'];
    b0.ops[1].input.statusId = 'Done';
    b0.ops[1].input.sectionId = S_ARC;
    b0.ops[1].input.labelIds = ['BUCKET_ALPHA', 'BUCKET_BETA'];
    b1.ops[0].input.projectId = P_ARC;
    b1.ops[0].input.completedAt = '2027-02-01T00:00:00Z';
    b1.ops[1].input.statusId = 'NoSuchStatus';
    b1.ops[1].input.sectionId = S_COPY;

    const plan = planQuickWinsImport(file, baseState());
    expect(plan.totals.invalid).toBe(4);
    expect(plan.unassigned).toHaveLength(2);
    expect(plan.invalidErrors.map((e) => e.message)).toEqual(expect.arrayContaining([
      expect.stringContaining('not declared in projects[]'),
      expect.stringContaining('does not carry any of the 4 bucket labels'),
      expect.stringContaining('carries multiple bucket labels'),
      expect.stringContaining('is terminal (completed)'),
      expect.stringContaining('is archived'),
      expect.stringContaining('completedAt requires'),
      expect.stringContaining('not one of the default statuses'),
      expect.stringContaining('before the project is created'),
    ]));

    const inboxFile = parseBase();
    if (inboxFile.taskoidPayload[0]?.ops[0]) {
      delete inboxFile.taskoidPayload[0].ops[0].input.projectId;
      delete inboxFile.taskoidPayload[0].ops[0].input.statusId;
      inboxFile.taskoidPayload[0].ops[0].input.labelIds = [L_ALPHA];
    }
    const inboxPlan = planQuickWinsImport(inboxFile, baseState());
    expect(inboxPlan.taskOperations[0]?.projectRef).toEqual({ kind: 'id', id: P_INB });
    expect(inboxPlan.buckets[0]?.entries[0]?.projectKey).toBe('INB');

    const noInboxPlan = planQuickWinsImport(inboxFile, baseState({
      projects: [
        existingProject({ id: P_WEB, key: 'WEB', name: 'Website', description: 'The public site' }),
        existingProject({ id: P_OPS, key: 'OPS', name: 'Operations', description: '' }),
      ],
    }));
    expect(noInboxPlan.invalidErrors).toContainEqual(expect.objectContaining({ message: expect.stringContaining('Inbox project (INB) was not found') }));
  });

  it('covers public ID references, archived/ambiguous statuses & labels, live ancestor depth, and remaining diff/conflict paths', () => {
    const P_MISSING = 'prj_01j0000000e008000000000098';
    const P_L1 = 'prj_01j0000000e008000000000091';
    const P_L2 = 'prj_01j0000000e008000000000092';
    const P_L3 = 'prj_01j0000000e008000000000093';
    const ST_MISSING = 'sts_01j0000000e008000000000098';
    const ST_WEB_DUP = 'sts_01j0000000e008000000000097';
    const L_MISSING = 'lbl_01j0000000e008000000000098';
    const L_DUP = 'lbl_01j0000000e008000000000097';
    const S_MISSING = 'sec_01j0000000e008000000000098';
    const EPIC_1 = 'epc_01j0000000e008000000000001';
    const ACT_1 = 'act_01j0000000e008000000000001';

    const rawBad = {
      projects: [null, { key: 'WEB', name: 'A' }],
      labels: [null, { name: '   ' }],
      bucketLabels: [123, '   ', L_ALPHA, L_ALPHA],
      taskoidPayload: [null, {
        mode: 'partial',
        ops: [null, {
          clientItemId: 'bad-due',
          op: 'create',
          input: { title: 'Bad due', due: { kind: 'bogus' }, labelIds: [123, '   ', L_ALPHA, L_ALPHA], externalRefs: [null] },
        }],
      }],
    };
    const rawRes = parseQuickWinsFile(rawBad);
    expect(rawRes.ok).toBe(false);
    if (!rawRes.ok) {
      expect(rawRes.error.map((e) => e.path)).toEqual(expect.arrayContaining([
        '$.bucketLabels[3]',
        '$.taskoidPayload[1].ops[1].input.labelIds[3]',
      ]));
    }

    const edgeFile = parseBase();
    edgeFile.projects = [
      { key: 'WEB', name: 'Website', description: 'The public site', color: 'gray', icon: 'globe', sensitivity: 'sensitive', parentId: P_OPS, estimateScheme: 'points' },
      { key: 'OPS', name: 'Operations', description: '', color: 'gray', icon: null, sensitivity: 'normal', parentId: null, estimateScheme: 'count' },
      { key: 'SUB', name: 'Too deep', description: '', color: 'gray', icon: null, sensitivity: 'normal', parentId: P_L3, estimateScheme: 'count' },
      { key: 'BADP', name: 'Bad parent', description: '', color: 'gray', icon: null, sensitivity: 'normal', parentId: P_MISSING, estimateScheme: 'count' },
      { key: 'ARCP', name: 'Arc parent', description: '', color: 'gray', icon: null, sensitivity: 'normal', parentId: P_ARC, estimateScheme: 'count' },
      { key: 'DOC', name: 'Documentation', description: '', color: 'blue', icon: null, sensitivity: 'normal', parentId: P_WEB, estimateScheme: 'count' },
    ];
    edgeFile.labels = [
      { name: 'bucket_alpha', color: 'red' },
      { name: 'BUCKET_BETA', color: 'orange' },
      { name: 'BUCKET_GAMMA', color: 'blue' },
      { name: 'flag-review', color: 'purple' },
    ];
    edgeFile.taskoidPayload = [
      {
        mode: 'partial',
        ops: [
          {
            clientItemId: 'pub-ok',
            op: 'create',
            input: {
              title: 'Public refs ok', description: '', parentId: T_2, epicId: EPIC_1,
              projectId: P_WEB, statusId: ST_WEB_TODO, sectionId: S_COPY, priority: 2,
              labelIds: [L_ALPHA], due: null, deadline: null, start: null,
              durationMinutes: null, estimate: null, blocked: false, blockedReason: null,
              assigneeActorId: ACT_1, externalRefs: [{ source: 'quick-wins', id: 'pub-ok' }], allowTerminal: false,
            },
          },
          {
            clientItemId: 'pub-missing',
            op: 'create',
            input: {
              title: 'Missing refs', description: '', parentId: null,
              projectId: P_MISSING, statusId: ST_MISSING, sectionId: S_MISSING, priority: 4,
              labelIds: [L_MISSING, 'NO_LABEL', 'BUCKET_BETA'], due: null, deadline: null, start: null,
              durationMinutes: null, estimate: null, blocked: false, blockedReason: null,
              assigneeActorId: null, externalRefs: [], allowTerminal: false,
            },
          },
          {
            clientItemId: 'status-edge-1',
            op: 'create',
            input: {
              title: 'Status edge 1', description: '', parentId: null,
              projectId: P_WEB, statusId: ST_WEB_ARC, sectionId: S_MISSING, priority: 4,
              labelIds: ['BUCKET_ALPHA'], due: null, deadline: null, start: null,
              durationMinutes: null, estimate: null, blocked: false, blockedReason: null,
              assigneeActorId: null, externalRefs: [], allowTerminal: false,
            },
          },
          {
            clientItemId: 'status-edge-2',
            op: 'create',
            input: {
              title: 'Status edge 2', description: '', parentId: null,
              projectId: 'WEB', statusId: 'Retired', sectionId: null, priority: 4,
              labelIds: ['BUCKET_ALPHA'], due: null, deadline: null, start: null,
              durationMinutes: null, estimate: null, blocked: false, blockedReason: null,
              assigneeActorId: null, externalRefs: [], allowTerminal: false,
            },
          },
          {
            clientItemId: 'status-edge-3',
            op: 'create',
            input: {
              title: 'Status edge 3', description: '', parentId: null,
              projectId: 'WEB', statusId: 'In progress', sectionId: null, priority: 4,
              labelIds: ['BUCKET_ALPHA'], due: null, deadline: null, start: null,
              durationMinutes: null, estimate: null, blocked: false, blockedReason: null,
              assigneeActorId: null, externalRefs: [], allowTerminal: false,
            },
          },
          {
            clientItemId: 'status-edge-4',
            op: 'create',
            input: {
              title: 'Status edge 4', description: '', parentId: null,
              projectId: 'WEB', statusId: ST_MISSING, sectionId: null, priority: 4,
              labelIds: ['BUCKET_ALPHA'], due: null, deadline: null, start: null,
              durationMinutes: null, estimate: null, blocked: false, blockedReason: null,
              assigneeActorId: null, externalRefs: [], allowTerminal: false,
            },
          },
          {
            clientItemId: 'planned-status-id',
            op: 'create',
            input: {
              title: 'Planned bad status', description: '', parentId: null,
              projectId: 'DOC', statusId: ST_WEB_TODO, sectionId: null, priority: 4,
              labelIds: ['BUCKET_ALPHA'], due: null, deadline: null, start: null,
              durationMinutes: null, estimate: null, blocked: false, blockedReason: null,
              assigneeActorId: null, externalRefs: [], allowTerminal: false,
            },
          },
          {
            clientItemId: 'planned-terminal',
            op: 'create',
            input: {
              title: 'Planned terminal', description: '', parentId: null,
              projectId: 'DOC', statusId: 'Done', sectionId: null, priority: 4,
              labelIds: ['BUCKET_ALPHA'], due: null, deadline: null, start: null,
              durationMinutes: null, estimate: null, blocked: false, blockedReason: null,
              assigneeActorId: null, externalRefs: [], allowTerminal: false,
            },
          },
          {
            clientItemId: 'failed-declared-proj',
            op: 'create',
            input: {
              title: 'Failed declared proj', description: '', parentId: null,
              projectId: 'SUB', sectionId: null, priority: 4,
              labelIds: ['BUCKET_ALPHA'], due: null, deadline: null, start: null,
              durationMinutes: null, estimate: null, blocked: false, blockedReason: null,
              assigneeActorId: null, externalRefs: [], allowTerminal: false,
            },
          },
          {
            clientItemId: 'archived-key-proj',
            op: 'create',
            input: {
              title: 'Archived key proj', description: '', parentId: null,
              projectId: 'OLD', sectionId: null, priority: 4,
              labelIds: ['BUCKET_ALPHA'], due: null, deadline: null, start: null,
              durationMinutes: null, estimate: null, blocked: false, blockedReason: null,
              assigneeActorId: null, externalRefs: [], allowTerminal: false,
            },
          },
          {
            clientItemId: 'too-many-refs',
            op: 'create',
            input: {
              title: 'Too many refs', description: '', parentId: null,
              projectId: 'WEB', sectionId: null, priority: 4,
              labelIds: ['BUCKET_ALPHA'], due: null, deadline: null, start: null,
              durationMinutes: null, estimate: null, blocked: false, blockedReason: null,
              assigneeActorId: null,
              externalRefs: Array.from({ length: 100 }, (_, i) => ({ source: 'other', id: `ref-${String(i)}` })),
              allowTerminal: false,
            },
          },
        ],
      },
    ];

    const state = baseState({
      projects: [
        existingProject({ id: P_WEB, key: 'WEB', name: 'Website', description: 'The public site' }),
        existingProject({ id: P_OPS, key: 'OPS', name: 'Operations', description: '' }),
        existingProject({ id: P_INB, key: 'INB', name: 'Inbox', description: '', isInbox: true }),
        existingProject({ id: P_ARC, key: 'OLD', name: 'Legacy', description: '', archivedAt: '2026-01-01T00:00:00.000Z' }),
        existingProject({ id: P_L1, key: 'LVLA', name: 'L1', description: '' }),
        existingProject({ id: P_L2, key: 'LVLB', name: 'L2', description: '', parentId: P_L1 }),
        existingProject({ id: P_L3, key: 'LVLC', name: 'L3', description: '', parentId: P_L2 }),
      ],
      statuses: [
        ...baseState().statuses,
        { id: ST_WEB_DUP, projectId: P_WEB, name: 'in progress', category: 'started', isDefault: false, archivedAt: null },
      ],
      labels: [
        existingLabel({ id: L_ALPHA, name: 'BUCKET_ALPHA', color: 'red' }),
        existingLabel({ id: L_BETA, name: 'BUCKET_BETA', color: 'orange' }),
        existingLabel({ id: L_DUP, name: 'bucket_beta', color: 'blue' }),
        existingLabel({ id: L_GAMMA, name: 'BUCKET_GAMMA', color: 'blue' }),
        existingLabel({ id: L_FLAG, name: 'flag-review', color: 'purple' }),
      ],
      tasks: [
        existingTask({
          id: T_1,
          ref: 'WEB-1',
          title: 'Public refs ok',
          description: '',
          parentId: null,
          epicId: null,
          projectId: P_WEB,
          statusId: ST_WEB_TODO,
          sectionId: S_COPY,
          priority: 2,
          labelIds: [L_ALPHA],
          due: null,
          durationMinutes: null,
          estimate: null,
          assigneeActorId: null,
          externalRefs: [{ source: QUICK_WINS_EXTERNAL_SOURCE, id: 'pub-ok' }],
        }),
      ],
      markers: {
        [quickWinsProjectSourceKey('OPS')]: P_MISSING,
        [quickWinsLabelSourceKey('flag-review')]: L_MISSING,
      },
    });

    const plan = planQuickWinsImport(edgeFile, state);
    expect(plan.projects.items.find((p) => p.key === 'WEB')).toMatchObject({
      status: 'changed',
      diffs: expect.arrayContaining([
        expect.objectContaining({ field: 'icon' }),
        expect.objectContaining({ field: 'sensitivity' }),
        expect.objectContaining({ field: 'estimateScheme' }),
        expect.objectContaining({ field: 'parentId' }),
      ]),
    });
    expect(plan.projects.items.find((p) => p.key === 'OPS')).toMatchObject({ status: 'conflict' });
    expect(plan.projects.items.find((p) => p.key === 'SUB')).toMatchObject({ status: 'invalid' });
    expect(plan.labels.items.find((l) => l.name === 'bucket_alpha')).toMatchObject({ status: 'changed' });
    expect(plan.labels.items.find((l) => l.name === 'BUCKET_BETA')).toMatchObject({ status: 'conflict' });
    expect(plan.labels.items.find((l) => l.name === 'flag-review')).toMatchObject({ status: 'conflict' });
    expect(plan.conflictErrors).toContainEqual(expect.objectContaining({ path: '$.bucketLabels[1]' }));
    expect(plan.invalidErrors).toContainEqual(expect.objectContaining({ path: '$.bucketLabels[3]' }));
    expect(plan.buckets[0]?.entries[0]).toMatchObject({
      status: 'changed',
      diffs: expect.arrayContaining([
        expect.objectContaining({ field: 'parentId' }),
        expect.objectContaining({ field: 'epicId' }),
        expect.objectContaining({ field: 'assigneeActorId' }),
      ]),
    });
    expect(plan.invalidErrors.map((e) => e.message)).toEqual(expect.arrayContaining([
      expect.stringContaining('is ambiguous in project WEB'),
      expect.stringContaining('could not be planned due to an earlier error or conflict'),
      expect.stringContaining('exceeds the maximum of 100 externalRefs'),
    ]));
  });
});
