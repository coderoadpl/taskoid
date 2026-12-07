import { z } from 'zod';
import { formatPlainDate, zonedEpochMs, zonedMoment } from './calendar.js';
import { colorTokenSchema } from './project.js';
import { dateSpecSchema } from './task.js';
import { translateTodoistFilter, type TodoistFilterPanel } from './todoist-filter.js';
import { timezoneSchema } from './workspace.js';
import { planTodoistEpicProposals, type TodoistEpicProject, type ExistingTodoistEpic, type TodoistEpicProposal } from './todoist-epic-proposals.js';
import { isTodoistSessionLog, planTodoistWorkLogs, type TodoistWorkLogOperation } from './todoist-session-log.js';
import { compareTodoistIds, todoistNameKey, todoistSourceKey, type TodoistSnapshot } from './todoist-source.js';

export { planTodoistEpicProposals } from './todoist-epic-proposals.js';
export { parseTodoistSessionLogComment } from './todoist-session-log.js';
export { translateTodoistFilter } from './todoist-filter.js';
export { todoistCommentSchema, todoistFilterSchema, todoistLabelSchema, todoistProjectSchema, todoistSectionSchema, todoistSnapshotSchema, todoistTaskSchema } from './todoist-source.js';

const statusNames = {
  backlog: { name: 'Backlog', category: 'backlog' },
  started: { name: 'In progress', category: 'started' },
  blocked: { name: 'Blocked', category: 'started' },
  done: { name: 'Done', category: 'completed' },
} as const;

type Workflow = keyof typeof statusNames;
type SourceSection = TodoistSnapshot['sections'][number];
type SourceTask = TodoistSnapshot['tasks'][number];
type SourceComment = TodoistSnapshot['comments'][number];
type DateSpec = z.output<typeof dateSpecSchema>;

const knownStatus = (name: string): Workflow | null => {
  switch (todoistNameKey(name.replace(/^[\s\p{Extended_Pictographic}\p{Emoji_Modifier}‍︎️]+/u, ''))) {
    case 'backlog': case 'to do': return 'backlog';
    case 'in progress': case 'w trakcie': return 'started';
    case 'blocked': case 'zablokowane': return 'blocked';
    case 'done': case 'zrobione': return 'done';
    default: return null;
  }
};

export const normalizeTodoistColor = (color: string | undefined, warn: (message: string) => void, subject: string): string | undefined => {
  if (color === undefined) return undefined;
  const token = color.trim().toLowerCase().replace(/_/gu, '-');
  if (colorTokenSchema.safeParse(token).success) return token;
  warn(`${subject} has an unsupported Todoist color ${JSON.stringify(color)}; using gray`);
  return 'gray';
};

const statusKey = (projectId: string, workflow: Workflow) => todoistSourceKey('status', `${projectId}:${workflow}`);
export const classifyTodoistSections = (sections: readonly SourceSection[]) => sections.map((source) => {
  const workflow = knownStatus(source.name);
  return workflow === null
    ? { kind: 'section', source, key: todoistSourceKey('section', source.id) } as const
    : { kind: 'status', source, workflow, key: statusKey(source.project_id, workflow), blocked: workflow === 'blocked' } as const;
});

const mapPriority = (priority: number, warn: (warning: string) => void, id: string) => {
  switch (priority) {
    case 4: return 'p1';
    case 3: return 'p2';
    case 2: return 'p3';
    case 1: return 'p4';
    default: warn(`Task ${id} has unknown Todoist priority ${priority}; using p4`); return 'p4';
  }
};

