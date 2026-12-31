import { collectPages, type ApiClient } from '@taskoid/client';
import {
  idempotencyKeySchema, projectCreateInputSchema, taskBulkEnvelopeSchema, taskBulkInputSchema,
} from '@taskoid/contract';
import {
  appError, encodePublicId, err, internal, isClosedEpicState, newLabelSchema, ok, parseQuickWinsFile, planQuickWinsImport,
  QUICK_WINS_EXTERNAL_SOURCE, QUICK_WINS_KEY_PREFIX, quickWinsNameKey, quickWinsTaskSourceKey,
  isPublicLabelId, isPublicProjectId, isPublicStatusId, formatQuickWinsJsonPath, validation,
  type AppError, type ErrorCode, type QuickWinsBucketReport, type QuickWinsCounts, type QuickWinsEntryReport,
  type QuickWinsExistingSection, type QuickWinsExistingStatus, type QuickWinsExistingTask, type QuickWinsFile,
  type QuickWinsImportPlan, type QuickWinsLabelReport, type QuickWinsProjectReport, type QuickWinsValidationError,
  type Result,
} from '@taskoid/domain';
import { z } from 'zod';
import { importDigest } from './import-receipts.js';
import type { QuickWinsImportReceipts, QuickWinsReceiptData } from './quick-wins-import-receipts.js';
import { readRegularFile, UnsafeFileError } from './safe-file.js';

export const quickWinsImportOptionsSchema = z.strictObject({
  apply: z.boolean().default(false),
});

interface QuickWinsImportOptions {
  file: string;
  apply: boolean;
  dryRun: boolean;
}

interface QuickWinsImportDeps {
  apiFor: (key: string) => ApiClient;
  receipts: QuickWinsImportReceipts;
  readText?: (path: string) => string | Promise<string>;
  now?: () => Date;
}

interface QuickWinsFailedOp {
  batchIndex: number;
  clientItemId: string;
  code: ErrorCode;
  message: string;
}

interface QuickWinsImportReport {
  version: 1;
  dryRun: boolean;
  applied: boolean;
  workspaceId: string;
  projects: {
    counts: QuickWinsCounts & { created: number; recovered: number };
    items: QuickWinsProjectReport[];
  };
  labels: {
    counts: QuickWinsCounts & { created: number; recovered: number };
    items: QuickWinsLabelReport[];
  };
  buckets: QuickWinsBucketReport[];
  unassigned: QuickWinsEntryReport[];
  totals: QuickWinsCounts & {
    created: number;
    recovered: number;
    failed: number;
  };
}

const unsafeMessage = (error: unknown): string => (error instanceof UnsafeFileError ? `: ${error.message}` : '');

const prefixError = (prefix: string, error: AppError): AppError =>
  appError(error.code, `${prefix}: ${error.message}`, error.details);

const formatValidationSummary = (header: string, issues: readonly QuickWinsValidationError[]): string => {
  const lines = issues.map((issue) => `${issue.path}: ${issue.message}`);
  return `${header} (${String(issues.length)} ${issues.length === 1 ? 'issue' : 'issues'}):\n${lines.join('\n')}`;
};

const formatFailedOpsSummary = (failedOps: readonly QuickWinsFailedOp[], createdTasks: number): string => {
  const lines = failedOps.map((op) => `batch ${String(op.batchIndex + 1)} · ${op.clientItemId} (${op.code}): ${op.message}`);
  return `Quick wins bulk apply finished with ${String(failedOps.length)} failed operation(s) (${String(createdTasks)} task(s) created and recorded; rerun --apply to retry remaining items):\n${lines.join('\n')}`;
};

