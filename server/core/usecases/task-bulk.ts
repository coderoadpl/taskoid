import { appError, decodePublicId, err, ok, validation, validationDetails, type AppError, type Result, type Task } from '@taskoid/domain';
import {
  API_ROUTES, TASK_BULK_SCOPE_BY_OP, taskBulkEnvelopeSchema, taskBulkOpSchema, taskToWire, toProblem,
  type TaskBulkOpName, type TaskBulkOutput,
} from '@taskoid/contract';
import { z } from 'zod';
import { authorizeTenant } from '../authorize.js';
import { changedTaskView, redactedTaskChanges } from '../sensitive.js';
import type { Ctx } from '../context.js';
import type { JobRequest } from '../jobs.js';
import { isCatalogRetry, planCatalog, taskCascadeSchema, type CatalogDeps, type CatalogRow, type CatalogSnapshot } from '../project-catalog.js';
import { executePlan, type StoredResponse, type WriteRequest } from '../write.js';
import { disclosableMatch, matchExternalRefs, planTask } from './tasks.js';
import { planTaskDelete, planTaskRestore } from './task-trash.js';
import { matchesTask, planTaskChange, taskKey, type TaskPlan } from './task-update.js';
import { guardReplayedTaskWrite, guardTaskReplay } from '../task-replay.js';

const AGENT_BULK_LIMIT = 25;
type BulkOp = z.output<typeof taskBulkOpSchema>;
type OpOutcome = { clientItemId: string; op: TaskBulkOpName } & ({ ok: true; taskId: string } | { ok: false; error: AppError });

const treeEntry = (task: Task) => ({ id: task.id, parentId: task.parentId, projectId: task.projectId, tenantId: task.tenantId, rank: task.rank, statusCategory: task.statusCategory, deletedAt: task.deletedAt, ref: task.ref, epicId: task.epicId });

export const advanceSnapshot = (snapshot: CatalogSnapshot, rows: readonly CatalogRow[]): CatalogSnapshot => {
  const tasks = new Map(snapshot.tasks.map((task) => [task.id, task]));
  const changed = new Set<string>();
  for (const row of rows) {
    if (row.kind !== 'task' && row.kind !== 'task-cascade') continue;
    const previous = tasks.get(row.value.id);
    const value = row.kind === 'task' ? row.value : previous ? { ...previous, ...row.value } : undefined;
    if (!value) continue;
    tasks.set(value.id, value);
    changed.add(value.id);
  }
  const all = [...tasks.values()];
  const touched = all.filter((task) => changed.has(task.id));
  const refNumbers = { ...snapshot.refNumbers };
  const lastTaskRanks = { ...snapshot.lastTaskRanks };
  for (const task of touched) {
    refNumbers[task.projectId] = Math.max(refNumbers[task.projectId] ?? 1, Number(task.ref.split('-')[1]) + 1);
    const last = lastTaskRanks[task.projectId];
    if (task.deletedAt === null && (last === undefined || task.rank > last)) lastTaskRanks[task.projectId] = task.rank;
  }
  return { ...snapshot, tasks: all, refNumbers, lastTaskRanks,
    taskTree: [...snapshot.taskTree.filter((task) => !changed.has(task.id)), ...touched.filter((task) => task.deletedAt === null).map(treeEntry)],
    cascadeTasks: all.filter((task) => task.deletedAt === null).map((task) => taskCascadeSchema.parse(task)),
    externalRefOwners: [...snapshot.externalRefOwners.filter((owner) => !changed.has(owner.taskId)), ...touched.flatMap((task) => task.externalRefs.map((ref) => ({ taskId: task.id, projectId: task.projectId, source: ref.source, id: ref.id })))],
  };
};

const planCreate = (ctx: Ctx, input: BulkOp & { op: 'create' }, snapshot: CatalogSnapshot, deps: CatalogDeps, at: string): Result<TaskPlan | { existing: Task }, AppError> => {
  const match = matchExternalRefs(ctx, snapshot, input.input.externalRefs);
  if (!match.ok) return match;
  if (match.value) {
    const existing = disclosableMatch(ctx, match.value);
    return existing.ok ? ok({ existing: existing.value }) : existing;
  }
  const planned = planTask(ctx, input.input, snapshot, { id: deps.ids.nextId(), auditId: deps.ids.nextId(), at });
  if (!planned.ok) return planned;
  const row = planned.value.result;
  if (row.kind !== 'task') return err(appError('internal', 'Expected a task plan'));
  return ok({ rows: planned.value.rows, before: [], task: row.value, action: 'create', jobs: [] });
};

const planOp = (ctx: Ctx, op: BulkOp, snapshot: CatalogSnapshot, deps: CatalogDeps, at: string): Result<TaskPlan | { existing: Task }, AppError> => {
  switch (op.op) {
    case 'create': return planCreate(ctx, op, snapshot, deps, at);
    case 'update': case 'complete': case 'cancel': case 'reopen': return planTaskChange(ctx, op.op, op.id, op.input, snapshot, at, op.ifMatch);
    case 'delete': return planTaskDelete(ctx, op.id, snapshot, at, op.ifMatch, deps.ids.nextId());
    case 'restore': return planTaskRestore(ctx, op.id, snapshot, at, op.ifMatch);
  }
};