const resolveLocalDue = (value: string, tz: string): DateSpec | null => {
  if (!z.iso.datetime({ local: true }).safeParse(value).success) return null;
  const wall = new Date(`${value}Z`);
  if (!Number.isFinite(wall.getTime())) return null;
  const date = { year: wall.getUTCFullYear(), month: wall.getUTCMonth() + 1, day: wall.getUTCDate() };
  const hour = wall.getUTCHours();
  const minute = wall.getUTCMinutes();
  const second = wall.getUTCSeconds();
  const atMs = zonedEpochMs({ date, hour, minute }, tz) + second * 1000 + wall.getUTCMilliseconds();
  const resolved = zonedMoment(atMs, tz);
  if (formatPlainDate(resolved.date) !== value.slice(0, 10) || resolved.hour !== hour || resolved.minute !== minute || resolved.second !== second) return null;
  return { kind: 'instant', at: new Date(atMs).toISOString(), tz };
};

const dueDate = (task: SourceTask, warn: (warning: string) => void): DateSpec | null => {
  if (!task.due) return null;
  const value = task.due.datetime ?? task.due.date;
  if (task.due.is_recurring) warn(`Task ${task.id} has a recurring due date; importing only this occurrence`);
  const instant = z.iso.datetime({ offset: true }).safeParse(value);
  const zone = timezoneSchema.safeParse(task.due.timezone);
  if (instant.success && !value.startsWith('0000') && Number.isFinite(Date.parse(value))) {
    if (task.due.timezone != null && !zone.success) warn(`Task ${task.id} has an unrecognized due timezone; retaining the instant in UTC`);
    return { kind: 'instant', at: new Date(value).toISOString(), tz: zone.success ? zone.data : 'UTC' };
  }
  const day = dateSpecSchema.safeParse({ kind: 'date', date: value.slice(0, 10) });
  if (!day.success) { warn(`Task ${task.id} has an unsupported due date; preserving it in source metadata`); return null; }
  if (value.length === 10) return day.data;
  const resolved = zone.success && !instant.success ? resolveLocalDue(value, zone.data) : null;
  if (resolved) return resolved;
  warn(`Task ${task.id} has a floating due time that cannot be resolved; importing the calendar date and preserving the original time in source metadata`);
  return day.data;
};

const ordered = <T extends { id: string; order?: number | undefined }>(rows: readonly T[], order: (row: T) => number | undefined = (row) => row.order) =>
  [...rows].sort((a, b) => (order(a) ?? 0) - (order(b) ?? 0) || compareTodoistIds(a.id, b.id));

const parentsFirst = <T extends { id: string; parent_id?: string | null | undefined; order?: number | undefined }>(
  rows: readonly T[], order: (row: T) => number | undefined, maxDepth: number, report: (message: string) => void,
): T[] => {
  const byId = new Map(rows.map((row) => [row.id, row]));
  const depth = (row: T) => {
    const seen = new Set([row.id]);
    let cursor = row;
    while (cursor.parent_id != null) {
      const parent = byId.get(cursor.parent_id);
      if (!parent) { report(`Missing parent ${cursor.parent_id} for ${cursor.id}`); break; }
      if (seen.has(parent.id)) { report(`Parent cycle at ${row.id}`); break; }
      seen.add(parent.id);
      cursor = parent;
    }
    if (seen.size - 1 > maxDepth) report(`Hierarchy depth for ${row.id} exceeds ${maxDepth}`);
    return seen.size - 1;
  };
  return ordered(rows, order).map((row) => ({ row, depth: depth(row) })).sort((a, b) => a.depth - b.depth).map(({ row }) => row);
};

