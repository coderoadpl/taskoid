import { readFile } from 'node:fs/promises';
import type { ApiClient } from '@taskoid/client';
import { auditEventIdSchema, epicIdSchema } from '@taskoid/contract';
import {
  appError, err, internal, ok, planTodoistImport, todoistSnapshotSchema, unavailable, validation,
  type AppError, type Result, type TodoistImportPlan,
} from '@taskoid/domain';
import { z } from 'zod';
import { fetchTodoistSnapshot, TodoistReadError, todoistConcurrencySchema, todoistTokenSchema } from './todoist-v1-client.js';
import { importDigest, type TodoistImportReceipts } from './todoist-import-receipts.js';
import { applyTodoistOperation, validateTodoistWrites } from './todoist-import-writes.js';

export const todoistImportOptionsSchema = z.object({
  fixture: z.string().min(1).optional(), tokenFile: z.string().min(1).optional(),
  commit: z.boolean().default(false), proposeEpics: z.boolean().default(false),
  limitConcurrency: z.string().regex(/^\d+$/u).transform(Number).pipe(todoistConcurrencySchema).optional(),
}).superRefine(({ fixture, tokenFile }, ctx) => {
  if ((fixture === undefined) === (tokenFile === undefined)) {
    ctx.addIssue({ code: 'custom', message: 'Supply exactly one of --fixture or --token-file' });
  }
});
type ImportOptions = z.output<typeof todoistImportOptionsSchema> & { dryRun: boolean };

type BatchReceipt = z.output<typeof batchReceiptSchema>;
const batchReceiptSchema = z.strictObject({ epicIds: z.record(z.string(), epicIdSchema), revertAuditId: auditEventIdSchema });
interface EpicBatch {
  idempotencyKey: string;
  proposals: {
    key: string; projectId: string; name: string; startOn: string | null; targetOn: string | null;
    rootTaskIds: string[]; taskIds: string[]; workLogIds: string[];
  }[];
}

interface ImportDeps {
  apiFor: (key: string) => ApiClient;
  fetchImpl: typeof fetch;
  receipts: TodoistImportReceipts;
  readText?: (path: string) => Promise<string>;
  commitEpicBatch?: (batch: EpicBatch) => Promise<Result<BatchReceipt, AppError>>;
}

const report = (plan: TodoistImportPlan, dryRun: boolean, epicCommitSupported: boolean, revertAuditId?: string) => ({
  dryRun, counts: plan.counts, warnings: plan.warnings, blockingIssues: plan.blockingIssues, epicProposals: plan.epicProposals,
  epicCommitSupported, ...(revertAuditId === undefined ? {} : { revertAuditId }),
});

type Report = ReturnType<typeof report>;
const importPlan = (snapshot: Parameters<typeof planTodoistImport>[0], markers: Record<string, string>, proposeEpics: boolean) => {
  const plan = planTodoistImport(snapshot, { markers: new Set(Object.keys(markers)) }, proposeEpics);
  return { ...plan, blockingIssues: [...plan.blockingIssues, ...validateTodoistWrites(plan.operations)] };
};