const bulkSelection = (ops: readonly BulkOp[]) => ({ taskBulk: {
  live: ops.flatMap((op) => op.op === 'create' ? [] : [op.id]),
  trashed: ops.flatMap((op) => op.op === 'restore' ? [op.id] : []),
  externalRefs: ops.flatMap((op) => op.op === 'create' || op.op === 'update' ? (op.input.externalRefs ?? []).map((ref) => ({ source: ref.source, id: ref.id })) : []),
} });

const movesProject = (op: BulkOp, snapshot: CatalogSnapshot) => {
  if (op.op !== 'update' || op.input.projectId === undefined) return false;
  const key = taskKey(op.id);
  const target = key.ok ? snapshot.tasks.find((t) => t.deletedAt === null && matchesTask(t, key.value)) : undefined;
  return target !== undefined && decodePublicId('prj', op.input.projectId) !== target.projectId;
};

const unscopedOps = (ctx: Ctx, ops: readonly { clientItemId: string; op: TaskBulkOpName }[]) => {
  const granted = ctx.identity.scopes;
  if (granted === undefined) return [];
  return ops.flatMap(({ clientItemId, op }) => granted.includes(TASK_BULK_SCOPE_BY_OP[op]) ? [] : [{ clientItemId, op, required: [TASK_BULK_SCOPE_BY_OP[op]] }]);
};
const scopeRejection = (errors: readonly { required: string[] }[], total: number) =>
  appError('insufficient_scope', `Bulk rejected: the API token lacks the scope for ${errors.length} of ${total} operations; nothing was applied`,
    { required: [...new Set(errors.flatMap((error) => error.required))], errors });
const requiredScopeSchema = z.object({ required: z.string() });
const requiredScopes = (error: AppError) => {
  const details = requiredScopeSchema.safeParse(error.details);
  return details.success ? [details.data.required] : [];
};