interface ProjectOperation { type: 'projects'; key: string; parentKey: string | null; color: string | undefined; source: TodoistSnapshot['projects'][number] }
interface StatusOperation { type: 'statuses'; key: string; projectKey: string; name: string; category: typeof statusNames[Workflow]['category'] }
interface SectionOperation { type: 'sections'; key: string; projectKey: string; source: SourceSection }
interface LabelOperation { type: 'labels'; key: string; name: string; color: string | undefined }
interface TaskOperation {
  type: 'tasks'; key: string; projectKey: string; statusKey: string | null; sectionKey: string | null; parentKey: string | null;
  source: SourceTask; workflow: Workflow | null; blocked: boolean; due: DateSpec | null; deadline: DateSpec | null;
  priority: ReturnType<typeof mapPriority>; labelKeys: string[];
}
interface CommentOperation {
  type: 'comments'; key: string; taskKey: string; sourceKey: string; source: SourceComment; audit: boolean;
}
interface WorkLogEventOperation {
  type: 'workLogEvents'; key: string; logKey: string; entry: TodoistWorkLogOperation['entries'][number];
}
export type TodoistImportOperation = ProjectOperation | StatusOperation | SectionOperation | LabelOperation | TaskOperation | CommentOperation | TodoistWorkLogOperation | WorkLogEventOperation;

interface ImportState {
  markers?: ReadonlySet<string>;
  existingEpics?: readonly ExistingTodoistEpic[];
  completedAt?: ReadonlyMap<string, string>;
  commentTasks?: ReadonlyMap<string, string>;
}

const planLabels = (snapshot: TodoistSnapshot, warn: (message: string) => void) => {
  const labels = new Map<string, LabelOperation>();
  const add = (name: string, key: string, color?: string) => {
    const match = todoistNameKey(name);
    if (labels.has(match)) return;
    labels.set(match, { type: 'labels', key, name, color });
  };
  for (const label of ordered(snapshot.labels)) add(label.name, todoistSourceKey('label', label.id), normalizeTodoistColor(label.color, warn, `Label ${label.id}`));
  for (const task of ordered(snapshot.tasks, (row) => row.child_order ?? row.order)) {
    if (isTodoistSessionLog(task.content)) continue;
    for (const name of task.labels) {
      if (!labels.has(todoistNameKey(name))) warn(`Label ${name} occurs on tasks but not in the Todoist label catalog`);
      add(name, todoistSourceKey('label-name', todoistNameKey(name)));
    }
  }
  return labels;
};

const isCompletedTask = (task: SourceTask) => Boolean(task.checked || task.is_completed || task.completed_at);

const planTasks = (
  snapshot: TodoistSnapshot, sourceTasks: readonly SourceTask[], sessions: ReadonlySet<string>, labels: ReadonlyMap<string, LabelOperation>,
  sections: ReturnType<typeof classifyTodoistSections>, statuses: Map<string, StatusOperation>, markers: ReadonlySet<string>,
  warn: (message: string) => void, block: (message: string) => void,
): TaskOperation[] => {
  const taskProjects = new Map(snapshot.tasks.map((task) => [task.id, task.project_id]));
  const projectIds = new Set(snapshot.projects.map((project) => project.id));
  const bySection = new Map(sections.map((section) => [section.source.id, section]));
  const ledgerParents = new Map<string, string>();
  const tasks = sourceTasks.map((task) => {
    if (task.parent_id == null || taskProjects.has(task.parent_id) || !isCompletedTask(task)) return task;
    const parentKey = todoistSourceKey('task', task.parent_id);
    if (markers.has(parentKey)) ledgerParents.set(task.id, parentKey);
    else warn(`Completed task ${task.id} has a parent outside the imported window that was never imported; importing it as a root task`);
    return { ...task, parent_id: null };
  });
  return parentsFirst(tasks, (task) => task.child_order ?? task.order, 4, block).map((source) => {
    if (!projectIds.has(source.project_id)) block(`Task ${source.id} refers to missing project ${source.project_id}`);
    const section = source.section_id == null ? undefined : bySection.get(source.section_id);
    if (source.section_id != null && section?.source.project_id !== source.project_id)
      block(`Task ${source.id} refers to a missing section or a section in another project`);
    if (source.parent_id != null && taskProjects.get(source.parent_id) !== source.project_id)
      block(`Task ${source.id} refers to a missing parent or a parent in another project`);
    if (sessions.has(source.parent_id ?? '')) block(`Task ${source.id} is a child of a session log, which is not imported as a task`);
    const fromSection = section?.kind === 'status' ? section.workflow : null;
    const workflow = isCompletedTask(source) ? 'done' : fromSection;
    const projectKey = todoistSourceKey('project', source.project_id);
    const mappedStatusKey = workflow === null ? null : statusKey(source.project_id, workflow);
    if (mappedStatusKey !== null && workflow !== null && !statuses.has(mappedStatusKey)) {
      statuses.set(mappedStatusKey, { type: 'statuses', key: mappedStatusKey, projectKey, ...statusNames[workflow] });
    }
    return {
      type: 'tasks', key: todoistSourceKey('task', source.id), source, projectKey, workflow,
      parentKey: ledgerParents.get(source.id) ?? (source.parent_id == null ? null : todoistSourceKey('task', source.parent_id)),
      statusKey: mappedStatusKey, sectionKey: section?.kind === 'section' ? section.key : null,
      blocked: fromSection === 'blocked', priority: mapPriority(source.priority, warn, source.id), due: dueDate(source, warn),
      deadline: source.deadline ? { kind: 'date', date: source.deadline.date } : null,
      labelKeys: [...new Set(source.labels.flatMap((name) => {
        const label = labels.get(todoistNameKey(name));
        return label ? [label.key] : [];
      }))],
    };
  });
};

