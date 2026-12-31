import type { z } from 'zod';
import { err, ok, type Result } from './result.js';
import { defaultStatuses } from './status.js';
import type { dateSpecSchema } from './task.js';
import {
  formatQuickWinsJsonPath, isPublicLabelId, isPublicProjectId, isPublicStatusId, QUICK_WINS_EXTERNAL_SOURCE,
  quickWinsLabelSourceKey, quickWinsNameKey, quickWinsProjectSourceKey, quickWinsTaskSourceKey,
  type QuickWinsFile, type QuickWinsValidationError,
} from './quick-wins-file.js';

export * from './quick-wins-file.js';

type QuickWinsDateSpec = z.output<typeof dateSpecSchema>;

export interface QuickWinsExistingProject {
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
}

export interface QuickWinsExistingSection {
  id: string;
  projectId: string;
  name: string;
  archivedAt: string | null;
}

export interface QuickWinsExistingStatus {
  id: string;
  projectId: string;
  name: string;
  category: 'backlog' | 'unstarted' | 'started' | 'completed' | 'cancelled';
  isDefault: boolean;
  archivedAt: string | null;
}

export interface QuickWinsExistingLabel {
  id: string;
  name: string;
  color: string;
}

export interface QuickWinsExistingTask {
  id: string;
  ref: string;
  title: string;
  description: string;
  parentId?: string | null | undefined;
  epicId?: string | null | undefined;
  projectId: string;
  statusId: string;
  sectionId: string | null;
  priority: number;
  labelIds: readonly string[];
  due: QuickWinsDateSpec | null;
  deadline: QuickWinsDateSpec | null;
  start: QuickWinsDateSpec | null;
  durationMinutes: number | null;
  estimate: number | null;
  blocked: boolean;
  blockedReason: string | null;
  assigneeActorId: string | null;
  externalRefs: readonly { source: string; id: string; url?: string | undefined }[];
}

export interface QuickWinsWorkspaceState {
  workspaceId: string;
  projects: readonly QuickWinsExistingProject[];
  sections: readonly QuickWinsExistingSection[];
  statuses: readonly QuickWinsExistingStatus[];
  labels: readonly QuickWinsExistingLabel[];
  tasks: readonly QuickWinsExistingTask[];
  markers?: Readonly<Record<string, string>>;
}

type QuickWinsStatus = 'create' | 'alreadyThere' | 'changed' | 'conflict' | 'invalid';

interface QuickWinsFieldDiff {
  field: string;
  current: unknown;
  desired: unknown;
}

export interface QuickWinsCounts {
  total: number;
  create: number;
  alreadyThere: number;
  changed: number;
  conflict: number;
  invalid: number;
}

export interface QuickWinsProjectReport {
  key: string;
  name: string;
  jsonPath: string;
  status: QuickWinsStatus;
  projectId?: string;
  diffs?: QuickWinsFieldDiff[];
  reasons?: string[];
  created?: boolean;
  recovered?: boolean;
}

export interface QuickWinsLabelReport {
  name: string;
  jsonPath: string;
  status: QuickWinsStatus;
  labelId?: string;
  diffs?: QuickWinsFieldDiff[];
  reasons?: string[];
  created?: boolean;
  recovered?: boolean;
}

export interface QuickWinsEntryReport {
  clientItemId: string;
  title: string;
  projectKey: string | null;
  batchIndex: number;
  opIndex: number;
  jsonPath: string;
  status: QuickWinsStatus;
  taskId?: string;
  taskRef?: string;
  diffs?: QuickWinsFieldDiff[];
  reasons?: string[];
  created?: boolean;
  recovered?: boolean;
  applyError?: { code: string; message: string };
}

export interface QuickWinsBucketReport {
  label: string;
  labelId: string | null;
  counts: QuickWinsCounts;
  entries: QuickWinsEntryReport[];
}

interface QuickWinsPlannedProjectCreate {
  reportIndex: number;
  key: string;
  sourceKey: string;
  jsonPath: string;
  parentProjectKey: string | null;
  parentProjectId: string | null;
  input: {
    key: string;
    name: string;
    description: string;
    color: string;
    icon: string | null;
    sensitivity: 'normal' | 'sensitive';
    estimateScheme: 'count' | 'points' | 'minutes';
  };
}

interface QuickWinsPlannedLabelCreate {
  reportIndex: number;
  name: string;
  normalizedName: string;
  sourceKey: string;
  jsonPath: string;
  input: {
    name: string;
    color: string;
  };
}

interface QuickWinsPlannedTaskCreate {
  batchIndex: number;
  opIndex: number;
  mode: 'atomic' | 'partial';
  bucketIndex: number;
  entryIndex: number;
  clientItemId: string;
  sourceKey: string;
  jsonPath: string;
  projectRef: { kind: 'id'; id: string } | { kind: 'plannedKey'; key: string };
  statusRef: { kind: 'id'; id: string } | { kind: 'plannedProjectStatusName'; projectKey: string; name: string } | null;
  labelRefs: ({ kind: 'id'; id: string } | { kind: 'plannedLabel'; normalizedName: string })[];
  baseInput: {
    title: string;
    description: string;
    parentId: string | null;
    epicId?: string | null;
    sectionId: string | null;
    priority: number;
    due: QuickWinsDateSpec | null;
    deadline: QuickWinsDateSpec | null;
    start: QuickWinsDateSpec | null;
    durationMinutes: number | null;
    estimate: number | null;
    blocked: boolean;
    blockedReason: string | null;
    assigneeActorId: string | null;
    externalRefs: { source: string; id: string; url?: string }[];
    allowTerminal: boolean;
    completedAt?: string;
  };
}

interface QuickWinsPlannedReconciliation {
  kind: 'project' | 'label' | 'task';
  sourceKey: string;
  entityId: string;
  reportIndex?: number;
  bucketIndex?: number;
  entryIndex?: number;
}

export interface QuickWinsImportPlan {
  workspaceId: string;
  projects: {
    counts: QuickWinsCounts;
    items: QuickWinsProjectReport[];
    operations: QuickWinsPlannedProjectCreate[];
  };
  labels: {
    counts: QuickWinsCounts;
    items: QuickWinsLabelReport[];
    operations: QuickWinsPlannedLabelCreate[];
  };
  buckets: QuickWinsBucketReport[];
  unassigned: QuickWinsEntryReport[];
  taskOperations: QuickWinsPlannedTaskCreate[];
  reconciliations: QuickWinsPlannedReconciliation[];
  totals: QuickWinsCounts;
  invalidErrors: QuickWinsValidationError[];
  conflictErrors: QuickWinsValidationError[];
}