const dummyPublicId = (prefix: 'prj' | 'sts' | 'lbl', seed: string): string => {
  const hex = importDigest(`${prefix}:${seed}`);
  const uuid = `${hex.slice(0, 8)}-${hex.slice(8, 12)}-7${hex.slice(13, 16)}-8${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
  const encoded = encodePublicId(prefix, uuid);
  if (encoded === null) throw new Error(`Failed to encode dummy ${prefix} id`);
  return encoded;
};

const validateAgainstContract = (file: QuickWinsFile, now: Date): QuickWinsValidationError[] => {
  const errors: QuickWinsValidationError[] = [];

  for (const [pi, project] of file.projects.entries()) {
    const candidate = {
      ...project,
      parentId: project.parentId === null
        ? null
        : isPublicProjectId(project.parentId) ? project.parentId : dummyPublicId('prj', project.parentId),
    };
    const checked = projectCreateInputSchema.safeParse(candidate);
    if (!checked.success) {
      for (const issue of checked.error.issues) {
        errors.push({ path: formatQuickWinsJsonPath(['projects', pi, ...issue.path]), message: issue.message });
      }
    }
  }

  const buckets = new Set(file.bucketLabels.map(quickWinsNameKey));
  for (const [bi, batch] of file.taskoidPayload.entries()) {
    for (const [oi, { input }] of batch.ops.entries()) {
      const issue = (field: string, message: string) => errors.push({
        path: formatQuickWinsJsonPath(['taskoidPayload', bi, 'ops', oi, 'input', field]), message,
      });
      const namedBuckets = input.labelIds.filter((label) => buckets.has(quickWinsNameKey(label)));
      if (namedBuckets.length > 1 || (namedBuckets.length === 0 && !input.labelIds.some(isPublicLabelId))) {
        issue('labelIds', 'Expected exactly one bucket label');
      }
      if (input.completedAt !== undefined && (input.statusId === undefined || !input.allowTerminal || Date.parse(input.completedAt) > now.getTime())) {
        issue('completedAt', 'Expected a past completion time, explicit completed status and allowTerminal');
      }
      if (input.parentId !== null && input.epicId !== undefined) issue('epicId', 'Subtasks inherit the root epic');
      if (input.assigneeActorId !== null) issue('assigneeActorId', 'Quick wins cannot verify assignees; omit this field');
      if (input.externalRefs.length === 100 && !input.externalRefs.some((ref) => ref.source === QUICK_WINS_EXTERNAL_SOURCE)) {
        issue('externalRefs', 'Leave room for the quick-wins external reference');
      }
    }
    const candidate = {
      mode: batch.mode,
      ops: batch.ops.map((op) => ({
        clientItemId: op.clientItemId,
        op: op.op,
        input: {
          ...op.input,
          ...(op.input.projectId === undefined
            ? {}
            : { projectId: isPublicProjectId(op.input.projectId) ? op.input.projectId : dummyPublicId('prj', op.input.projectId) }),
          ...(op.input.statusId === undefined
            ? {}
            : { statusId: isPublicStatusId(op.input.statusId) ? op.input.statusId : dummyPublicId('sts', op.input.statusId) }),
          labelIds: op.input.labelIds.map((ref) => (isPublicLabelId(ref) ? ref : dummyPublicId('lbl', quickWinsNameKey(ref)))),
        },
      })),
    };
    const bulkChecked = taskBulkInputSchema.safeParse(candidate);
    if (!bulkChecked.success) {
      for (const issue of bulkChecked.error.issues) {
        errors.push({ path: formatQuickWinsJsonPath(['taskoidPayload', bi, ...issue.path]), message: issue.message });
      }
    }
  }

  const seen = new Set<string>();
  return errors.filter((issue) => {
    const fingerprint = `${issue.path}\0${issue.message}`;
    if (seen.has(fingerprint)) return false;
    seen.add(fingerprint);
    return true;
  });
};

const readAndValidateFile = async (
  filePath: string,
  now: Date,
  readText: (path: string) => string | Promise<string>,
): Promise<Result<QuickWinsFile, AppError>> => {
  let text: string;
  try {
    text = await readText(filePath);
  } catch (error) {
    return err(validation(`Cannot read quick-wins file ${filePath}${unsafeMessage(error)}`));
  }
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return err(validation(`Cannot parse quick-wins file ${filePath} as JSON`));
  }
  const parsed = parseQuickWinsFile(raw);
  if (!parsed.ok) {
    return err(validation(formatValidationSummary('Invalid quick-wins file', parsed.error), { errors: parsed.error }));
  }
  const contractErrors = validateAgainstContract(parsed.value, now);
  if (contractErrors.length > 0) {
    return err(validation(formatValidationSummary('Invalid quick-wins file', contractErrors), { errors: contractErrors }));
  }
  return ok(parsed.value);
};

const withoutKey = <T>(record: Readonly<Record<string, T>>, key: string): Record<string, T> =>
  Object.fromEntries(Object.entries(record).filter(([entry]) => entry !== key));

const loadPlan = async (
  file: QuickWinsFile,
  receiptData: QuickWinsReceiptData,
  api: ApiClient,
): Promise<Result<QuickWinsImportPlan, AppError>> => {
  const workspace = await api.workspace();
  if (!workspace.ok) return workspace;
  if (receiptData.workspaceId !== null && receiptData.workspaceId !== workspace.value.id) {
    return err(appError('conflict', 'Quick wins import receipts belong to a different Taskoid workspace; nothing was written'));
  }

  const projects = await collectPages((cursor) => api.projects({ ...(cursor === undefined ? {} : { cursor }), includeArchived: 'true' }));
  if (!projects.ok) return projects;

  const labels = await collectPages((cursor) => api.listLabels(cursor === undefined ? {} : { cursor }));
  if (!labels.ok) return labels;

  const projectsById = new Map(projects.value.items.map((project) => [project.id, project]));
  const projectsByKey = new Map(projects.value.items.map((project) => [project.key.toUpperCase(), project]));
  const inbox = projects.value.items.find((project) => project.isInbox && project.archivedAt === null)
    ?? projects.value.items.find((project) => project.key.toUpperCase() === 'INB' && project.archivedAt === null);

  const existingTargetProjectIds = new Set<string>();
  for (const batch of file.taskoidPayload) {
    for (const op of batch.ops) {
      if (op.input.projectId === undefined) {
        if (inbox !== undefined) existingTargetProjectIds.add(inbox.id);
      } else if (isPublicProjectId(op.input.projectId)) {
        if (projectsById.has(op.input.projectId)) existingTargetProjectIds.add(op.input.projectId);
      } else {
        const match = projectsByKey.get(op.input.projectId.toUpperCase());
        if (match !== undefined) existingTargetProjectIds.add(match.id);
      }
    }
  }

  const sections: QuickWinsExistingSection[] = [];
  const statuses: QuickWinsExistingStatus[] = [];
  for (const projectId of existingTargetProjectIds) {
    const projectStatuses = await collectPages((cursor) =>
      api.statuses({ projectId, ...(cursor === undefined ? {} : { cursor }), includeArchived: 'true' }));
    if (!projectStatuses.ok) return projectStatuses;
    statuses.push(...projectStatuses.value.items);

    const projectSections = await collectPages((cursor) =>
      api.sections({ projectId, ...(cursor === undefined ? {} : { cursor }), includeArchived: 'true' }));
    if (!projectSections.ok) return projectSections;
    sections.push(...projectSections.value.items);
  }

  const listedTasks = await collectPages((cursor) => api.listTasks(cursor === undefined ? {} : { cursor }));
  if (!listedTasks.ok) return listedTasks;

  const itemIds = new Set(file.taskoidPayload.flatMap((batch) => batch.ops.map((op) => op.clientItemId)));
  const markerIds = new Set(file.taskoidPayload.flatMap((batch) =>
    batch.ops.flatMap((op) => {
      const id = receiptData.markers[quickWinsTaskSourceKey(op.clientItemId)];
      return id === undefined ? [] : [id];
    })));

  const tasks: QuickWinsExistingTask[] = [];
  for (const listed of listedTasks.value.items) {
    const needsFullDetail = markerIds.has(listed.id)
      || listed.externalRefs.some((ref) => ref.source === QUICK_WINS_EXTERNAL_SOURCE && itemIds.has(ref.id));
    if (!needsFullDetail) {
      tasks.push({ ...listed, description: '' });
      continue;
    }
    const detail = await api.getTask(listed.id);
    if (!detail.ok) {
      return detail;
    }
    tasks.push(detail.value.task);
  }

  const plan = planQuickWinsImport(file, {
    workspaceId: workspace.value.id,
    projects: projects.value.items,
    sections,
    statuses,
    labels: labels.value.items,
    tasks,
    markers: receiptData.markers,
  });
  const byId = new Map(tasks.map((task) => [task.id, task]));
  const checkedEpics = new Set<string>();
  for (const op of plan.taskOperations) {
    let parentId = op.baseInput.parentId;
    let depth = 0;
    while (parentId !== null) {
      const parent = byId.get(parentId);
      if (!parent || op.projectRef.kind !== 'id' || parent.projectId !== op.projectRef.id || ++depth > 4) {
        return err(validation(`${op.clientItemId}: invalid parent task, project or depth`));
      }
      parentId = parent.parentId ?? null;
    }
    const epicId = op.baseInput.epicId;
    if (epicId != null && !checkedEpics.has(epicId)) {
      const epic = await api.getEpic(epicId);
      if (!epic.ok) return epic;
      if (isClosedEpicState(epic.value.state)) return err(appError('conflict', `${op.clientItemId}: epic is closed`));
      checkedEpics.add(epicId);
    }
  }
  return ok(plan);
};

interface ReportCounters {
  dryRun: boolean;
  applied: boolean;
  createdProjects: number;
  recoveredProjects: number;
  createdLabels: number;
  recoveredLabels: number;
  createdTasks: number;
  recoveredTasks: number;
  failedTasks: number;
}

const zeroCounters = (dryRun: boolean, applied: boolean): ReportCounters => ({
  dryRun, applied,
  createdProjects: 0, recoveredProjects: 0,
  createdLabels: 0, recoveredLabels: 0,
  createdTasks: 0, recoveredTasks: 0, failedTasks: 0,
});

const toReport = (plan: QuickWinsImportPlan, counters: ReportCounters): QuickWinsImportReport => ({
  version: 1,
  dryRun: counters.dryRun,
  applied: counters.applied,
  workspaceId: plan.workspaceId,
  projects: {
    counts: { ...plan.projects.counts, created: counters.createdProjects, recovered: counters.recoveredProjects },
    items: plan.projects.items,
  },
  labels: {
    counts: { ...plan.labels.counts, created: counters.createdLabels, recovered: counters.recoveredLabels },
    items: plan.labels.items,
  },
  buckets: plan.buckets,
  unassigned: plan.unassigned,
  totals: {
    ...plan.totals,
    created: counters.createdTasks,
    recovered: counters.recoveredTasks,
    failed: counters.failedTasks,
  },
});

const planFailure = (plan: QuickWinsImportPlan, dryRun: boolean) => {
  const hasInvalid = plan.invalidErrors.length > 0
    || plan.totals.invalid > 0
    || plan.projects.counts.invalid > 0
    || plan.labels.counts.invalid > 0;
  if (hasInvalid) {
    return err(validation(
      formatValidationSummary('Quick wins import has invalid entries; nothing was written', plan.invalidErrors),
      { errors: plan.invalidErrors, report: toReport(plan, zeroCounters(dryRun, false)) },
    ));
  }

  const hasConflict = plan.conflictErrors.length > 0
    || plan.totals.conflict > 0
    || plan.projects.counts.conflict > 0
    || plan.labels.counts.conflict > 0;
  if (hasConflict) {
    return err(appError(
      'conflict',
      formatValidationSummary('Quick wins import has unresolved conflicts; nothing was written', plan.conflictErrors),
      { conflicts: plan.conflictErrors, report: toReport(plan, zeroCounters(dryRun, false)) },
    ));
  }
  return null;
};

const executeApply = async (
  file: QuickWinsFile,
  deps: QuickWinsImportDeps,
): Promise<Result<QuickWinsImportReport, AppError>> => {
  const data = deps.receipts.read();
  const planApi = deps.apiFor('quick-wins:v1:plan');
  const planResult = await loadPlan(file, data, planApi);
  if (!planResult.ok) return planResult;
  const plan = planResult.value;

  const failure = planFailure(plan, false);
  if (failure) return failure;

  const hasWork = plan.projects.operations.length > 0
    || plan.labels.operations.length > 0
    || plan.taskOperations.length > 0
    || plan.reconciliations.length > 0;
  if (!hasWork) {
    return ok(toReport(plan, zeroCounters(false, true)));
  }

  const now = deps.now ?? (() => new Date());
  data.workspaceId = plan.workspaceId;

  const counters = zeroCounters(false, true);
  if (plan.reconciliations.length > 0) {
    for (const rec of plan.reconciliations) {
      data.markers[rec.sourceKey] = rec.entityId;
      data.pending = withoutKey(data.pending, rec.sourceKey);
      if (rec.kind === 'project') {
        const item = rec.reportIndex === undefined ? undefined : plan.projects.items[rec.reportIndex];
        if (item !== undefined) item.recovered = true;
        counters.recoveredProjects += 1;
      } else if (rec.kind === 'label') {
        const item = rec.reportIndex === undefined ? undefined : plan.labels.items[rec.reportIndex];
        if (item !== undefined) item.recovered = true;
        counters.recoveredLabels += 1;
      } else {
        const entry = rec.bucketIndex === undefined || rec.entryIndex === undefined
          ? undefined
          : plan.buckets[rec.bucketIndex]?.entries[rec.entryIndex];
        if (entry !== undefined) entry.recovered = true;
        counters.recoveredTasks += 1;
      }
    }
    deps.receipts.save(data);
  }

  const createdProjectIds = new Map<string, string>();
  for (const op of plan.projects.operations) {
    const parentId = op.parentProjectKey !== null
      ? createdProjectIds.get(op.parentProjectKey) ?? null
      : op.parentProjectId;
    const payload = projectCreateInputSchema.parse({ ...op.input, parentId });
    data.pending[op.sourceKey] = now().toISOString();
    deps.receipts.save(data);

    const written = await deps.apiFor(idempotencyKeySchema.parse(op.sourceKey)).projectCreate(payload);
    if (!written.ok) return err(prefixError(`project ${op.key}`, written.error));
    if ('dryRun' in written.value) return err(internal('Taskoid returned a preview for a project create'));

    createdProjectIds.set(op.key, written.value.id);
    data.markers[op.sourceKey] = written.value.id;
    data.pending = withoutKey(data.pending, op.sourceKey);
    deps.receipts.save(data);

    const reportItem = plan.projects.items[op.reportIndex];
    if (reportItem !== undefined) {
      reportItem.projectId = written.value.id;
      reportItem.created = true;
    }
    counters.createdProjects += 1;
  }

  const newProjectStatusIds = new Map<string, Map<string, string>>();
  for (const [projectKey, projectId] of createdProjectIds) {
    const fetched = await collectPages((cursor) =>
      planApi.statuses({ projectId, ...(cursor === undefined ? {} : { cursor }), includeArchived: 'true' }));
    if (!fetched.ok) return fetched;
    const byName = new Map<string, string>();
    for (const status of fetched.value.items) {
      if (status.archivedAt === null) byName.set(quickWinsNameKey(status.name), status.id);
    }
    newProjectStatusIds.set(projectKey, byName);
  }

  const createdLabelIds = new Map<string, string>();
  for (const op of plan.labels.operations) {
    const payload = newLabelSchema.parse(op.input);
    data.pending[op.sourceKey] = now().toISOString();
    deps.receipts.save(data);

    const idempotencyKey = idempotencyKeySchema.parse(`${QUICK_WINS_KEY_PREFIX}label:${importDigest(op.normalizedName)}`);
    const written = await deps.apiFor(idempotencyKey).addLabel(payload);
    if (!written.ok) return err(prefixError(`label "${op.name}"`, written.error));
    if ('dryRun' in written.value) return err(internal('Taskoid returned a preview for a label create'));

    createdLabelIds.set(op.normalizedName, written.value.id);
    data.markers[op.sourceKey] = written.value.id;
    data.pending = withoutKey(data.pending, op.sourceKey);
    deps.receipts.save(data);

    const reportItem = plan.labels.items[op.reportIndex];
    if (reportItem !== undefined) {
      reportItem.labelId = written.value.id;
      reportItem.created = true;
    }
    for (const bucket of plan.buckets) {
      if (quickWinsNameKey(bucket.label) === op.normalizedName) bucket.labelId = written.value.id;
    }
    counters.createdLabels += 1;
  }

  const batches = new Map<number, QuickWinsImportPlan['taskOperations']>();
  for (const op of plan.taskOperations) {
    const list = batches.get(op.batchIndex) ?? [];
    list.push(op);
    batches.set(op.batchIndex, list);
  }

  const failedOps: QuickWinsFailedOp[] = [];
  for (const [batchIndex, ops] of [...batches.entries()].sort((a, b) => a[0] - b[0])) {
    const mode = ops[0]?.mode ?? 'partial';
    const resolvedOps = [];
    for (const op of ops) {
      const projectId = op.projectRef.kind === 'id'
        ? op.projectRef.id
        : createdProjectIds.get(op.projectRef.key);
      if (projectId === undefined) return err(internal(`Missing created project ID for ${op.projectRef.kind === 'plannedKey' ? op.projectRef.key : op.clientItemId}`));

      let statusId: string | undefined;
      if (op.statusRef !== null) {
        if (op.statusRef.kind === 'id') {
          statusId = op.statusRef.id;
        } else {
          const resolvedStatus = newProjectStatusIds.get(op.statusRef.projectKey)?.get(quickWinsNameKey(op.statusRef.name));
          if (resolvedStatus === undefined) {
            return err(internal(`Status "${op.statusRef.name}" was not returned by GET /api/v1/statuses for newly created project ${op.statusRef.projectKey}`));
          }
          statusId = resolvedStatus;
        }
      }

      const labelIds: string[] = [];
      for (const ref of op.labelRefs) {
        if (ref.kind === 'id') {
          labelIds.push(ref.id);
        } else {
          const resolvedLabel = createdLabelIds.get(ref.normalizedName);
          if (resolvedLabel === undefined) return err(internal(`Missing created label ID for ${ref.normalizedName}`));
          labelIds.push(resolvedLabel);
        }
      }

      resolvedOps.push({
        clientItemId: op.clientItemId,
        op: 'create' as const,
        input: {
          ...op.baseInput,
          projectId,
          ...(statusId === undefined ? {} : { statusId }),
          labelIds: [...new Set(labelIds)].sort(),
        },
      });
    }

    const bulkPayload = taskBulkInputSchema.parse({ mode, ops: resolvedOps });
    const bulkEnvelope = taskBulkEnvelopeSchema.parse(bulkPayload);
    const digestKey = `${QUICK_WINS_KEY_PREFIX}bulk:${importDigest(JSON.stringify(bulkEnvelope))}`;
    const attempt = data.attempts?.[digestKey] ?? 0;
    const bulkKey = idempotencyKeySchema.parse(attempt === 0 ? digestKey : `${digestKey}:${String(attempt)}`);

    const stamp = now().toISOString();
    for (const op of ops) data.pending[op.sourceKey] = stamp;
    deps.receipts.save(data);

    const written = await deps.apiFor(bulkKey).bulkTasks(bulkEnvelope);
    if (!written.ok) return err(prefixError(`batch ${String(batchIndex + 1)}`, written.error));
    if ('dryRun' in written.value) return err(internal('Taskoid returned a preview for an import bulk write'));

    const resultsById = new Map(written.value.results.map((item) => [item.clientItemId, item]));
    if (written.value.mode !== mode || resultsById.size !== written.value.results.length || resultsById.size > ops.length
      || written.value.results.some((item) => item.op !== 'create' || !ops.some((op) => op.clientItemId === item.clientItemId))) {
      return err(internal('Bulk response did not match the submitted create operations'));
    }
    // Partial responses, even with no successes, are cached by idempotency key.
    // Keep the key stable until every outcome is known.
    if (resultsById.size === ops.length && written.value.results.some((item) => !item.ok)) {
      data.attempts = { ...data.attempts, [digestKey]: attempt + 1 };
    }
    for (const op of ops) {
      const result = resultsById.get(op.clientItemId);
      const entry = plan.buckets[op.bucketIndex]?.entries[op.entryIndex];
      if (result === undefined) {
        const message = 'Bulk response omitted this operation';
        if (entry !== undefined) entry.applyError = { code: 'internal', message };
        failedOps.push({ batchIndex, clientItemId: op.clientItemId, code: 'internal', message });
        continue;
      }
      if (result.ok) {
        if (!result.task.externalRefs.some((ref) => ref.source === QUICK_WINS_EXTERNAL_SOURCE && ref.id === op.clientItemId)) {
          const message = 'Bulk returned a task without the requested quick-wins reference';
          if (entry !== undefined) entry.applyError = { code: 'conflict', message };
          failedOps.push({ batchIndex, clientItemId: op.clientItemId, code: 'conflict', message });
          continue;
        }
        data.markers[op.sourceKey] = result.task.id;
        data.pending = withoutKey(data.pending, op.sourceKey);
        if (entry !== undefined) {
          entry.taskId = result.task.id;
          entry.taskRef = result.task.ref;
          entry.created = true;
        }
        counters.createdTasks += 1;
      } else {
        data.pending = withoutKey(data.pending, op.sourceKey);
        if (entry !== undefined) entry.applyError = { code: result.problem.code, message: result.problem.detail };
        failedOps.push({
          batchIndex,
          clientItemId: op.clientItemId,
          code: result.problem.code,
          message: result.problem.detail,
        });
      }
    }
    deps.receipts.save(data);
  }

  counters.failedTasks = failedOps.length;
  const finalReport = toReport(plan, counters);
  if (failedOps.length > 0) {
    const firstCode = failedOps[0]?.code ?? 'internal';
    return err(appError(firstCode, formatFailedOpsSummary(failedOps, counters.createdTasks), {
      failedOps,
      report: finalReport,
    }));
  }

  return ok(finalReport);
};

export const runQuickWinsImport = async (
  options: QuickWinsImportOptions,
  deps: QuickWinsImportDeps,
): Promise<Result<QuickWinsImportReport, AppError>> => {
  const readText = deps.readText ?? readRegularFile;
  const parsed = await readAndValidateFile(options.file, deps.now?.() ?? new Date(), readText);
  if (!parsed.ok) return parsed;
  try {
    if (options.dryRun || !options.apply) {
      const planResult = await loadPlan(parsed.value, deps.receipts.read(), deps.apiFor('quick-wins:v1:preview'));
      if (!planResult.ok) return planResult;
      return planFailure(planResult.value, true) ?? ok(toReport(planResult.value, zeroCounters(true, false)));
    }
    return await deps.receipts.exclusive(() => executeApply(parsed.value, deps));
  } catch (error) {
    if (error instanceof UnsafeFileError) return err(validation(`Refusing an unsafe local import file: ${error.message}`));
    if (error instanceof z.ZodError) return err(internal('Invalid Taskoid import receipt or write data; successful operations remain recorded'));
    return err(internal('Could not complete the quick wins import or access its local receipts; do not remove the receipts before retrying'));
  }
};

const formatCounts = (counts: QuickWinsCounts): string =>
  `${String(counts.total)} total · ${String(counts.create)} create · ${String(counts.alreadyThere)} already there · ${String(counts.changed)} changed · ${String(counts.conflict)} conflict · ${String(counts.invalid)} invalid`;

const renderProject = (item: QuickWinsProjectReport): string => {
  const idPart = item.projectId === undefined ? '' : ` (${item.projectId})`;
  switch (item.status) {
    case 'create':
      return `  + [create] ${item.key}: ${item.name}${item.created ? ` -> created${idPart}` : ''}`;
    case 'alreadyThere':
      return `  = [already there] ${item.key}: ${item.name}${idPart}${item.recovered ? ' [recovered receipt]' : ''}`;
    case 'changed':
      return `  ~ [changed] ${item.key}: ${item.name}${idPart} — differs: ${(item.diffs ?? []).map((d) => d.field).join(', ')} (kept existing; never overwritten)${item.recovered ? ' [recovered receipt]' : ''}`;
    case 'conflict':
      return `  ! [conflict] ${item.key}: ${item.name}${idPart} — ${(item.reasons ?? []).join('; ')}`;
    case 'invalid':
      return `  x [invalid] ${item.key}: ${item.name} — ${(item.reasons ?? []).join('; ')}`;
  }
};

const renderLabel = (item: QuickWinsLabelReport): string => {
  const idPart = item.labelId === undefined ? '' : ` (${item.labelId})`;
  switch (item.status) {
    case 'create':
      return `  + [create] ${item.name}${item.created ? ` -> created${idPart}` : ''}`;
    case 'alreadyThere':
      return `  = [already there] ${item.name}${idPart}${item.recovered ? ' [recovered receipt]' : ''}`;
    case 'changed':
      return `  ~ [changed] ${item.name}${idPart} — differs: ${(item.diffs ?? []).map((d) => d.field).join(', ')} (kept existing; never overwritten)${item.recovered ? ' [recovered receipt]' : ''}`;
    case 'conflict':
      return `  ! [conflict] ${item.name}${idPart} — ${(item.reasons ?? []).join('; ')}`;
    case 'invalid':
      return `  x [invalid] ${item.name} — ${(item.reasons ?? []).join('; ')}`;
  }
};

const renderEntry = (entry: QuickWinsEntryReport): string => {
  const refPart = entry.taskRef === undefined ? '' : ` (${entry.taskRef})`;
  const projPart = entry.projectKey === null ? '' : ` [${entry.projectKey}]`;
  switch (entry.status) {
    case 'create': {
      if (entry.applyError !== undefined) {
        return `  ! [failed:${entry.applyError.code}] ${entry.clientItemId}${projPart}: ${entry.title} — ${entry.applyError.message}`;
      }
      const suffix = entry.created ? ` -> created${refPart}` : '';
      return `  + [create] ${entry.clientItemId}${projPart}: ${entry.title}${suffix}`;
    }
    case 'alreadyThere':
      return `  = [already there] ${entry.clientItemId}${projPart}: ${entry.title}${refPart}${entry.recovered ? ' [recovered receipt]' : ''}`;
    case 'changed':
      return `  ~ [changed] ${entry.clientItemId}${projPart}: ${entry.title}${refPart} — differs: ${(entry.diffs ?? []).map((diff) => diff.field).join(', ')} (kept existing; never overwritten)${entry.recovered ? ' [recovered receipt]' : ''}`;
    case 'conflict':
      return `  ! [conflict] ${entry.clientItemId}${projPart}: ${entry.title}${refPart} — ${(entry.reasons ?? []).join('; ')}`;
    case 'invalid':
      return `  x [invalid] ${entry.clientItemId}${projPart}: ${entry.title} — ${(entry.reasons ?? []).join('; ')}`;
  }
};

export const renderQuickWinsImport = (report: QuickWinsImportReport): string => {
  const header = report.dryRun
    ? 'Quick wins import preview (dry run — nothing written)'
    : `Quick wins import applied (projects: ${String(report.projects.counts.created)} created, labels: ${String(report.labels.counts.created)} created, tasks: ${String(report.totals.created)} created, ${String(report.totals.recovered)} recovered${report.totals.failed > 0 ? `, ${String(report.totals.failed)} failed` : ''})`;
  const lines = [
    header,
    `Projects: ${formatCounts(report.projects.counts)}`,
    `Labels: ${formatCounts(report.labels.counts)}`,
    `Tasks totals: ${formatCounts(report.totals)}`,
  ];
  if (report.projects.items.length > 0) {
    lines.push('');
    lines.push('Projects:');
    for (const item of report.projects.items) lines.push(renderProject(item));
  }
  if (report.labels.items.length > 0) {
    lines.push('');
    lines.push('Labels:');
    for (const item of report.labels.items) lines.push(renderLabel(item));
  }
  for (const [index, bucket] of report.buckets.entries()) {
    lines.push('');
    lines.push(`Bucket ${String(index + 1)}: ${bucket.label}`);
    lines.push(`  Counts: ${formatCounts(bucket.counts)}`);
    if (bucket.entries.length === 0) lines.push('  (empty bucket)');
    else for (const entry of bucket.entries) lines.push(renderEntry(entry));
  }
  if (report.unassigned.length > 0) {
    lines.push('');
    lines.push('Unassigned / invalid bucket label:');
    for (const entry of report.unassigned) lines.push(renderEntry(entry));
  }
  return lines.join('\n');
};