const taskDays = ({ source, due, deadline }: TaskOperation) => [
  source.added_at?.slice(0, 10), source.completed_at?.slice(0, 10),
  due?.kind === 'instant' ? (source.due?.datetime ?? source.due?.date)?.slice(0, 10) : due?.date,
  deadline?.kind === 'date' ? deadline.date : undefined,
].filter((day): day is string => day !== undefined && !day.startsWith('0000'));

const proposalProjects = (
  projects: readonly ProjectOperation[], sections: ReturnType<typeof classifyTodoistSections>, sessions: readonly SourceTask[],
  tasks: readonly TaskOperation[], workLogs: readonly TodoistWorkLogOperation[],
): TodoistEpicProject[] => {
  const aiProjects = new Set(sessions.map((task) => task.project_id));
  for (const section of sections) {
    if (section.kind === 'status' && (section.workflow === 'started' || section.workflow === 'blocked')) aiProjects.add(section.source.project_id);
  }
  return projects.map(({ key, source }) => ({
    key, name: source.name, isAiProject: aiProjects.has(source.id),
    tasks: tasks.filter((task) => task.projectKey === key).map((task) => ({
      key: task.key, parentKey: task.parentKey, title: task.source.content, workflow: task.workflow,
      open: task.workflow !== 'done', days: taskDays(task),
    })),
    workLogs: workLogs.filter((log) => log.projectKey === key).map((log) => ({
      key: log.key, taskKeys: [], days: log.hasKnownDate ? [log.startedAt.slice(0, 10), log.endedAt.slice(0, 10)] : [],
    })),
  }));
};

const countOperations = (operations: readonly TodoistImportOperation[]) => {
  const counts = { projects: 0, statuses: 0, sections: 0, labels: 0, tasks: 0, subtasks: 0, dueDates: 0, deadlines: 0, comments: 0, workLogs: 0, workLogEvents: 0, auditComments: 0 };
  for (const operation of operations) {
    counts[operation.type]++;
    if (operation.type === 'tasks') {
      if (operation.parentKey !== null) counts.subtasks++;
      if (operation.source.due != null) counts.dueDates++;
      if (operation.deadline !== null) counts.deadlines++;
    }
    if (operation.type === 'comments' && operation.audit) counts.auditComments++;
  }
  return counts;
};

export interface TodoistTranslatedFilter { id: string; name: string; query: string; panels: TodoistFilterPanel[]; warnings: string[] }
export interface TodoistSkippedProject { id: string; name: string }
export interface TodoistImportOptions { proposeEpics?: boolean; includeShared?: boolean; completedSince?: string }

