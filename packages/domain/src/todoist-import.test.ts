import { describe, expect, it } from 'vitest';
import fixture from './todoist-import-fixture.json';
import {
  classifyTodoistSections, parseTodoistSessionLogComment, planTodoistEpicProposals, planTodoistImport,
  todoistCommentSchema, todoistSnapshotSchema,
} from './todoist-import.js';
import type { TodoistEpicProject } from './todoist-epic-proposals.js';

const snapshot = () => todoistSnapshotSchema.parse(fixture);
const all = { includeShared: true } as const;
const withEpics = { includeShared: true, proposeEpics: true } as const;

const sessionComment = (content: string) => todoistCommentSchema.parse({
  id: 'legacy-format', task_id: 't-log', content, posted_at: '2026-12-01T10:30:00+01:00',
});

describe('Todoist import planning', () => {
  it('validates known v1 fields, tolerates extra fields, and rejects duplicate IDs', () => {
    const parsed = snapshot();
    expect(parsed.projects[0]).toMatchObject({ is_shared: true, is_collapsed: false, child_order: 1 });
    expect(parsed.sections.find((section) => section.id === 't-issues')).toMatchObject({ section_order: 2, is_collapsed: true });
    expect(parsed.tasks.find((task) => task.id === 'root')).toMatchObject({ note_count: 0, priority: 4, labels: ['testing'], due: { timezone: 'Europe/Warsaw' } });
    expect(todoistSnapshotSchema.safeParse({ ...fixture, tasks: [{ ...fixture.tasks[0], note_count: '0' }] }).success).toBe(false);
    expect(todoistSnapshotSchema.safeParse({ ...fixture, tasks: [{ ...fixture.tasks[0], duration: null }] }).success).toBe(true);
    expect(todoistSnapshotSchema.safeParse({ ...fixture, comments: [...fixture.comments, ...fixture.comments] }).success).toBe(false);
  });

  it('classifies only known workflow names after Unicode whitespace, emoji and case normalization', () => {
    const input = snapshot().sections;
    const custom = [{ id: 'x', project_id: 'y', name: ' 🛠️ W  TrAkCiE  ' }, { id: 'z', project_id: 'y', name: 'Blocked research' }];
    const byId = Object.fromEntries(classifyTodoistSections([...input, ...custom]).map((section) => [section.source.id, section]));
    expect(byId).toMatchObject({
      't-backlog': { workflow: 'backlog' }, 'c-todo': { workflow: 'backlog' }, 's-backlog': { workflow: 'backlog' },
      't-started': { workflow: 'started' }, 's-started': { workflow: 'started' }, x: { workflow: 'started' },
      's-blocked': { workflow: 'blocked', blocked: true }, 's-done': { workflow: 'done' },
      't-issues': { kind: 'section' }, 's-library': { kind: 'section' }, 'h-buy': { kind: 'section' },
      'l-camper': { kind: 'section' }, 'i-blog': { kind: 'section' }, 'v-life': { kind: 'section' }, 'l-travel': { kind: 'section' }, z: { kind: 'section' },
    });
  });

  it('reports exact counts and orders dependencies, preserves dates, priority direction and both comment kinds', () => {
    const plan = planTodoistImport(snapshot(), {}, all);
    expect(plan.blockingIssues).toEqual([]);
    expect(plan.counts).toMatchObject({ projects: 7, statuses: 11, sections: 7, labels: 1, tasks: 12, subtasks: 3,
      dueDates: 2, deadlines: 1, comments: 2, workLogs: 6, workLogEvents: 6, auditComments: 1, warnings: 3 });
    const tasks = plan.operations.filter((op) => op.type === 'tasks');
    expect(tasks.filter((task) => task.projectKey === 'todoist:v1:project:together').map((task) => task.source.id)).toEqual(['root', 'child-a', 'child-b', 'grandchild']);
    expect(tasks).toEqual(expect.arrayContaining([
      expect.objectContaining({ source: expect.objectContaining({ id: 'root' }), priority: 'p1', sectionKey: 'todoist:v1:section:t-issues',
        statusKey: null, due: { kind: 'instant', at: '2026-12-05T09:00:00.000Z', tz: 'Europe/Warsaw' }, deadline: { kind: 'date', date: '2026-12-08' } }),
      expect.objectContaining({ source: expect.objectContaining({ id: 'child-a' }), priority: 'p2' }),
      expect.objectContaining({ source: expect.objectContaining({ id: 'child-b' }), priority: 'p3', blocked: true }),
      expect.objectContaining({ source: expect.objectContaining({ id: 'grandchild' }), priority: 'p4', workflow: 'done' }),
    ]));
    expect(plan.operations.filter((op) => op.type === 'comments')).toMatchObject([
      { audit: true, sourceKey: 'todoist:comment:audit', source: { posted_at: '2026-11-29T10:00:00Z' } },
      { audit: false, sourceKey: 'todoist:comment:discussion', source: { posted_at: '2026-11-29T10:15:00Z' } },
    ]);
  });

  it('maps malformed priority and floating recurrence without inventing a timezone', () => {
    const state = snapshot();
    const task = state.tasks.find((row) => row.id === 'root');
    if (!task) throw new Error('Missing fixture task');
    task.priority = 9;
    task.due = { date: '2026-12-05T10:00:00', is_recurring: true, string: 'every Monday at 10' };
    task.labels.push('from-shared-project');
    const plan = planTodoistImport(state, {}, all);
    expect(plan.warnings).toEqual(expect.arrayContaining([
      expect.stringContaining('unknown Todoist priority 9'), expect.stringContaining('floating due time'),
      expect.stringContaining('recurring due date'), expect.stringContaining('from-shared-project'),
    ]));
    expect(plan.operations).toEqual(expect.arrayContaining([expect.objectContaining({ key: 'todoist:v1:task:root', priority: 'p4', due: { kind: 'date', date: '2026-12-05' }, labelKeys: ['todoist:v1:label:label-test', 'todoist:v1:label-name:from-shared-project'] })]));
  });

  it.each([
    { date: '2026-12-05T10:00:23.456', expected: { kind: 'instant', at: '2026-12-05T09:00:23.456Z', tz: 'Europe/Warsaw' }, warning: false },
    { date: '2026-03-29T02:30:00', expected: { kind: 'date', date: '2026-03-29' }, warning: true },
  ])('resolves a local due time in an explicit timezone only when it exists ($date)', ({ date, expected, warning }) => {
    const state = snapshot();
    const task = state.tasks.find((row) => row.id === 'root');
    if (!task) throw new Error('Missing fixture task');
    task.due = { date, timezone: 'Europe/Warsaw', is_recurring: false };
    const plan = planTodoistImport(state, {}, all);
    expect(plan.operations.find(({ key }) => key === 'todoist:v1:task:root')).toMatchObject({ due: expected });
    expect(plan.warnings.some((message) => message.includes('floating due time'))).toBe(warning);
  });

  it('blocks cyclic and unresolved references rather than silently flattening work', () => {
    const state = snapshot();
    const root = state.tasks.find((task) => task.id === 'root');
    const child = state.tasks.find((task) => task.id === 'child-b');
    if (!root || !child) throw new Error('Missing fixture tasks');
    root.parent_id = 'grandchild';
    child.section_id = 'c-blocked';
    const plan = planTodoistImport(state, {}, all);
    expect(plan.blockingIssues).toEqual(expect.arrayContaining(['Parent cycle at root', 'Task child-b refers to a missing section or a section in another project']));
  });

  it('deduplicates all operations and proposals using workspace markers and recognizes epics by root link', () => {
    const state = snapshot();
    const initial = planTodoistImport(state, {}, withEpics);
    const markers = new Set([...initial.operations.map(({ key }) => key), ...initial.epicProposals.map(({ idempotencyKey }) => idempotencyKey)]);
    const rerun = planTodoistImport(state, { markers }, withEpics);
    expect(rerun.operations).toEqual([]);
    expect(rerun.epicProposals).toEqual([]);
    expect(rerun.counts.skippedExisting).toMatchObject({ tasks: 12, projects: 7, statuses: 11, comments: 2, workLogs: 6, workLogEvents: 6, auditComments: 1 });
    expect(planTodoistImport(state, { existingEpics: [{ rootTaskKeys: ['todoist:v1:task:root'] }] }, withEpics).epicProposals).toHaveLength(2);
  });

  it('skips shared projects with their whole subtree by default and reports them', () => {
    const state = snapshot();
    state.projects.push({ id: 'together-child', name: 'Under shared', parent_id: 'together', description: '', is_shared: false });
    state.tasks.push({ id: 'under-shared', project_id: 'together-child', content: 'Hidden', description: '', priority: 1, labels: [] });
    const plan = planTodoistImport(state);
    expect(plan.skippedSharedProjects).toEqual([
      { id: 'together', name: '👬 Together' }, { id: 'camper', name: '🚐 Kamper' }, { id: 'life', name: 'Życie' }, { id: 'together-child', name: 'Under shared' },
    ]);
    const keys = plan.operations.map(({ key }) => key);
    expect(keys.filter((key) => /together|camper|life|under-shared|:root$|:audit$/u.test(key))).toEqual([]);
    expect(plan.counts).toMatchObject({ projects: 4, workLogs: 0, comments: 0 });
    expect(plan.blockingIssues).toEqual([]);
    expect(planTodoistImport(state, {}, all).skippedSharedProjects).toEqual([]);
  });

  it('normalizes Todoist color names and falls back to gray with a warning', () => {
    const state = snapshot();
    const [first, second] = state.projects;
    if (!first || !second) throw new Error('Missing fixture projects');
    first.color = 'Berry_Red';
    second.color = '#FF0000';
    state.labels.push({ id: 'label-odd', name: 'odd', color: 'not a color' });
    const plan = planTodoistImport(state, {}, all);
    expect(plan.operations).toEqual(expect.arrayContaining([
      expect.objectContaining({ key: 'todoist:v1:project:together', color: 'berry-red' }),
      expect.objectContaining({ key: 'todoist:v1:project:contabo', color: 'gray' }),
      expect.objectContaining({ key: 'todoist:v1:label:label-test', color: 'blue' }),
      expect.objectContaining({ key: 'todoist:v1:label:label-odd', color: 'gray' }),
    ]));
    expect(plan.warnings).toEqual(expect.arrayContaining(['Project contabo has an unsupported Todoist color "#FF0000"; using gray', 'Label label-odd has an unsupported Todoist color "not a color"; using gray']));
  });

  it('returns already imported operations for updates and reports source deletions without planning them', () => {
    const state = snapshot();
    const markers = new Set(['todoist:v1:task:root', 'todoist:v1:task:gone', 'todoist:v1:comment:gone', 'todoist:v1:worklog:x', 'todoist:v1:project:together']);
    const plan = planTodoistImport(state, { markers }, all);
    expect(plan.existing.map(({ key }) => key)).toEqual(['todoist:v1:project:together', 'todoist:v1:task:root']);
    expect(plan.deletedInSource).toEqual(['todoist:v1:comment:gone', 'todoist:v1:task:gone']);
    expect(plan.operations.some(({ key }) => markers.has(key))).toBe(false);
  });

  it('keeps tasks completed before a narrowed --completed-since window, and their comments, out of the deleted-in-source report', () => {
    const markers = new Set(['todoist:v1:task:old-done', 'todoist:v1:comment:old-note', 'todoist:v1:task:recent-done', 'todoist:v1:task:gone', 'todoist:v1:comment:gone']);
    const completedAt = new Map([['todoist:v1:task:old-done', '2026-01-10T08:00:00Z'], ['todoist:v1:task:recent-done', '2026-06-02T08:00:00Z']]);
    const commentTasks = new Map([['todoist:v1:comment:old-note', 'todoist:v1:task:old-done'], ['todoist:v1:comment:gone', 'todoist:v1:task:gone']]);
    const narrowed = planTodoistImport(snapshot(), { markers, completedAt, commentTasks }, { ...all, completedSince: '2026-06-01' });
    expect(narrowed.deletedInSource).toEqual(['todoist:v1:comment:gone', 'todoist:v1:task:gone', 'todoist:v1:task:recent-done']);
    expect(planTodoistImport(snapshot(), { markers, completedAt, commentTasks }, all).deletedInSource).toEqual([...markers].sort());
  });

  it('keeps comments of skipped shared projects, which are never fetched, out of the deleted-in-source report', () => {
    const state = snapshot();
    const unfetched = { ...state, comments: state.comments.filter((comment) => comment.task_id !== 'root') };
    const markers = new Set(['todoist:v1:task:root', 'todoist:v1:comment:discussion', 'todoist:v1:comment:gone']);
    const commentTasks = new Map([['todoist:v1:comment:discussion', 'todoist:v1:task:root'], ['todoist:v1:comment:gone', 'todoist:v1:task:c-one']]);
    expect(planTodoistImport(unfetched, { markers, commentTasks }).deletedInSource).toEqual(['todoist:v1:comment:gone']);
    expect(planTodoistImport(unfetched, { markers, commentTasks }, all).deletedInSource).toEqual(['todoist:v1:comment:discussion', 'todoist:v1:comment:gone']);
  });

  it('keeps the imported parent of a completed subtask whose completed parent falls outside a narrowed window', () => {
    const state = snapshot();
    state.tasks.push({ id: 'h-sub', project_id: 'home', parent_id: 'h-old', content: 'Old step', description: '', priority: 1, labels: [], checked: true, completed_at: '2026-10-01T10:00:00Z' });
    const known = planTodoistImport(state, { markers: new Set(['todoist:v1:task:h-old']) }, all);
    expect(known.blockingIssues).toEqual([]);
    expect(known.operations.find(({ key }) => key === 'todoist:v1:task:h-sub')).toMatchObject({ parentKey: 'todoist:v1:task:h-old' });
    const unknown = planTodoistImport(state, {}, all);
    expect(unknown.blockingIssues).toEqual([]);
    expect(unknown.operations.find(({ key }) => key === 'todoist:v1:task:h-sub')).toMatchObject({ parentKey: null });
    expect(unknown.warnings).toEqual(expect.arrayContaining([expect.stringContaining('Completed task h-sub has a parent outside the imported window')]));
    state.tasks.push({ id: 'h-open', project_id: 'home', parent_id: 'h-old', content: 'Open step', description: '', priority: 1, labels: [] });
    expect(planTodoistImport(state, { markers: new Set(['todoist:v1:task:h-old']) }, all).blockingIssues).toEqual(expect.arrayContaining([expect.stringContaining('h-open')]));
  });

  it('translates saved filters into TQL panels and skips deleted filters', () => {
    const state = todoistSnapshotSchema.parse({ ...fixture, filters: [
      { id: 'f1', name: 'Focus', query: 'today & p1, overdue' }, { id: 'f2', name: 'Old', query: 'p2', is_deleted: true },
      { id: 'f3', name: 'Odd', query: 'due before: May 5' },
    ] });
    expect(planTodoistImport(state, {}, all).translatedFilters).toEqual([
      { id: 'f1', name: 'Focus', query: 'today & p1, overdue', warnings: [], panels: [
        { source: 'today & p1', tql: '(due = today OR (due IS EMPTY AND deadline = today)) AND priority = p1' }, { source: 'overdue', tql: 'due = overdue' },
      ] },
      { id: 'f3', name: 'Odd', query: 'due before: May 5', panels: [{ source: 'due before: May 5', tql: null }], warnings: ['Unsupported Todoist filter token "due before: May 5"'] },
    ]);
  });

  it('imports a new note on a previously imported session without duplicating its WorkLog', () => {
    const state = snapshot();
    const initial = planTodoistImport(state, {}, all);
    const source = state.comments.find((comment) => comment.id === 'legacy');
    if (!source) throw new Error('Missing fixture comment');
    state.comments.push({ ...source, id: 'another-note', posted_at: '2026-12-01T13:00:00Z' });
    const next = planTodoistImport(state, { markers: new Set(initial.operations.map(({ key }) => key)) }, all);
    expect(next.operations).toMatchObject([{ type: 'workLogEvents', logKey: 'todoist:v1:worklog:together:codex:session-099', entry: { sourceKey: 'todoist:comment:another-note' } }]);
  });
});