const readSource = async (options: ImportOptions, deps: ImportDeps) => {
  const readText = deps.readText ?? ((path) => readFile(path, 'utf8'));
  if (options.fixture !== undefined) {
    let raw: unknown;
    try { raw = JSON.parse(await readText(options.fixture)); } catch { return err(validation('Cannot read the Todoist fixture as JSON')); }
    const parsed = todoistSnapshotSchema.safeParse(raw);
    return parsed.success ? ok(parsed.data) : err(validation('Invalid Todoist fixture', parsed.error.issues.map(({ path, message }) => ({ path, message }))));
  }
  if (options.tokenFile === undefined) return err(validation('Supply --fixture or --token-file'));
  let token: string;
  try { token = (await readText(options.tokenFile)).trim(); } catch { return err(validation('Cannot read the Todoist token file')); }
  if (!todoistTokenSchema.safeParse(token).success) return err(validation('The Todoist token file has an invalid format'));
  try {
    return ok(await fetchTodoistSnapshot({ token, fetchImpl: deps.fetchImpl, concurrency: options.limitConcurrency ?? 4 }));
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

const execute = async (plan: TodoistImportPlan, deps: ImportDeps): Promise<Result<Report, AppError>> => {
  if (plan.blockingIssues.length > 0) return err(validation('Todoist import has unresolved validation issues; nothing was written', plan.blockingIssues));
  if (plan.epicProposals.length > 0 && !deps.commitEpicBatch) {
    return err(unavailable('Taskoid has no atomic and revertible epic import API. Preview with --dry-run or commit without --propose-epics. Nothing was written.'));
  }
  const data = deps.receipts.read();
  if (plan.operations.length === 0 && plan.epicProposals.length === 0) return ok(report(plan, false, deps.commitEpicBatch !== undefined));
  const workspace = await deps.apiFor('todoist:v1:workspace').workspace();
  if (!workspace.ok) return workspace;
  if (data.workspaceId !== null && data.workspaceId !== workspace.value.id) {
    return err(appError('conflict', 'Todoist import receipts belong to a different Taskoid workspace; nothing was written'));
  }
  data.workspaceId = workspace.value.id;
  const resolve = (key: string) => receiptId(data.markers, key);
  for (const operation of plan.operations) {
    const result = await applyTodoistOperation(operation, resolve, deps.apiFor);
    if (!result.ok) return err({ ...result.error, message: `${operation.key}: ${result.error.message}` });
    data.markers[operation.key] = result.value;
    deps.receipts.save(data);
  }
  if (plan.epicProposals.length === 0 || !deps.commitEpicBatch) return ok(report(plan, false, deps.commitEpicBatch !== undefined));
  const idempotencyKey = `todoist:v1:epic-batch:${importDigest(JSON.stringify(plan.epicProposals.map((proposal) => proposal.idempotencyKey)))}`;
  const batch = await deps.commitEpicBatch({
    idempotencyKey,
    proposals: plan.epicProposals.map((proposal) => ({
      key: proposal.idempotencyKey, projectId: resolve(proposal.projectKey), name: proposal.name,
      startOn: proposal.startOn, targetOn: proposal.targetOn, rootTaskIds: proposal.rootTaskKeys.map(resolve),
      taskIds: proposal.taskKeys.map(resolve), workLogIds: proposal.workLogKeys.map(resolve),
    })),
  });
  if (!batch.ok) return batch;
  const receipt = batchReceiptSchema.parse(batch.value);
  const epicIds = plan.epicProposals.map(({ idempotencyKey }) => [idempotencyKey, receipt.epicIds[idempotencyKey]] as const);
  for (const [key, id] of epicIds) {
    if (id === undefined) return err(internal('Atomic epic import returned an incomplete receipt'));
    data.markers[key] = id;
  }
  data.markers[idempotencyKey] = receipt.revertAuditId;
  deps.receipts.save(data);
  return ok(report(plan, false, true, receipt.revertAuditId));
};

export const runTodoistImport = async (options: ImportOptions, deps: ImportDeps): Promise<Result<Report, AppError>> => {
  const source = await readSource(options, deps);
  if (!source.ok) return source;
  const plan = () => importPlan(source.value, deps.receipts.read().markers, options.proposeEpics);
  try {
    if (options.dryRun || !options.commit) return ok(report(plan(), true, deps.commitEpicBatch !== undefined));
    return await deps.receipts.exclusive(() => execute(plan(), deps));
  } catch (error) {
    if (error instanceof z.ZodError) return err(internal('Invalid Taskoid import receipt or write data; successful operations remain recorded'));
    return err(internal('Could not complete the Todoist import or access its local receipts; do not remove the receipts before retrying'));
  }
};

export const renderTodoistImport = (value: Report): string => [
  value.dryRun ? 'Todoist import preview (nothing written)' : 'Todoist import complete',
  Object.entries(value.counts).filter(([key]) => key !== 'skippedExisting').map(([key, count]) => `${key}: ${String(count)}`).join(', '),
  `Already imported: ${Object.entries(value.counts.skippedExisting).map(([key, count]) => `${key}: ${count}`).join(', ')}`,
  ...value.warnings.map((warning) => `Warning: ${warning}`),
  ...value.blockingIssues.map((issue) => `Cannot commit: ${issue}`),
  ...value.epicProposals.map((proposal) => `Epic: ${proposal.name} [${proposal.startOn ?? '?'} – ${proposal.targetOn ?? '?'}]\n  Tasks: ${proposal.taskKeys.join(', ')}\n  Work logs: ${proposal.workLogKeys.join(', ') || 'none'}`),
  ...(value.epicProposals.length > 0 && !value.epicCommitSupported ? ['Epic proposals are preview-only until an atomic and revertible Taskoid write is available.'] : []),
  ...(value.revertAuditId === undefined ? [] : [`Epic batch revert audit ID: ${value.revertAuditId}`]),
].join('\n');