const emptyCounts = (): QuickWinsCounts => ({
  total: 0, create: 0, alreadyThere: 0, changed: 0, conflict: 0, invalid: 0,
});

const incrementCount = (counts: QuickWinsCounts, status: QuickWinsStatus): void => {
  counts.total += 1;
  counts[status] += 1;
};

const normalizeDateSpec = (spec: QuickWinsDateSpec | null): QuickWinsDateSpec | null => {
  if (spec === null) return null;
  if (spec.kind === 'date') return { kind: 'date', date: spec.date };
  return { kind: 'instant', at: new Date(spec.at).toISOString(), tz: spec.tz };
};

const dateSpecEqual = (left: QuickWinsDateSpec | null, right: QuickWinsDateSpec | null): boolean => {
  const a = normalizeDateSpec(left);
  const b = normalizeDateSpec(right);
  if (a === null || b === null) return a === b;
  if (a.kind !== b.kind) return false;
  if (a.kind === 'date' && b.kind === 'date') return a.date === b.date;
  return a.kind === 'instant' && b.kind === 'instant' && a.at === b.at && a.tz === b.tz;
};

const sameSortedStrings = (left: readonly string[], right: readonly string[]): boolean =>
  left.length === right.length && left.every((value, index) => value === right[index]);

const normalizeExternalRefs = (
  refs: readonly { source: string; id: string; url?: string | undefined }[],
): { source: string; id: string; url?: string }[] =>
  refs.map((ref) => (ref.url === undefined ? { source: ref.source, id: ref.id } : { source: ref.source, id: ref.id, url: ref.url }))
    .sort((a, b) => a.source.localeCompare(b.source, 'en') || a.id.localeCompare(b.id, 'en') || (a.url ?? '').localeCompare(b.url ?? '', 'en'));

const externalRefsEqual = (
  left: readonly { source: string; id: string; url?: string | undefined }[],
  right: readonly { source: string; id: string; url?: string | undefined }[],
): boolean => {
  const a = normalizeExternalRefs(left);
  const b = normalizeExternalRefs(right);
  return a.length === b.length && a.every((item, idx) =>
    item.source === b[idx]?.source && item.id === b[idx]?.id && item.url === b[idx]?.url);
};

const DEFAULT_STATUS_LIST = defaultStatuses(
  '00000000-0000-0000-0000-000000000000',
  'default',
  '2026-01-01T00:00:00.000Z',
  () => '00000000-0000-0000-0000-000000000000',
);

const orderProjectsParentFirst = (
  ops: readonly QuickWinsPlannedProjectCreate[],
): QuickWinsPlannedProjectCreate[] => {
  const byKey = new Map(ops.map((op) => [op.key, op]));
  const ordered: QuickWinsPlannedProjectCreate[] = [];
  const visited = new Set<string>();

  const visit = (op: QuickWinsPlannedProjectCreate): void => {
    if (visited.has(op.key)) return;
    visited.add(op.key);
    if (op.parentProjectKey !== null) {
      const parent = byKey.get(op.parentProjectKey);
      if (parent !== undefined) visit(parent);
    }
    ordered.push(op);
  };

  for (const op of ops) visit(op);
  return ordered;
};