describe('Todoist session history', () => {
  it('extracts structured session data and preserves condensed comments and the pinned task description', () => {
    const logs = planTodoistImport(snapshot(), {}, all).operations.filter((op) => op.type === 'workLogs');
    expect(logs).toEqual(expect.arrayContaining([
      expect.objectContaining({ kind: 'session', agentKind: 'claude-code', nativeSessionId: 'session-101', t3ThreadId: 'thread-101', host: 'dev.example',
        resume: { executable: 'claude', args: ['--resume', 'session-101'] }, summary: 'Ran tests — with details',
        startedAt: '2026-12-01T00:00:00.000Z', lastActivityAt: '2026-12-01T09:30:00.000Z', endedAt: '2026-12-01T09:30:00.000Z' }),
      expect.objectContaining({ kind: 'session', agentKind: 'codex', nativeSessionId: 'session-099', t3ThreadId: null,
        resume: { executable: 'codex', args: ['resume', 'session-099'] } }),
      expect.objectContaining({ kind: 'imported_note', nativeSessionId: 'todoist-note:condensed', state: 'ended', agentKind: 'other',
        summary: '2026-11-29/30 · topic: moved older tests\nMore history.', startedAt: '2026-11-30T09:00:00.000Z' }),
      expect.objectContaining({ kind: 'imported_note', summary: '🤖 PROJECT HISTORY — initial investigation' }),
      expect.objectContaining({ kind: 'imported_note', summary: '🤖 ARC (condensed) — earlier attempt' }),
      expect.objectContaining({ kind: 'imported_note', summary: 'Previous work is recorded below.', sourceKey: 'todoist:task-description:t-log' }),
    ]));
  });

  it('normalizes T3 references to plain identifiers and treats mismatched or unsafe resume commands as notes', () => {
    const content = '🤖 2026-12-01 — Summary — T3 thread: t3-thread://env/thread-id — session: x — host: dev.example — claude --resume x';
    expect(parseTodoistSessionLogComment(sessionComment(content))).toMatchObject({ t3ThreadId: 'thread-id' });
    for (const unsafe of [`${content} --extra`, content.replace('--resume x', '--resume y'), content.replaceAll(' x', ' --help'), content.replace('dev.example', 'user@dev.example')]) {
      expect(parseTodoistSessionLogComment(sessionComment(unsafe))).toMatchObject({ kind: 'imported_note', summary: unsafe, resume: null, t3ThreadId: null });
    }
  });
});