export const bulkTasks = async (ctx: Ctx, input: unknown, deps: CatalogDeps, request: WriteRequest, serialize: (data: TaskBulkOutput) => StoredResponse) => {
  const scope = authorizeTenant(ctx, 'task:write');
  if (!scope.ok) return scope;
  const envelope = taskBulkEnvelopeSchema.safeParse(input);
  if (!envelope.success) return err(validation('Invalid bulk request', validationDetails(envelope.error)));
  const { mode } = envelope.data;
  if (request.ifMatch !== undefined) return err(validation('If-Match is not supported on bulk; send ifMatch on each operation'));
  if (ctx.identity.actor?.kind === 'agent' && envelope.data.ops.length > AGENT_BULK_LIMIT) {
    return err(appError('proposal_required', `Agents may send at most ${AGENT_BULK_LIMIT} operations without a human-approved proposal`, { hint: 'Split the bulk or ask a workspace member; Plans arrive in M4.' }));
  }
  const unscoped = unscopedOps(ctx, envelope.data.ops);
  if (unscoped.length > 0) return err(scopeRejection(unscoped, envelope.data.ops.length));
  const parsed = envelope.data.ops.map((raw) => ({ raw, op: taskBulkOpSchema.safeParse(raw) }));
  const valid = parsed.flatMap(({ op }) => op.success ? [op.data] : []);
  const problem = (error: AppError) => toProblem(error, { instance: API_ROUTES.tasksBulk.path, requestId: request.requestId });
  for (let attempt = 0; attempt < 32; attempt++) {
    const initial = await deps.catalog.snapshot(scope.value, bulkSelection(valid));
    const replay = await deps.catalog.replay(scope.value, request);
    if (!replay.ok) return replay;
    if (replay.value) return guardTaskReplay(ctx, scope.value, deps, replay.value);
    const at = deps.clock.nowIso();
    let working: CatalogSnapshot = { ...initial, cascadeTasks: initial.tasks.filter((t) => t.deletedAt === null).map((t) => taskCascadeSchema.parse(t)) };
    const originals = new Map<string, CatalogRow>();
    const changed = new Set<string>();
    const created = new Set<string>();
    const direct = new Set<string>();
    const causes = new Map<string, { kind: 'task' | 'epic'; id: string }>();
    const restoredInPlace = new Set<string>();
    const relinked = new Set<string>();
    const outcomes: OpOutcome[] = [];
    const jobs: JobRequest[] = [];
    for (const { raw, op } of parsed) {
      if (!op.success) {
        outcomes.push({ clientItemId: raw.clientItemId, op: raw.op, ok: false, error: validation('Invalid bulk operation', validationDetails(op.error)) });
        continue;
      }
      if (ctx.identity.actor?.kind === 'agent' && movesProject(op.data, working)) {
        return err(appError('proposal_required', 'Moving tasks between projects in bulk requires a human-approved proposal', { hint: 'Move the tasks one by one or ask a workspace member; Plans arrive in M4.' }));
      }
      const planned = planOp(ctx, op.data, working, deps, at);
      if (!planned.ok) { outcomes.push({ clientItemId: op.data.clientItemId, op: op.data.op, ok: false, error: planned.error }); continue; }
      if ('existing' in planned.value) { outcomes.push({ clientItemId: op.data.clientItemId, op: op.data.op, ok: true, taskId: planned.value.existing.id }); continue; }
      if (op.data.op === 'create') for (const row of planned.value.rows) created.add(row.value.id);
      for (const row of planned.value.before) {
        if (created.has(row.value.id)) continue;
        const full = working.tasks.find((task) => task.id === row.value.id);
        if (!originals.has(row.value.id)) originals.set(row.value.id, full ? { kind: 'task', value: full } : row);
      }
      for (const row of planned.value.rows) changed.add(row.value.id);
      direct.add(planned.value.task.id);
      for (const row of planned.value.rows) if ('causedBy' in row && row.causedBy) causes.set(row.value.id, row.causedBy);
      for (const row of planned.value.rows) {
        if (row.kind !== 'task' && row.kind !== 'task-cascade') continue;
        if (row.kind === 'task' && row.epicLink === 'keep') { restoredInPlace.add(row.value.id); continue; }
        const prior = working.tasks.find((task) => task.id === row.value.id);
        if (prior && (prior.epicId !== row.value.epicId || prior.parentId !== row.value.parentId)) relinked.add(row.value.id);
      }
      working = advanceSnapshot(working, planned.value.rows);
      jobs.push(...planned.value.jobs);
      outcomes.push({ clientItemId: op.data.clientItemId, op: op.data.op, ok: true, taskId: planned.value.task.id });
    }
    const failures = outcomes.flatMap((outcome) => outcome.ok ? [] : [{ clientItemId: outcome.clientItemId, op: outcome.op, error: outcome.error }]);
    const scopeFailures = failures.flatMap((failure) => failure.error.code === 'insufficient_scope'
      ? [{ clientItemId: failure.clientItemId, op: failure.op, required: requiredScopes(failure.error), problem: problem(failure.error) }] : []);
    if (scopeFailures.length > 0) return err(scopeRejection(scopeFailures, outcomes.length));
    if (mode === 'atomic' && failures.length > 0) {
      const codes = failures.map((failure) => failure.error.code);
      const code = codes.includes('validation') ? 'validation' : codes[0] ?? 'validation';
      const errors = failures.map((failure) => ({ clientItemId: failure.clientItemId, op: failure.op, problem: problem(failure.error) }));
      return err(appError(code, `Bulk rejected: ${failures.length} of ${outcomes.length} operations failed; nothing was applied`, { errors }));
    }
    const finalTask = (id: string) => working.tasks.find((task) => task.id === id);
    const rows: CatalogRow[] = [...changed].flatMap((id) => {
      const task = finalTask(id);
      const cause = direct.has(id) || created.has(id) ? undefined : causes.get(id);
      const epicLink = relinked.has(id) ? 'advance' as const : restoredInPlace.has(id) ? 'keep' as const : undefined;
      return task ? [{ kind: 'task' as const, value: task, ...(cause ? { causedBy: cause } : {}), ...(epicLink ? { epicLink } : {}) }] : [];
    });
    const redacted = redactedTaskChanges(ctx, working.projects, [...rows, ...originals.values()]);
    const view = changedTaskView(ctx, working.projects, redacted);
    const output: TaskBulkOutput = { mode, results: outcomes.map((outcome) => {
      const task = outcome.ok ? finalTask(outcome.taskId) : undefined;
      return outcome.ok && task ? { clientItemId: outcome.clientItemId, op: outcome.op, ok: true, task: taskToWire(view(task)) }
        : { clientItemId: outcome.clientItemId, op: outcome.op, ok: false, problem: problem(outcome.ok ? appError('internal', 'Bulk result lost its task') : outcome.error) };
    }) };
    if (rows.length === 0) {
      if (request.dryRun) return ok({ dryRun: true as const, result: output, changes: [], warnings: [] });
      const response = serialize(output);
      if (request.idempotencyKey === null) return ok({ response, replayed: false });
      const receipt = await deps.catalog.recordReceipt(scope.value, initial.revision, output.results.flatMap((r) => r.ok ? [r.task.id] : []), request, response);
      if (isCatalogRetry(receipt)) continue;
      return guardReplayedTaskWrite(ctx, scope.value, deps, receipt);
    }
    const plan = { ...planCatalog(scope.value, rows, [...originals.values()], 'update', deps), jobs, redacted };
    const result = await executePlan(plan, request, () => output, serialize, (write) => deps.catalog.apply(write, initial.revision));
    if (!isCatalogRetry(result)) return guardReplayedTaskWrite(ctx, scope.value, deps, result);
  }
  return err(appError('conflict', 'Workspace is changing; retry the request'));
};
