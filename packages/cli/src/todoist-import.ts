import { collectPages, type ApiClient } from '@taskoid/client';
import { epicBatchInputSchema } from '@taskoid/contract';
import {
  appError, err, internal, ok, planTodoistImport, todoistSnapshotSchema, unavailable, validation,
  type AppError, type Result, type TodoistImportOperation, type TodoistImportPlan, type TodoistSnapshot,
} from '@taskoid/domain';
import { z } from 'zod';
import { readRegularFile, UnsafeFileError } from './safe-file.js';
import { fetchTodoistSnapshot, TodoistReadError, todoistConcurrencySchema, todoistTokenSchema } from './todoist-v1-client.js';
import { importDigest, type TodoistImportReceipts, type TodoistReceiptData } from './todoist-import-receipts.js';
import {
  applyTodoistOperation, applyTodoistUpdate, changedFields, dummyId, emptyTodoistLiveState, fieldDigests, reconcileTodoistOperation, validateTodoistWrites,
} from './todoist-import-writes.js';

export const todoistImportOptionsSchema = z.object({
  fixture: z.string().min(1).optional(), tokenFile: z.string().min(1).optional(),
  commit: z.boolean().default(false), proposeEpics: z.boolean().default(false), includeShared: z.boolean().default(false),
  completedSince: z.iso.date().optional(),
  limitConcurrency: z.string().regex(/^\d+$/u).transform(Number).pipe(todoistConcurrencySchema).optional(),
}).superRefine(({ fixture, tokenFile }, ctx) => {
  if ((fixture === undefined) === (tokenFile === undefined)) {
    ctx.addIssue({ code: 'custom', message: 'Supply exactly one of --fixture or --token-file' });
  }
});
type ImportOptions = z.output<typeof todoistImportOptionsSchema> & { dryRun: boolean };

interface ImportDeps {
  apiFor: (key: string) => ApiClient;
  fetchImpl: typeof fetch;
  receipts: TodoistImportReceipts;
  readText?: (path: string) => Promise<string>;
  now?: () => Date;
}

interface PlannedUpdate { operation: TodoistImportOperation; fields: string[]; digests: Record<string, string> }
type ImportPlan = TodoistImportPlan & { updates: PlannedUpdate[] };
type Proposal = TodoistImportPlan['epicProposals'][number];

const report = (plan: ImportPlan, dryRun: boolean, extra: { recovered?: string[]; revertAuditId?: string } = {}) => ({
  dryRun, counts: { ...plan.counts, updates: plan.updates.length }, warnings: plan.warnings, blockingIssues: plan.blockingIssues,
  epicProposals: plan.epicProposals, updates: plan.updates.map(({ operation, fields }) => ({ key: operation.key, fields })),
  deletedInSource: plan.deletedInSource, skippedSharedProjects: plan.skippedSharedProjects, translatedFilters: plan.translatedFilters,
  recovered: extra.recovered ?? [], ...(extra.revertAuditId === undefined ? {} : { revertAuditId: extra.revertAuditId }),
});
type Report = ReturnType<typeof report>;

const epicBatch = (proposals: readonly Proposal[], resolve: (key: string) => string) => ({
  proposals: proposals.map((proposal) => ({
    key: proposal.idempotencyKey, projectId: resolve(proposal.projectKey), name: proposal.name,
    startOn: proposal.startOn, targetOn: proposal.targetOn, rootTaskIds: proposal.rootTaskKeys.map(resolve),
  })),
});

const epicPreflight = (proposals: readonly Proposal[], markers: Readonly<Record<string, string>>) => {
  if (proposals.length === 0) return [];
  const parsed = epicBatchInputSchema.safeParse(epicBatch(proposals, (key) => markers[key] ?? dummyId(key)));
  return parsed.success ? [] : parsed.error.issues.map((issue) => `epic batch (${issue.path.join('.') || 'input'}): ${issue.message}`);
};

interface Source { snapshot: TodoistSnapshot; warnings: string[] }

const importPlan = (source: Source, data: TodoistReceiptData, options: ImportOptions): ImportPlan => {
  const plan = planTodoistImport(source.snapshot, { markers: new Set(Object.keys(data.markers)) }, {
    proposeEpics: options.proposeEpics, includeShared: options.includeShared,
  });
  const updates = plan.existing.flatMap((operation): PlannedUpdate[] => {
    const digests = fieldDigests(operation);
    const stored = data.fields[operation.key];
    if (digests === null || stored === undefined) return [];
    const fields = changedFields(digests, stored);
    return fields.length === 0 ? [] : [{ operation, fields, digests }];
  });
  const warnings = [...new Set([...source.warnings, ...plan.warnings])];
  return {
    ...plan, updates, warnings, counts: { ...plan.counts, warnings: warnings.length },
    blockingIssues: [...plan.blockingIssues, ...validateTodoistWrites(plan.operations, updates), ...epicPreflight(plan.epicProposals, data.markers)],
  };
};

const unsafeMessage = (error: unknown) => error instanceof UnsafeFileError ? `: ${error.message}` : '';