describe('Todoist epic proposals', () => {
  it('proposes root trees and AI open-work fallbacks with the full date and WorkLog span', () => {
    const proposals = planTodoistImport(snapshot(), {}, withEpics).epicProposals;
    expect(proposals).toHaveLength(3);
    expect(proposals).toEqual(expect.arrayContaining([
      expect.objectContaining({ name: 'Make release tests repeatable', startOn: '2026-11-24', targetOn: '2026-12-08',
        rootTaskKeys: ['todoist:v1:task:root'], taskKeys: ['todoist:v1:task:root', 'todoist:v1:task:child-a', 'todoist:v1:task:child-b', 'todoist:v1:task:grandchild'],
        workLogKeys: expect.arrayContaining(['todoist:v1:worklog:together:claude-code:session-101']) }),
      expect.objectContaining({ projectKey: 'todoist:v1:project:contabo', taskKeys: ['todoist:v1:task:c-two'] }),
      expect.objectContaining({ projectKey: 'todoist:v1:project:strzelectwo', taskKeys: ['todoist:v1:task:s-one'] }),
    ]));
  });

  it('accepts a workspace snapshot, filters unrelated logs and never overwrites existing task links', () => {
    const project: TodoistEpicProject = {
      key: 'project', name: 'Workspace project', isAiProject: true,
      tasks: [{ key: 'task', title: 'Working', parentKey: null, workflow: 'started', open: true, days: ['2026-12-04'] }],
      workLogs: [{ key: 'other-log', taskKeys: ['other-task'], days: ['2020-01-01'] }, { key: 'match', taskKeys: ['task'], days: ['2026-12-01'] }],
    };
    expect(planTodoistEpicProposals([project])).toMatchObject([{ startOn: '2026-12-01', targetOn: '2026-12-04', workLogKeys: ['match'] }]);
    expect(planTodoistEpicProposals([project], [{ projectKey: 'project', name: '  WORKSPACE PROJECT — OPEN WORK  ' }])).toEqual([]);
    expect(planTodoistEpicProposals([{ ...project, tasks: project.tasks.map((task) => ({ ...task, epicKey: 'other-epic' })) }])).toEqual([]);
  });
});