export const planQuickWinsImport = (
  file: QuickWinsFile,
  state: QuickWinsWorkspaceState,
): QuickWinsImportPlan => {
  const markers = state.markers ?? {};
  const invalidErrors: QuickWinsValidationError[] = [];
  const conflictErrors: QuickWinsValidationError[] = [];
  const reconciliations: QuickWinsPlannedReconciliation[] = [];

  const projectsById = new Map(state.projects.map((project) => [project.id, project]));
  const projectsByKey = new Map(state.projects.map((project) => [project.key.toUpperCase(), project]));
  const inboxProject = state.projects.find((project) => project.isInbox && project.archivedAt === null)
    ?? state.projects.find((project) => project.key.toUpperCase() === 'INB' && project.archivedAt === null);

  const projectCounts = emptyCounts();
  const projectReports: QuickWinsProjectReport[] = [];
  const rawProjectOps: QuickWinsPlannedProjectCreate[] = [];
  const plannedProjectsByKey = new Map<string, { key: string; name: string; parentRef: string | null }>();
  const declaredProjectKeys = new Set(file.projects.map((project) => project.key.toUpperCase()));

  const resolveProjectRefTarget = (ref: string): { kind: 'live'; project: QuickWinsExistingProject } | { kind: 'planned'; key: string } | { kind: 'error'; message: string } => {
    if (isPublicProjectId(ref)) {
      const found = projectsById.get(ref);
      if (!found) return { kind: 'error', message: `Project "${ref}" was not found` };
      if (found.archivedAt !== null) return { kind: 'error', message: `Project "${found.key}" (${found.id}) is archived` };
      return { kind: 'live', project: found };
    }
    const upper = ref.toUpperCase();
    const live = projectsByKey.get(upper);
    if (live !== undefined) {
      return live.archivedAt !== null
        ? { kind: 'error', message: `Project "${live.key}" (${live.id}) is archived` }
        : { kind: 'live', project: live };
    }
    if (declaredProjectKeys.has(upper)) return { kind: 'planned', key: upper };
    return { kind: 'error', message: `Project "${upper}" was not found and is not declared in projects[]` };
  };

  const depthOfProjectRef = (startKey: string, parentRef: string | null): Result<number, string> => {
    const seen = new Set<string>([startKey]);
    let currentRef: string | null = parentRef;
    let depth = 1;
    while (currentRef !== null) {
      depth += 1;
      if (depth > 3) return err(`Project "${startKey}" parent hierarchy exceeds maximum depth of 3`);
      const target = resolveProjectRefTarget(currentRef);
      if (target.kind === 'error') return err(target.message);
      if (target.kind === 'live') {
        let ancestor: QuickWinsExistingProject | undefined = target.project;
        while (ancestor !== undefined) {
          if (seen.has(ancestor.key.toUpperCase())) return err(`Project "${startKey}" parentId creates a cycle`);
          seen.add(ancestor.key.toUpperCase());
          if (ancestor.parentId === null) break;
          depth += 1;
          if (depth > 3) return err(`Project "${startKey}" parent hierarchy exceeds maximum depth of 3`);
          ancestor = projectsById.get(ancestor.parentId);
        }
        break;
      }
      if (seen.has(target.key)) return err(`Project "${startKey}" parentId creates a cycle`);
      seen.add(target.key);
      const nextDeclared = file.projects.find((item) => item.key.toUpperCase() === target.key);
      currentRef = nextDeclared?.parentId ?? null;
    }
    return ok(depth);
  };

  for (const [pi, declared] of file.projects.entries()) {
    const jsonPath = formatQuickWinsJsonPath(['projects', pi]);
    const key = declared.key.toUpperCase();
    const sourceKey = quickWinsProjectSourceKey(key);
    const live = projectsByKey.get(key);
    const markerId = markers[sourceKey];
    const markerProject = markerId === undefined ? undefined : projectsById.get(markerId);

    if (markerId !== undefined && live !== undefined && live.id !== markerId) {
      const reason = `Local receipt for project ${key} points to ${markerId}, but live project ${key} has ID ${live.id}`;
      projectReports.push({ key, name: declared.name, jsonPath, status: 'conflict', projectId: live.id, reasons: [reason] });
      conflictErrors.push({ path: jsonPath, message: reason });
      incrementCount(projectCounts, 'conflict');
      continue;
    }

    if (markerId !== undefined && live === undefined && markerProject === undefined) {
      const reason = `Previously imported project ${key} (${markerId}) is no longer active (deleted or trashed); restore it instead of duplicating`;
      projectReports.push({ key, name: declared.name, jsonPath, status: 'conflict', projectId: markerId, reasons: [reason] });
      conflictErrors.push({ path: jsonPath, message: reason });
      incrementCount(projectCounts, 'conflict');
      continue;
    }

    if (live !== undefined && live.archivedAt !== null) {
      const reason = `Project "${live.key}" (${live.id}) is archived`;
      projectReports.push({ key, name: declared.name, jsonPath, status: 'conflict', projectId: live.id, reasons: [reason] });
      conflictErrors.push({ path: jsonPath, message: reason });
      incrementCount(projectCounts, 'conflict');
      continue;
    }

    let resolvedParentId: string | null = null;
    let resolvedParentKey: string | null = null;
    if (declared.parentId !== null) {
      const depthCheck = depthOfProjectRef(key, declared.parentId);
      if (!depthCheck.ok) {
        projectReports.push({ key, name: declared.name, jsonPath, status: 'invalid', reasons: [depthCheck.error] });
        invalidErrors.push({ path: formatQuickWinsJsonPath(['projects', pi, 'parentId']), message: depthCheck.error });
        incrementCount(projectCounts, 'invalid');
        continue;
      }
      const parentTarget = resolveProjectRefTarget(declared.parentId);
      if (parentTarget.kind === 'live') resolvedParentId = parentTarget.project.id;
      else if (parentTarget.kind === 'planned') resolvedParentKey = parentTarget.key;
    }

    const matched = live ?? markerProject;
    if (matched !== undefined) {
      const reportIndex = projectReports.length;
      if (markerId === undefined) {
        reconciliations.push({ kind: 'project', sourceKey, entityId: matched.id, reportIndex });
      }
      const diffs: QuickWinsFieldDiff[] = [];
      if (matched.key.toUpperCase() !== key) diffs.push({ field: 'key', current: matched.key, desired: key });
      if (matched.name !== declared.name) diffs.push({ field: 'name', current: matched.name, desired: declared.name });
      if (matched.description !== declared.description) diffs.push({ field: 'description', current: matched.description, desired: declared.description });
      if (matched.color !== declared.color) diffs.push({ field: 'color', current: matched.color, desired: declared.color });
      if (matched.icon !== declared.icon) diffs.push({ field: 'icon', current: matched.icon, desired: declared.icon });
      if (matched.sensitivity !== declared.sensitivity) diffs.push({ field: 'sensitivity', current: matched.sensitivity, desired: declared.sensitivity });
      if (matched.estimateScheme !== declared.estimateScheme) diffs.push({ field: 'estimateScheme', current: matched.estimateScheme, desired: declared.estimateScheme });
      const desiredParentComparable = resolvedParentKey !== null ? `planned:${resolvedParentKey}` : resolvedParentId;
      if (matched.parentId !== desiredParentComparable) diffs.push({ field: 'parentId', current: matched.parentId, desired: desiredParentComparable });

      if (diffs.length === 0) {
        projectReports.push({ key, name: declared.name, jsonPath, status: 'alreadyThere', projectId: matched.id });
        incrementCount(projectCounts, 'alreadyThere');
      } else {
        projectReports.push({ key, name: declared.name, jsonPath, status: 'changed', projectId: matched.id, diffs });
        incrementCount(projectCounts, 'changed');
      }
      continue;
    }

    const reportIndex = projectReports.length;
    projectReports.push({ key, name: declared.name, jsonPath, status: 'create' });
    incrementCount(projectCounts, 'create');
    plannedProjectsByKey.set(key, { key, name: declared.name, parentRef: declared.parentId });
    rawProjectOps.push({
      reportIndex,
      key,
      sourceKey,
      jsonPath,
      parentProjectKey: resolvedParentKey,
      parentProjectId: resolvedParentId,
      input: {
        key,
        name: declared.name,
        description: declared.description,
        color: declared.color,
        icon: declared.icon,
        sensitivity: declared.sensitivity,
        estimateScheme: declared.estimateScheme,
      },
    });
  }

  const projectOperations = orderProjectsParentFirst(rawProjectOps);

  const labelsById = new Map(state.labels.map((label) => [label.id, label]));
  const labelsByNorm = new Map<string, QuickWinsExistingLabel[]>();
  for (const label of state.labels) {
    const norm = quickWinsNameKey(label.name);
    const list = labelsByNorm.get(norm) ?? [];
    list.push(label);
    labelsByNorm.set(norm, list);
  }

  const labelCounts = emptyCounts();
  const labelReports: QuickWinsLabelReport[] = [];
  const labelOperations: QuickWinsPlannedLabelCreate[] = [];
  const plannedLabelsByNorm = new Map<string, { name: string; color: string }>();

  for (const [li, declared] of file.labels.entries()) {
    const jsonPath = formatQuickWinsJsonPath(['labels', li]);
    const norm = quickWinsNameKey(declared.name);
    const sourceKey = quickWinsLabelSourceKey(declared.name);
    const matches = labelsByNorm.get(norm) ?? [];
    const markerId = markers[sourceKey];
    const markerLabel = markerId === undefined ? undefined : labelsById.get(markerId);

    if (matches.length > 1) {
      const reason = `Multiple existing labels match "${declared.name}"`;
      labelReports.push({ name: declared.name, jsonPath, status: 'conflict', reasons: [reason] });
      conflictErrors.push({ path: jsonPath, message: reason });
      incrementCount(labelCounts, 'conflict');
      continue;
    }

    const live = matches[0];
    if (markerId !== undefined && live !== undefined && live.id !== markerId) {
      const reason = `Local receipt for label "${declared.name}" points to ${markerId}, but live label has ID ${live.id}`;
      labelReports.push({ name: declared.name, jsonPath, status: 'conflict', labelId: live.id, reasons: [reason] });
      conflictErrors.push({ path: jsonPath, message: reason });
      incrementCount(labelCounts, 'conflict');
      continue;
    }

    if (markerId !== undefined && live === undefined && markerLabel === undefined) {
      const reason = `Previously imported label "${declared.name}" (${markerId}) is no longer active (deleted or trashed); restore it instead of duplicating`;
      labelReports.push({ name: declared.name, jsonPath, status: 'conflict', labelId: markerId, reasons: [reason] });
      conflictErrors.push({ path: jsonPath, message: reason });
      incrementCount(labelCounts, 'conflict');
      continue;
    }

    const matched = live ?? markerLabel;
    if (matched !== undefined) {
      const reportIndex = labelReports.length;
      if (markerId === undefined) {
        reconciliations.push({ kind: 'label', sourceKey, entityId: matched.id, reportIndex });
      }
      const diffs: QuickWinsFieldDiff[] = [];
      if (matched.name !== declared.name) diffs.push({ field: 'name', current: matched.name, desired: declared.name });
      if (matched.color !== declared.color) diffs.push({ field: 'color', current: matched.color, desired: declared.color });
      if (diffs.length === 0) {
        labelReports.push({ name: declared.name, jsonPath, status: 'alreadyThere', labelId: matched.id });
        incrementCount(labelCounts, 'alreadyThere');
      } else {
        labelReports.push({ name: declared.name, jsonPath, status: 'changed', labelId: matched.id, diffs });
        incrementCount(labelCounts, 'changed');
      }
      continue;
    }

    const reportIndex = labelReports.length;
    labelReports.push({ name: declared.name, jsonPath, status: 'create' });
    incrementCount(labelCounts, 'create');
    plannedLabelsByNorm.set(norm, { name: declared.name, color: declared.color });
    labelOperations.push({
      reportIndex,
      name: declared.name,
      normalizedName: norm,
      sourceKey,
      jsonPath,
      input: { name: declared.name, color: declared.color },
    });
  }

  const bucketIndexByNorm = new Map<string, number>();
  const buckets: QuickWinsBucketReport[] = file.bucketLabels.map((labelName, index) => {
    const norm = quickWinsNameKey(labelName);
    bucketIndexByNorm.set(norm, index);
    const liveMatches = labelsByNorm.get(norm) ?? [];
    const liveLabel = liveMatches.length === 1 ? liveMatches[0] : undefined;
    const isPlanned = plannedLabelsByNorm.has(norm);
    if (liveMatches.length > 1) {
      conflictErrors.push({
        path: formatQuickWinsJsonPath(['bucketLabels', index]),
        message: `Bucket label "${labelName}" matches multiple existing labels`,
      });
    } else if (liveLabel === undefined && !isPlanned) {
      invalidErrors.push({
        path: formatQuickWinsJsonPath(['bucketLabels', index]),
        message: `Bucket label "${labelName}" does not exist in Taskoid and is not declared in labels[]`,
      });
    }
    return {
      label: labelName,
      labelId: liveLabel?.id ?? null,
      counts: emptyCounts(),
      entries: [],
    };
  });

  const sortedTasks = [...state.tasks].sort(
    (left, right) => left.ref.localeCompare(right.ref, 'en') || left.id.localeCompare(right.id, 'en'),
  );
  const tasksById = new Map(sortedTasks.map((task) => [task.id, task]));
  const ownersByRef = new Map<string, string>();
  const tasksByExternalKey = new Map<string, QuickWinsExistingTask[]>();
  const tasksByProjectTitle = new Map<string, QuickWinsExistingTask[]>();
  for (const task of sortedTasks) {
    for (const ref of task.externalRefs) {
      ownersByRef.set(JSON.stringify([ref.source, ref.id]), task.id);
      if (ref.source !== QUICK_WINS_EXTERNAL_SOURCE) continue;
      const list = tasksByExternalKey.get(ref.id) ?? [];
      list.push(task);
      tasksByExternalKey.set(ref.id, list);
    }
    const titleKey = `${task.projectId}\0${quickWinsNameKey(task.title)}`;
    const byTitle = tasksByProjectTitle.get(titleKey) ?? [];
    byTitle.push(task);
    tasksByProjectTitle.set(titleKey, byTitle);
  }

  const resolveTaskLabel = (
    ref: string,
  ): Result<{ kind: 'id'; id: string; norm: string } | { kind: 'plannedLabel'; normalizedName: string; norm: string }, string> => {
    if (isPublicLabelId(ref)) {
      const exact = labelsById.get(ref);
      return exact ? ok({ kind: 'id', id: exact.id, norm: quickWinsNameKey(exact.name) }) : err(`Label "${ref}" was not found`);
    }
    const norm = quickWinsNameKey(ref);
    const liveMatches = labelsByNorm.get(norm) ?? [];
    if (liveMatches.length > 1) return err(`Label "${ref}" is ambiguous`);
    if (liveMatches.length === 1 && liveMatches[0] !== undefined) {
      return ok({ kind: 'id', id: liveMatches[0].id, norm });
    }
    if (plannedLabelsByNorm.has(norm)) {
      return ok({ kind: 'plannedLabel', normalizedName: norm, norm });
    }
    return err(`Label "${ref}" was not found and is not declared in labels[]`);
  };

  interface ResolvedTaskOp {
    batchIndex: number;
    opIndex: number;
    mode: 'atomic' | 'partial';
    op: QuickWinsFile['taskoidPayload'][number]['ops'][number];
    jsonPath: string;
    bucketIndex: number;
    projectKey: string;
    projectIdentity: string;
    projectRef: { kind: 'id'; id: string } | { kind: 'plannedKey'; key: string };
    statusRef: { kind: 'id'; id: string } | { kind: 'plannedProjectStatusName'; projectKey: string; name: string } | null;
    labelRefs: ({ kind: 'id'; id: string } | { kind: 'plannedLabel'; normalizedName: string })[];
    labelComparableIds: string[];
    externalRefs: { source: string; id: string; url?: string }[];
  }

  const resolvedOps = new Map<string, ResolvedTaskOp>();
  const opErrorsById = new Map<string, { bucketIndex: number | null; projectKey: string | null; reasons: string[] }>();
  const fileTitleIndex = new Map<string, { clientItemId: string; jsonPath: string }[]>();

  for (const [bi, batch] of file.taskoidPayload.entries()) {
    for (const [oi, op] of batch.ops.entries()) {
      const jsonPath = formatQuickWinsJsonPath(['taskoidPayload', bi, 'ops', oi]);
      const entryErrors: string[] = [];

      let projectRef: { kind: 'id'; id: string } | { kind: 'plannedKey'; key: string } | null = null;
      let projectKey: string | null = null;
      let projectIdentity: string | null = null;
      let existingProjectId: string | null = null;

      if (op.input.projectId === undefined) {
        if (inboxProject === undefined) {
          const message = 'Workspace Inbox project (INB) was not found';
          entryErrors.push(message);
          invalidErrors.push({ path: formatQuickWinsJsonPath(['taskoidPayload', bi, 'ops', oi, 'input']), message });
        } else {
          projectRef = { kind: 'id', id: inboxProject.id };
          projectKey = inboxProject.key;
          projectIdentity = inboxProject.id;
          existingProjectId = inboxProject.id;
        }
      } else if (isPublicProjectId(op.input.projectId)) {
        const live = projectsById.get(op.input.projectId);
        if (live === undefined) {
          const message = `Project "${op.input.projectId}" was not found`;
          entryErrors.push(message);
          invalidErrors.push({ path: formatQuickWinsJsonPath(['taskoidPayload', bi, 'ops', oi, 'input', 'projectId']), message });
        } else if (live.archivedAt !== null) {
          const message = `Project "${live.key}" (${live.id}) is archived`;
          entryErrors.push(message);
          invalidErrors.push({ path: formatQuickWinsJsonPath(['taskoidPayload', bi, 'ops', oi, 'input', 'projectId']), message });
        } else {
          projectRef = { kind: 'id', id: live.id };
          projectKey = live.key;
          projectIdentity = live.id;
          existingProjectId = live.id;
        }
      } else {
        const upper = op.input.projectId.toUpperCase();
        const live = projectsByKey.get(upper);
        if (live !== undefined) {
          if (live.archivedAt !== null) {
            const message = `Project "${live.key}" (${live.id}) is archived`;
            entryErrors.push(message);
            invalidErrors.push({ path: formatQuickWinsJsonPath(['taskoidPayload', bi, 'ops', oi, 'input', 'projectId']), message });
          } else {
            projectRef = { kind: 'id', id: live.id };
            projectKey = live.key;
            projectIdentity = live.id;
            existingProjectId = live.id;
          }
        } else if (plannedProjectsByKey.has(upper)) {
          projectRef = { kind: 'plannedKey', key: upper };
          projectKey = upper;
          projectIdentity = `planned:project:${upper}`;
        } else if (declaredProjectKeys.has(upper)) {
          const message = `Project "${upper}" in projects[] could not be planned due to an earlier error or conflict`;
          entryErrors.push(message);
          invalidErrors.push({ path: formatQuickWinsJsonPath(['taskoidPayload', bi, 'ops', oi, 'input', 'projectId']), message });
        } else {
          const message = `Project "${upper}" was not found and is not declared in projects[]`;
          entryErrors.push(message);
          invalidErrors.push({ path: formatQuickWinsJsonPath(['taskoidPayload', bi, 'ops', oi, 'input', 'projectId']), message });
        }
      }

      if (op.input.sectionId !== null && projectRef !== null) {
        if (existingProjectId === null) {
          const message = `Section "${op.input.sectionId}" cannot belong to project ${String(projectKey)} before the project is created`;
          entryErrors.push(message);
          invalidErrors.push({ path: formatQuickWinsJsonPath(['taskoidPayload', bi, 'ops', oi, 'input', 'sectionId']), message });
        } else {
          const sec = state.sections.find((item) => item.id === op.input.sectionId && item.projectId === existingProjectId);
          if (!sec) {
            const message = `Section "${op.input.sectionId}" was not found in project ${String(projectKey)}`;
            entryErrors.push(message);
            invalidErrors.push({ path: formatQuickWinsJsonPath(['taskoidPayload', bi, 'ops', oi, 'input', 'sectionId']), message });
          } else if (sec.archivedAt !== null) {
            const message = `Section "${sec.name}" (${sec.id}) is archived`;
            entryErrors.push(message);
            invalidErrors.push({ path: formatQuickWinsJsonPath(['taskoidPayload', bi, 'ops', oi, 'input', 'sectionId']), message });
          }
        }
      }

      let statusRef: { kind: 'id'; id: string } | { kind: 'plannedProjectStatusName'; projectKey: string; name: string } | null = null;
      let resolvedStatusCategory: QuickWinsExistingStatus['category'] | null = null;
      if (op.input.statusId !== undefined && projectRef !== null && projectKey !== null) {
        const statusPath = formatQuickWinsJsonPath(['taskoidPayload', bi, 'ops', oi, 'input', 'statusId']);
        if (existingProjectId !== null) {
          const projectStatuses = state.statuses.filter((status) => status.projectId === existingProjectId);
          let matchedStatus: QuickWinsExistingStatus | undefined;
          if (isPublicStatusId(op.input.statusId)) {
            matchedStatus = projectStatuses.find((status) => status.id === op.input.statusId);
            if (!matchedStatus) {
              const message = `Status "${op.input.statusId}" was not found in project ${projectKey}`;
              entryErrors.push(message);
              invalidErrors.push({ path: statusPath, message });
            }
          } else {
            const norm = quickWinsNameKey(op.input.statusId);
            const liveStatuses = projectStatuses.filter((status) => status.archivedAt === null && quickWinsNameKey(status.name) === norm);
            if (liveStatuses.length > 1) {
              const message = `Status "${op.input.statusId}" is ambiguous in project ${projectKey}`;
              entryErrors.push(message);
              invalidErrors.push({ path: statusPath, message });
            } else if (liveStatuses.length === 1) {
              matchedStatus = liveStatuses[0];
            } else {
              const archivedStatus = projectStatuses.find((status) => status.archivedAt !== null && quickWinsNameKey(status.name) === norm);
              const message = archivedStatus
                ? `Status "${archivedStatus.name}" in project ${projectKey} is archived`
                : `Status "${op.input.statusId}" was not found in project ${projectKey}`;
              entryErrors.push(message);
              invalidErrors.push({ path: statusPath, message });
            }
          }
          if (matchedStatus !== undefined) {
            if (matchedStatus.archivedAt !== null) {
              const message = `Status "${matchedStatus.name}" in project ${projectKey} is archived`;
              entryErrors.push(message);
              invalidErrors.push({ path: statusPath, message });
            } else if ((matchedStatus.category === 'completed' || matchedStatus.category === 'cancelled') && !op.input.allowTerminal) {
              const message = `Status "${matchedStatus.name}" in project ${projectKey} is terminal (${matchedStatus.category}) and requires allowTerminal: true`;
              entryErrors.push(message);
              invalidErrors.push({ path: statusPath, message });
            } else {
              statusRef = { kind: 'id', id: matchedStatus.id };
              resolvedStatusCategory = matchedStatus.category;
            }
          }
        } else {
          if (isPublicStatusId(op.input.statusId)) {
            const message = `Status ID "${op.input.statusId}" cannot belong to project ${projectKey} before the project is created`;
            entryErrors.push(message);
            invalidErrors.push({ path: statusPath, message });
          } else {
            const norm = quickWinsNameKey(op.input.statusId);
            const matchedDefault = DEFAULT_STATUS_LIST.find((status) => quickWinsNameKey(status.name) === norm);
            if (!matchedDefault) {
              const message = `Status "${op.input.statusId}" is not one of the default statuses created for new project ${projectKey} (${DEFAULT_STATUS_LIST.map((s) => s.name).join(', ')})`;
              entryErrors.push(message);
              invalidErrors.push({ path: statusPath, message });
            } else if ((matchedDefault.category === 'completed' || matchedDefault.category === 'cancelled') && !op.input.allowTerminal) {
              const message = `Status "${matchedDefault.name}" in project ${projectKey} is terminal (${matchedDefault.category}) and requires allowTerminal: true`;
              entryErrors.push(message);
              invalidErrors.push({ path: statusPath, message });
            } else {
              statusRef = { kind: 'plannedProjectStatusName', projectKey, name: matchedDefault.name };
              resolvedStatusCategory = matchedDefault.category;
            }
          }
        }
      }

      if (op.input.completedAt !== undefined && resolvedStatusCategory !== 'completed') {
        const message = 'completedAt requires an explicit completed status';
        entryErrors.push(message);
        invalidErrors.push({ path: formatQuickWinsJsonPath(['taskoidPayload', bi, 'ops', oi, 'input', 'completedAt']), message });
      }

      const labelRefs: ({ kind: 'id'; id: string } | { kind: 'plannedLabel'; normalizedName: string })[] = [];
      const labelComparableIds: string[] = [];
      const matchedBuckets: number[] = [];
      for (const [li, ref] of op.input.labelIds.entries()) {
        const resolvedLabel = resolveTaskLabel(ref);
        if (!resolvedLabel.ok) {
          entryErrors.push(resolvedLabel.error);
          invalidErrors.push({ path: formatQuickWinsJsonPath(['taskoidPayload', bi, 'ops', oi, 'input', 'labelIds', li]), message: resolvedLabel.error });
          continue;
        }
        const label = resolvedLabel.value;
        if (label.kind === 'id') {
          labelRefs.push({ kind: 'id', id: label.id });
          labelComparableIds.push(label.id);
        } else {
          labelRefs.push({ kind: 'plannedLabel', normalizedName: label.normalizedName });
          labelComparableIds.push(`planned:label:${label.normalizedName}`);
        }
        const bIdx = bucketIndexByNorm.get(label.norm);
        if (bIdx !== undefined && !matchedBuckets.includes(bIdx)) matchedBuckets.push(bIdx);
      }

      const bucketIndex = matchedBuckets.length === 1 ? (matchedBuckets[0] ?? null) : null;
      if (matchedBuckets.length === 0) {
        const message = `Task does not carry any of the 4 bucket labels (${file.bucketLabels.join(', ')})`;
        entryErrors.push(message);
        invalidErrors.push({ path: formatQuickWinsJsonPath(['taskoidPayload', bi, 'ops', oi, 'input', 'labelIds']), message });
      } else if (matchedBuckets.length > 1) {
        const names = matchedBuckets.map((idx) => file.bucketLabels[idx] ?? '').join(', ');
        const message = `Task carries multiple bucket labels (${names}); expected exactly one`;
        entryErrors.push(message);
        invalidErrors.push({ path: formatQuickWinsJsonPath(['taskoidPayload', bi, 'ops', oi, 'input', 'labelIds']), message });
      }

      const existingExternalRefs = normalizeExternalRefs(op.input.externalRefs);
      const hasOwnRef = existingExternalRefs.some((ref) => ref.source === QUICK_WINS_EXTERNAL_SOURCE && ref.id === op.clientItemId);
      const desiredExternalRefs = hasOwnRef
        ? existingExternalRefs
        : normalizeExternalRefs([...existingExternalRefs, { source: QUICK_WINS_EXTERNAL_SOURCE, id: op.clientItemId }]);
      if (desiredExternalRefs.length > 100) {
        const message = 'Adding the quick-wins externalRef exceeds the maximum of 100 externalRefs';
        entryErrors.push(message);
        invalidErrors.push({ path: formatQuickWinsJsonPath(['taskoidPayload', bi, 'ops', oi, 'input', 'externalRefs']), message });
      }

      if (entryErrors.length > 0 || projectRef === null || projectKey === null || projectIdentity === null || bucketIndex === null) {
        opErrorsById.set(op.clientItemId, { bucketIndex, projectKey, reasons: [...new Set(entryErrors)] });
        continue;
      }

      resolvedOps.set(op.clientItemId, {
        batchIndex: bi,
        opIndex: oi,
        mode: batch.mode,
        op,
        jsonPath,
        bucketIndex,
        projectKey,
        projectIdentity,
        projectRef,
        statusRef,
        labelRefs,
        labelComparableIds: [...new Set(labelComparableIds)].sort(),
        externalRefs: desiredExternalRefs,
      });
      const titleKey = `${projectIdentity}\0${quickWinsNameKey(op.input.title)}`;
      const list = fileTitleIndex.get(titleKey) ?? [];
      list.push({ clientItemId: op.clientItemId, jsonPath });
      fileTitleIndex.set(titleKey, list);
    }
  }

  const unassigned: QuickWinsEntryReport[] = [];
  const taskOperations: QuickWinsPlannedTaskCreate[] = [];
  const totals = emptyCounts();

  const pushEntry = (bucketIndex: number | null, entry: QuickWinsEntryReport): number => {
    incrementCount(totals, entry.status);
    if (bucketIndex === null) {
      unassigned.push(entry);
      return unassigned.length - 1;
    }
    const bucket = buckets[bucketIndex];
    if (bucket === undefined) {
      unassigned.push(entry);
      return unassigned.length - 1;
    }
    incrementCount(bucket.counts, entry.status);
    bucket.entries.push(entry);
    return bucket.entries.length - 1;
  };

  for (const [bi, batch] of file.taskoidPayload.entries()) {
    for (const [oi, op] of batch.ops.entries()) {
      const jsonPath = formatQuickWinsJsonPath(['taskoidPayload', bi, 'ops', oi]);
      const resolved = resolvedOps.get(op.clientItemId);
      if (resolved === undefined) {
        const failed = opErrorsById.get(op.clientItemId);
        pushEntry(failed?.bucketIndex ?? null, {
          clientItemId: op.clientItemId,
          title: op.input.title,
          projectKey: failed?.projectKey ?? null,
          batchIndex: bi,
          opIndex: oi,
          jsonPath,
          status: 'invalid',
          reasons: failed?.reasons.length ? failed.reasons : ['Entry references could not be resolved'],
        });
        continue;
      }

      const sourceKey = quickWinsTaskSourceKey(op.clientItemId);
      const titleKey = `${resolved.projectIdentity}\0${quickWinsNameKey(op.input.title)}`;
      const sameFileTitles = (fileTitleIndex.get(titleKey) ?? []).filter((other) => other.clientItemId !== op.clientItemId);
      if (sameFileTitles.length > 0) {
        const reason = `Duplicate title "${op.input.title}" in project ${resolved.projectKey} within file (conflicts with ${sameFileTitles.map((other) => other.clientItemId).join(', ')})`;
        pushEntry(resolved.bucketIndex, {
          clientItemId: op.clientItemId, title: op.input.title, projectKey: resolved.projectKey,
          batchIndex: bi, opIndex: oi, jsonPath, status: 'conflict', reasons: [reason],
        });
        conflictErrors.push({ path: jsonPath, message: reason });
        continue;
      }

      const refMatches = tasksByExternalKey.get(op.clientItemId) ?? [];
      const markerTaskId = markers[sourceKey];
      const markerTask = markerTaskId === undefined ? undefined : tasksById.get(markerTaskId);

      if (refMatches.length > 1) {
        const reason = `Multiple existing tasks carry external reference ${QUICK_WINS_EXTERNAL_SOURCE}:${op.clientItemId} (${refMatches.map((task) => `${task.ref} (${task.id})`).join(', ')})`;
        pushEntry(resolved.bucketIndex, {
          clientItemId: op.clientItemId, title: op.input.title, projectKey: resolved.projectKey,
          batchIndex: bi, opIndex: oi, jsonPath, status: 'conflict', reasons: [reason],
        });
        conflictErrors.push({ path: jsonPath, message: reason });
        continue;
      }

      const refMatch = refMatches[0];
      if (markerTaskId !== undefined && refMatch !== undefined && refMatch.id !== markerTaskId) {
        const reason = `Local receipt points to ${markerTaskId}, but server external reference ${QUICK_WINS_EXTERNAL_SOURCE}:${op.clientItemId} belongs to ${refMatch.ref} (${refMatch.id})`;
        pushEntry(resolved.bucketIndex, {
          clientItemId: op.clientItemId, title: op.input.title, projectKey: resolved.projectKey,
          batchIndex: bi, opIndex: oi, jsonPath, status: 'conflict', taskId: refMatch.id, taskRef: refMatch.ref, reasons: [reason],
        });
        conflictErrors.push({ path: jsonPath, message: reason });
        continue;
      }

      if (markerTaskId !== undefined && refMatch === undefined && markerTask === undefined) {
        const reason = `Previously imported task ${markerTaskId} is no longer active in Taskoid (deleted or trashed); restore it instead of duplicating`;
        pushEntry(resolved.bucketIndex, {
          clientItemId: op.clientItemId, title: op.input.title, projectKey: resolved.projectKey,
          batchIndex: bi, opIndex: oi, jsonPath, status: 'conflict', taskId: markerTaskId, reasons: [reason],
        });
        conflictErrors.push({ path: jsonPath, message: reason });
        continue;
      }

      const matched = refMatch ?? markerTask;
      const otherOwner = op.input.externalRefs.some((ref) => {
        const owner = ownersByRef.get(JSON.stringify([ref.source, ref.id]));
        return owner !== undefined && owner !== matched?.id;
      });
      if (otherOwner) {
        const reason = 'An external reference already belongs to a different task';
        pushEntry(resolved.bucketIndex, {
          clientItemId: op.clientItemId, title: op.input.title, projectKey: resolved.projectKey,
          batchIndex: bi, opIndex: oi, jsonPath, status: 'conflict', reasons: [reason],
        });
        conflictErrors.push({ path: jsonPath, message: reason });
        continue;
      }
      if (matched !== undefined) {
        const diffs: QuickWinsFieldDiff[] = [];
        const desiredProjectComparable = resolved.projectRef.kind === 'id' ? resolved.projectRef.id : `planned:project:${resolved.projectRef.key}`;
        if (matched.projectId !== desiredProjectComparable) diffs.push({ field: 'project', current: matched.projectId, desired: desiredProjectComparable });
        if (matched.sectionId !== op.input.sectionId) diffs.push({ field: 'section', current: matched.sectionId, desired: op.input.sectionId });
        if (resolved.statusRef !== null) {
          const desiredStatusComparable = resolved.statusRef.kind === 'id' ? resolved.statusRef.id : `planned:status:${resolved.statusRef.projectKey}:${resolved.statusRef.name}`;
          if (matched.statusId !== desiredStatusComparable) diffs.push({ field: 'status', current: matched.statusId, desired: desiredStatusComparable });
        }
        if (matched.title !== op.input.title) diffs.push({ field: 'title', current: matched.title, desired: op.input.title });
        if (matched.description !== op.input.description) diffs.push({ field: 'description', current: matched.description, desired: op.input.description });
        if (matched.priority !== op.input.priority) diffs.push({ field: 'priority', current: matched.priority, desired: op.input.priority });
        const existingLabels = [...new Set(matched.labelIds)].sort();
        if (!sameSortedStrings(existingLabels, resolved.labelComparableIds)) {
          diffs.push({ field: 'labels', current: existingLabels, desired: resolved.labelComparableIds });
        }
        if (!dateSpecEqual(matched.due, op.input.due)) diffs.push({ field: 'due', current: normalizeDateSpec(matched.due), desired: normalizeDateSpec(op.input.due) });
        if (!dateSpecEqual(matched.deadline, op.input.deadline)) diffs.push({ field: 'deadline', current: normalizeDateSpec(matched.deadline), desired: normalizeDateSpec(op.input.deadline) });
        if (!dateSpecEqual(matched.start, op.input.start)) diffs.push({ field: 'start', current: normalizeDateSpec(matched.start), desired: normalizeDateSpec(op.input.start) });
        if (matched.durationMinutes !== op.input.durationMinutes) diffs.push({ field: 'durationMinutes', current: matched.durationMinutes, desired: op.input.durationMinutes });
        if (matched.estimate !== op.input.estimate) diffs.push({ field: 'estimate', current: matched.estimate, desired: op.input.estimate });
        if (matched.blocked !== op.input.blocked) diffs.push({ field: 'blocked', current: matched.blocked, desired: op.input.blocked });
        if (matched.blockedReason !== op.input.blockedReason) diffs.push({ field: 'blockedReason', current: matched.blockedReason, desired: op.input.blockedReason });
        if ((matched.parentId ?? null) !== op.input.parentId) diffs.push({ field: 'parentId', current: matched.parentId ?? null, desired: op.input.parentId });
        if (op.input.epicId !== undefined && (matched.epicId ?? null) !== op.input.epicId) {
          diffs.push({ field: 'epicId', current: matched.epicId ?? null, desired: op.input.epicId });
        }
        if (matched.assigneeActorId !== op.input.assigneeActorId) diffs.push({ field: 'assigneeActorId', current: matched.assigneeActorId, desired: op.input.assigneeActorId });
        if (!externalRefsEqual(matched.externalRefs, resolved.externalRefs)) {
          diffs.push({ field: 'externalRefs', current: matched.externalRefs, desired: resolved.externalRefs });
        }

        const entryIndex = pushEntry(resolved.bucketIndex, diffs.length === 0
          ? {
              clientItemId: op.clientItemId, title: op.input.title, projectKey: resolved.projectKey,
              batchIndex: bi, opIndex: oi, jsonPath, status: 'alreadyThere', taskId: matched.id, taskRef: matched.ref,
            }
          : {
              clientItemId: op.clientItemId, title: op.input.title, projectKey: resolved.projectKey,
              batchIndex: bi, opIndex: oi, jsonPath, status: 'changed', taskId: matched.id, taskRef: matched.ref, diffs,
            });
        if (markerTaskId === undefined) {
          reconciliations.push({ kind: 'task', sourceKey, entityId: matched.id, bucketIndex: resolved.bucketIndex, entryIndex });
        }
        continue;
      }

      if (resolved.projectRef.kind === 'id') {
        const existingTitleMatches = tasksByProjectTitle.get(titleKey) ?? [];
        if (existingTitleMatches.length > 0) {
          const existingMatch = existingTitleMatches[0];
          const refText = existingMatch === undefined ? '' : `${existingMatch.ref} (${existingMatch.id})`;
          const reason = `Existing task ${refText} in project ${resolved.projectKey} already has title "${op.input.title}" without matching external reference ${QUICK_WINS_EXTERNAL_SOURCE}:${op.clientItemId}`;
          pushEntry(resolved.bucketIndex, {
            clientItemId: op.clientItemId, title: op.input.title, projectKey: resolved.projectKey,
            batchIndex: bi, opIndex: oi, jsonPath, status: 'conflict',
            ...(existingMatch === undefined ? {} : { taskId: existingMatch.id, taskRef: existingMatch.ref }),
            reasons: [reason],
          });
          conflictErrors.push({ path: jsonPath, message: reason });
          continue;
        }
      }

      const entryIndex = pushEntry(resolved.bucketIndex, {
        clientItemId: op.clientItemId, title: op.input.title, projectKey: resolved.projectKey,
        batchIndex: bi, opIndex: oi, jsonPath, status: 'create',
      });
      taskOperations.push({
        batchIndex: bi,
        opIndex: oi,
        mode: resolved.mode,
        bucketIndex: resolved.bucketIndex,
        entryIndex,
        clientItemId: op.clientItemId,
        sourceKey,
        jsonPath,
        projectRef: resolved.projectRef,
        statusRef: resolved.statusRef,
        labelRefs: resolved.labelRefs,
        baseInput: {
          title: op.input.title,
          description: op.input.description,
          parentId: op.input.parentId,
          ...(op.input.epicId === undefined ? {} : { epicId: op.input.epicId }),
          sectionId: op.input.sectionId,
          priority: op.input.priority,
          due: normalizeDateSpec(op.input.due),
          deadline: normalizeDateSpec(op.input.deadline),
          start: normalizeDateSpec(op.input.start),
          durationMinutes: op.input.durationMinutes,
          estimate: op.input.estimate,
          blocked: op.input.blocked,
          blockedReason: op.input.blockedReason,
          assigneeActorId: op.input.assigneeActorId,
          externalRefs: resolved.externalRefs,
          allowTerminal: op.input.allowTerminal,
          ...(op.input.completedAt === undefined ? {} : { completedAt: op.input.completedAt }),
        },
      });
    }
  }

  return {
    workspaceId: state.workspaceId,
    projects: { counts: projectCounts, items: projectReports, operations: projectOperations },
    labels: { counts: labelCounts, items: labelReports, operations: labelOperations },
    buckets,
    unassigned,
    taskOperations,
    reconciliations,
    totals,
    invalidErrors,
    conflictErrors,
  };
};