export const todoistSharedProjects = (projects: TodoistSnapshot['projects']): Set<string> => {
  const byId = new Map(projects.map((project) => [project.id, project]));
  const shared = new Set<string>();
  for (const project of projects) {
    const seen = new Set<string>();
    for (let cursor: typeof project | undefined = project; cursor && !seen.has(cursor.id); cursor = cursor.parent_id == null ? undefined : byId.get(cursor.parent_id)) {
      seen.add(cursor.id);
      if (cursor.is_shared) { shared.add(project.id); break; }
    }
  }
  return shared;
};

const removedKinds = /^todoist:v1:(project|section|task|label|comment):/u;
const deletedInSource = (snapshot: TodoistSnapshot, existing: ImportState, completedSince: string | undefined, skippedTasks: ReadonlySet<string>): string[] => {
  const since = completedSince === undefined ? Number.NEGATIVE_INFINITY : Date.parse(`${completedSince}T00:00:00.000Z`);
  const outsideWindow = (taskKey: string | undefined) => {
    const at = taskKey === undefined ? undefined : existing.completedAt?.get(taskKey);
    return at !== undefined && Date.parse(at) < since;
  };
  const present = new Set([
    ...snapshot.projects.map((row) => todoistSourceKey('project', row.id)), ...snapshot.sections.map((row) => todoistSourceKey('section', row.id)),
    ...snapshot.tasks.map((row) => todoistSourceKey('task', row.id)), ...snapshot.labels.map((row) => todoistSourceKey('label', row.id)),
    ...snapshot.comments.map((row) => todoistSourceKey('comment', row.id)),
  ]);
  return [...existing.markers ?? []].filter((key) => removedKinds.test(key) && !present.has(key)
    && !outsideWindow(key) && !outsideWindow(existing.commentTasks?.get(key)) && !skippedTasks.has(existing.commentTasks?.get(key) ?? '')).sort();
};

export interface TodoistImportPlan {
  operations: TodoistImportOperation[];
  existing: TodoistImportOperation[];
  deletedInSource: string[];
  skippedSharedProjects: TodoistSkippedProject[];
  translatedFilters: TodoistTranslatedFilter[];
  counts: ReturnType<typeof countOperations> & { warnings: number; skippedExisting: ReturnType<typeof countOperations> };
  warnings: string[];
  blockingIssues: string[];
  epicProposals: TodoistEpicProposal[];
}