const readSource = async (options: ImportOptions, deps: ImportDeps): Promise<Result<Source, AppError>> => {
  const readText = deps.readText ?? (async (path) => readRegularFile(path));
  if (options.fixture !== undefined) {
    let raw: unknown;
    try { raw = JSON.parse(await readText(options.fixture)); } catch (error) { return err(validation(`Cannot read the Todoist fixture as JSON${unsafeMessage(error)}`)); }
    const parsed = todoistSnapshotSchema.safeParse(raw);
    return parsed.success ? ok({ snapshot: parsed.data, warnings: [] }) : err(validation('Invalid Todoist fixture', parsed.error.issues.map(({ path, message }) => ({ path, message }))));
  }
  if (options.tokenFile === undefined) return err(validation('Supply --fixture or --token-file'));
  let token: string;
  try { token = (await readText(options.tokenFile)).trim(); } catch (error) { return err(validation(`Cannot read the Todoist token file${unsafeMessage(error)}`)); }
  if (!todoistTokenSchema.safeParse(token).success) return err(validation('The Todoist token file has an invalid format'));
  const warnings: string[] = [];
  try {
    const snapshot = await fetchTodoistSnapshot({
      token, fetchImpl: deps.fetchImpl, concurrency: options.limitConcurrency ?? 4, onWarning: (message) => { warnings.push(message); },
      ...(options.completedSince === undefined ? {} : { completedSince: options.completedSince }),
    });
    return ok({ snapshot, warnings });
  } catch (error) {
    if (error instanceof TodoistReadError) {
      if (error.status === 401 || error.status === 403) return err(appError('unauthorized', error.message));
      if (error.status === 429) return err(appError('rate_limited', error.message));
      return err(unavailable(error.message));
    }
    if (error instanceof z.ZodError) return err(unavailable('Todoist returned an invalid snapshot'));
    throw error;
  }
};

const receiptId = (markers: Readonly<Record<string, string>>, key: string): string => {
  const id = markers[key];
  if (id === undefined) throw new Error(`Missing import dependency receipt for ${key}`);
  return id;
};

const withKey = (key: string, error: AppError) => err({ ...error, message: `${key}: ${error.message}` });
const nameKey = (name: string) => name.normalize('NFKC').trim().toLowerCase().replace(/\s+/gu, ' ');

const reconcileEpics = async (proposals: readonly Proposal[], resolve: (key: string) => string, api: ApiClient): Promise<Result<Map<string, string>, AppError>> => {
  const matched = new Map<string, string>();
  if (proposals.length === 0) return ok(matched);
  const epics = await collectPages((cursor) => api.listEpics({ cursor }));
  if (!epics.ok) return epics;
  const epicOf = new Map<string, string | null>();
  for (const proposal of proposals) {
    for (const epic of epics.value.items.filter((candidate) => nameKey(candidate.name) === nameKey(proposal.name) && ![...matched.values()].includes(candidate.id))) {
      let all = proposal.rootTaskKeys.length > 0;
      for (const key of proposal.rootTaskKeys) {
        const taskId = resolve(key);
        if (!epicOf.has(taskId)) {
          const task = await api.getTask(taskId);
          if (!task.ok) return task;
          epicOf.set(taskId, task.value.task.epicId ?? null);
        }
        if (epicOf.get(taskId) !== epic.id) { all = false; break; }
      }
      if (all) { matched.set(proposal.idempotencyKey, epic.id); break; }
    }
  }
  return ok(matched);
};