export const planTodoistImport = (input: TodoistSnapshot, existing: ImportState = {}, options: TodoistImportOptions = {}): TodoistImportPlan => {
  const warnings = new Set<string>();
  const issues = new Set<string>();
  const warn = (message: string) => { warnings.add(message); };
  const block = (message: string) => { issues.add(message); };
  const excluded = options.includeShared ? new Set<string>() : todoistSharedProjects(input.projects);
  const excludedTasks = new Set(input.tasks.filter((task) => excluded.has(task.project_id)).map((task) => task.id));
  const snapshot: TodoistSnapshot = {
    ...input, projects: input.projects.filter((project) => !excluded.has(project.id)),
    sections: input.sections.filter((section) => !excluded.has(section.project_id)), tasks: input.tasks.filter((task) => !excludedTasks.has(task.id)),
    comments: input.comments.filter((comment) => !excludedTasks.has(comment.task_id)),
  };
  const projects = parentsFirst(snapshot.projects, (project) => project.child_order ?? project.order, 2, block).map((source): ProjectOperation => {
    if (source.is_shared) warn(`Project ${source.id} is shared in Todoist; membership is not copied`);
    if (source.is_archived) warn(`Project ${source.id} is archived in Todoist; Taskoid imports it as active`);
    return { type: 'projects', key: todoistSourceKey('project', source.id), source, color: normalizeTodoistColor(source.color, warn, `Project ${source.id}`),
      parentKey: source.parent_id == null ? null : todoistSourceKey('project', source.parent_id) };
  });
  const projectIds = new Set(snapshot.projects.map((project) => project.id));
  const sections = classifyTodoistSections(ordered(snapshot.sections, (section) => section.section_order ?? section.order));
  const statuses = new Map<string, StatusOperation>();
  const groups = sections.flatMap((section): SectionOperation[] => {
    const projectKey = todoistSourceKey('project', section.source.project_id);
    if (!projectIds.has(section.source.project_id)) block(`Section ${section.source.id} refers to a missing project`);
    if (section.kind === 'section') return [{ type: 'sections', key: section.key, projectKey, source: section.source }];
    statuses.set(section.key, { type: 'statuses', key: section.key, projectKey, ...statusNames[section.workflow] });
    return [];
  });
  const sessions = snapshot.tasks.filter((task) => isTodoistSessionLog(task.content));
  const sessionIds = new Set(sessions.map((task) => task.id));
  for (const task of sessions) if (!projectIds.has(task.project_id)) block(`Session log ${task.id} refers to a missing project`);
  const labels = planLabels(snapshot, warn);
  const tasks = planTasks(snapshot, snapshot.tasks.filter((task) => !sessionIds.has(task.id)), sessionIds, labels, sections, statuses, existing.markers ?? new Set(), warn, block);
  const taskIds = new Set(snapshot.tasks.map((task) => task.id));
  const historyByTask = new Map<string, SourceComment[]>();
  const comments: CommentOperation[] = [];
  for (const source of [...snapshot.comments].sort((a, b) => Date.parse(a.posted_at) - Date.parse(b.posted_at) || compareTodoistIds(a.id, b.id))) {
    if (!taskIds.has(source.task_id)) block(`Comment ${source.id} refers to a missing task`);
    if (sessionIds.has(source.task_id)) historyByTask.set(source.task_id, [...(historyByTask.get(source.task_id) ?? []), source]);
    else comments.push({ type: 'comments', key: todoistSourceKey('comment', source.id), taskKey: todoistSourceKey('task', source.task_id),
      source, sourceKey: `todoist:comment:${source.id}`, audit: /^🤖\s/u.test(source.content) });
  }
  const workLogs = planTodoistWorkLogs(sessions, historyByTask, warn);
  const logEvents = workLogs.flatMap((log) => log.entries.map((entry): WorkLogEventOperation => ({
    type: 'workLogEvents', key: todoistSourceKey('worklog-event', entry.sourceKey), logKey: log.key, entry,
  })));
  const all = [...projects, ...statuses.values(), ...groups, ...labels.values(), ...tasks, ...comments, ...workLogs, ...logEvents];
  const operations: TodoistImportOperation[] = [];
  const existingOperations: TodoistImportOperation[] = [];
  for (const operation of all) (existing.markers?.has(operation.key) ? existingOperations : operations).push(operation);
  const epicProposals = options.proposeEpics ? planTodoistEpicProposals(proposalProjects(projects, sections, sessions, tasks, workLogs), existing.existingEpics)
    .filter((proposal) => !existing.markers?.has(proposal.idempotencyKey)) : [];
  const translatedFilters = input.filters.filter((filter) => filter.is_deleted !== true)
    .map((filter) => ({ id: filter.id, name: filter.name, query: filter.query, ...translateTodoistFilter(filter.query) }));
  return { operations, existing: existingOperations, deletedInSource: deletedInSource(input, existing, options.completedSince, new Set([...excludedTasks].map((taskId) => todoistSourceKey('task', taskId)))),
    skippedSharedProjects: input.projects.filter((project) => excluded.has(project.id)).map(({ id, name }) => ({ id, name })), translatedFilters,
    counts: { ...countOperations(operations), warnings: warnings.size, skippedExisting: countOperations(existingOperations) },
    warnings: [...warnings], blockingIssues: [...issues], epicProposals };
};