const execute = async (plan: ImportPlan, deps: ImportDeps): Promise<Result<Report, AppError>> => {
  if (plan.blockingIssues.length > 0) return err(validation('Todoist import has unresolved validation issues; nothing was written', plan.blockingIssues));
  const data = deps.receipts.read();
  const now = deps.now ?? (() => new Date());
  let baselined = false;
  for (const operation of plan.existing) {
    const digests = fieldDigests(operation);
    if (digests !== null && data.fields[operation.key] === undefined) { data.fields[operation.key] = digests; baselined = true; }
  }
  if (plan.operations.length === 0 && plan.epicProposals.length === 0 && plan.updates.length === 0) {
    if (baselined) deps.receipts.save(data);
    return ok(report(plan, false));
  }
  const workspace = await deps.apiFor('todoist:v1:workspace').workspace();
  if (!workspace.ok) return workspace;
  if (data.workspaceId !== null && data.workspaceId !== workspace.value.id) {
    return err(appError('conflict', 'Todoist import receipts belong to a different Taskoid workspace; nothing was written'));
  }
  data.workspaceId = workspace.value.id;
  const resolve = (key: string) => receiptId(data.markers, key);
  const reads = deps.apiFor('todoist:v1:reconcile');
  const live = emptyTodoistLiveState();
  const claimed = new Set(Object.values(data.markers));
  const recovered: string[] = [];
  const record = (key: string, id: string, digests?: Record<string, string> | null) => {
    data.markers[key] = id;
    claimed.add(id);
    data.pending = Object.fromEntries(Object.entries(data.pending).filter(([pendingKey]) => pendingKey !== key));
    if (digests) data.fields[key] = digests;
    deps.receipts.save(data);
  };
  for (const operation of plan.operations) {
    const existing = await reconcileTodoistOperation(operation, resolve, reads, live, claimed);
    if (!existing.ok) return withKey(operation.key, existing.error);
    data.pending[operation.key] = now().toISOString();
    deps.receipts.save(data);
    const result = await applyTodoistOperation(operation, resolve, deps.apiFor, existing.value);
    if (!result.ok) return withKey(operation.key, result.error);
    record(operation.key, result.value, fieldDigests(operation));
    if (existing.value.size > 0) recovered.push(operation.key);
  }
  for (const { operation, fields, digests } of plan.updates) {
    const result = await applyTodoistUpdate(operation, fields, importDigest(JSON.stringify([operation.key, digests])), resolve, deps.apiFor);
    if (!result.ok) return withKey(operation.key, result.error);
    data.fields[operation.key] = digests;
    deps.receipts.save(data);
  }
  if (plan.epicProposals.length === 0) return ok(report(plan, false, { recovered }));
  const matched = await reconcileEpics(plan.epicProposals, resolve, reads);
  if (!matched.ok) return matched;
  for (const [key, id] of matched.value) { record(key, id); recovered.push(key); }
  const remaining = plan.epicProposals.filter((proposal) => !matched.value.has(proposal.idempotencyKey));
  if (remaining.length === 0) return ok(report(plan, false, { recovered }));
  const idempotencyKey = `todoist:v1:epic-batch:${importDigest(JSON.stringify(remaining.map((proposal) => proposal.idempotencyKey)))}`;
  const input = epicBatchInputSchema.parse(epicBatch(remaining, resolve));
  data.pending[idempotencyKey] = now().toISOString();
  deps.receipts.save(data);
  const batch = await deps.apiFor(idempotencyKey).commitEpicBatch(input);
  if (!batch.ok) return batch;
  if ('dryRun' in batch.value) return err(internal('Atomic epic import returned a preview instead of a receipt'));
  const receipt = batch.value;
  for (const { idempotencyKey: key } of remaining) {
    const id = receipt.epicIds[key];
    if (id === undefined) return err(internal('Atomic epic import returned an incomplete receipt'));
    data.markers[key] = id;
  }
  record(idempotencyKey, receipt.revertAuditId);
  return ok(report(plan, false, { recovered, revertAuditId: receipt.revertAuditId }));
};

export const runTodoistImport = async (options: ImportOptions, deps: ImportDeps): Promise<Result<Report, AppError>> => {
  const source = await readSource(options, deps);
  if (!source.ok) return source;
  try {
    const plan = () => importPlan(source.value, deps.receipts.read(), options);
    if (options.dryRun || !options.commit) return ok(report(plan(), true));
    return await deps.receipts.exclusive(() => execute(plan(), deps));
  } catch (error) {
    if (error instanceof UnsafeFileError) return err(validation(`Refusing an unsafe local import file: ${error.message}`));
    if (error instanceof z.ZodError) return err(internal('Invalid Taskoid import receipt or write data; successful operations remain recorded'));
    return err(internal('Could not complete the Todoist import or access its local receipts; do not remove the receipts before retrying'));
  }
};

const filterLine = (filter: Report['translatedFilters'][number]) => [
  `Filter: ${filter.name}`,
  ...filter.panels.map((panel) => `  ${panel.source} → ${panel.tql ?? 'not translated'}`),
  ...filter.warnings.map((warning) => `  Warning: ${warning}`),
].join('\n');

export const renderTodoistImport = (value: Report): string => [
  value.dryRun ? 'Todoist import preview (nothing written)' : 'Todoist import complete',
  Object.entries(value.counts).filter(([key]) => key !== 'skippedExisting').map(([key, count]) => `${key}: ${String(count)}`).join(', '),
  `Already imported: ${Object.entries(value.counts.skippedExisting).map(([key, count]) => `${key}: ${count}`).join(', ')}`,
  ...value.warnings.map((warning) => `Warning: ${warning}`),
  ...value.blockingIssues.map((issue) => `Cannot commit: ${issue}`),
  ...value.updates.map((update) => `Update: ${update.key} (${update.fields.join(', ')})`),
  ...value.recovered.map((key) => `Recovered from Taskoid: ${key}`),
  ...value.deletedInSource.map((key) => `Deleted in Todoist, kept in Taskoid: ${key}`),
  ...value.skippedSharedProjects.map((project) => `Skipped shared project: ${project.name} (${project.id}); use --include-shared to import it`),
  ...value.translatedFilters.map(filterLine),
  ...value.epicProposals.map((proposal) => `Epic: ${proposal.name} [${proposal.startOn ?? '?'} – ${proposal.targetOn ?? '?'}]\n  Tasks: ${proposal.taskKeys.join(', ')}\n  Work logs: ${proposal.workLogKeys.join(', ') || 'none'}`),
  ...(value.revertAuditId === undefined ? [] : [`Epic batch revert audit ID: ${value.revertAuditId}`]),
].join('\n');
