import { collectPages, type ApiClient } from '@taskoid/client';
import { auditEventIdSchema, epicBatchInputSchema, epicIdSchema } from '@taskoid/contract';
import {
  appError, decodePublicId, err, internal, ok, planTodoistImport, PUBLIC_ID_PREFIXES, todoistSnapshotSchema, unavailable, validation,
  type AppError, type Result, type TodoistImportOperation, type TodoistImportPlan, type TodoistSnapshot,
} from '@taskoid/domain';
import { z } from 'zod';
import { readRegularFile, UnsafeFileError } from './safe-file.js';
import { fetchTodoistSnapshot, TodoistReadError, todoistConcurrencySchema, todoistTokenSchema } from './todoist-v1-client.js';
import { importDigest, type TodoistImportReceipts, type TodoistReceiptData } from './todoist-import-receipts.js';
import {
  applyTodoistOperation, applyTodoistUpdate, changedFields, dummyId, emptyTodoistLiveState, fieldDigests, reconcileTodoistOperation, reopenStatusFor, validateTodoistWrites,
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
type ImportPlan = TodoistImportPlan & { updates: PlannedUpdate[]; legacyConflicts: string[] };
type Proposal = TodoistImportPlan['epicProposals'][number];

const report = (plan: ImportPlan, dryRun: boolean, extra: { recovered?: string[]; revertAuditId?: string } = {}) => ({
  dryRun, counts: { ...plan.counts, updates: plan.updates.length }, warnings: plan.warnings, blockingIssues: plan.blockingIssues,
  epicProposals: plan.epicProposals, updates: plan.updates.map(({ operation, fields }) => ({ key: operation.key, fields })),
  deletedInSource: plan.deletedInSource, skippedSharedProjects: plan.skippedSharedProjects, translatedFilters: plan.translatedFilters,
  recovered: extra.recovered ?? [], ...(extra.revertAuditId === undefined ? {} : { revertAuditId: extra.revertAuditId }),
});
type Report = ReturnType<typeof report>;

const epicWorkLogLinks = (proposals: readonly Proposal[], resolve: (key: string) => string) => {
  const links = new Map<string, { workLogId: string; taskId: string }>();
  for (const proposal of proposals) {
    const [root] = proposal.rootTaskKeys;
    if (root === undefined) continue;
    for (const log of proposal.workLogKeys) links.set(`${log}\n${root}`, { workLogId: resolve(log), taskId: resolve(root) });
  }
  return [...links.values()];
};

const epicBatch = (proposals: readonly Proposal[], resolve: (key: string) => string) => ({
  proposals: proposals.map((proposal) => ({
    key: proposal.idempotencyKey, projectId: resolve(proposal.projectKey), name: proposal.name,
    startOn: proposal.startOn, targetOn: proposal.targetOn, rootTaskIds: proposal.rootTaskKeys.map(resolve),
  })),
  workLogLinks: epicWorkLogLinks(proposals, resolve),
});

const epicPreflight = (proposals: readonly Proposal[], markers: Readonly<Record<string, string>>) => {
  if (proposals.length === 0) return [];
  const parsed = epicBatchInputSchema.safeParse(epicBatch(proposals, (key) => markers[key] ?? dummyId(key)));
  return parsed.success ? [] : parsed.error.issues.map((issue) => `epic batch (${issue.path.join('.') || 'input'}): ${issue.message}`);
};

interface Source { snapshot: TodoistSnapshot; warnings: string[] }

const updateDigest = (key: string, digests: Readonly<Record<string, string>>) => importDigest(JSON.stringify([key, digests]));

const legacyConflict = (operation: TodoistImportOperation, data: TodoistReceiptData) => {
  const digests = fieldDigests(operation);
  const previous = data.updates[operation.key];
  if (digests === null || previous?.pending !== true || previous.fields !== undefined || previous.digest === updateDigest(operation.key, digests)) return [];
  return [`${operation.key}: an unconfirmed update without a recorded field list changed in Todoist; check the item in Taskoid, then set "pending": false on its entry under "updates" in the import receipts, keeping its "revision", before retrying`];
};

const importPlan = (source: Source, data: TodoistReceiptData, options: ImportOptions): ImportPlan => {
  const plan = planTodoistImport(source.snapshot, {
    markers: new Set(Object.keys(data.markers)), completedAt: new Map(Object.entries(data.completed)), commentTasks: new Map(Object.entries(data.commentTasks)),
  }, {
    proposeEpics: options.proposeEpics, includeShared: options.includeShared,
    ...(options.completedSince === undefined ? {} : { completedSince: options.completedSince }),
  });
  const updates = plan.existing.flatMap((operation): PlannedUpdate[] => {
    const digests = fieldDigests(operation);
    const stored = data.fields[operation.key];
    if (digests === null || stored === undefined) return [];
    const previous = data.updates[operation.key];
    const unconfirmed = previous?.pending === true ? previous.fields ?? [] : [];
    const fields = [...new Set([...changedFields(digests, stored), ...unconfirmed.filter((field) => field in digests)])].sort();
    return fields.length === 0 ? [] : [{ operation, fields, digests }];
  });
  const warnings = [...new Set([...source.warnings, ...plan.warnings])];
  const legacyConflicts = plan.existing.flatMap((operation) => legacyConflict(operation, data));
  return {
    ...plan, updates, warnings, legacyConflicts, counts: { ...plan.counts, warnings: warnings.length },
    blockingIssues: [...legacyConflicts, ...plan.blockingIssues, ...validateTodoistWrites(plan.operations, updates), ...epicPreflight(plan.epicProposals, data.markers)],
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
      token, fetchImpl: deps.fetchImpl, concurrency: options.limitConcurrency ?? 4, includeShared: options.includeShared, onWarning: (message) => { warnings.push(message); },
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

const EPIC_BATCH_PREFIX = 'todoist:v1:epic-batch:';

const track = (data: TodoistReceiptData, operation: TodoistImportOperation): boolean => {
  if (operation.type === 'tasks') {
    const at = operation.workflow === 'done' ? operation.source.completed_at : null;
    if (at === null || at === undefined) {
      if (data.completed[operation.key] === undefined) return false;
      data.completed = Object.fromEntries(Object.entries(data.completed).filter(([key]) => key !== operation.key));
      return true;
    }
    const iso = new Date(at).toISOString();
    if (data.completed[operation.key] === iso) return false;
    data.completed[operation.key] = iso;
    return true;
  }
  if (operation.type !== 'comments' || data.commentTasks[operation.key] === operation.taskKey) return false;
  data.commentTasks[operation.key] = operation.taskKey;
  return true;
};

const withKey = (key: string, error: AppError) => err({ ...error, message: `${key}: ${error.message}` });
const nameKey = (name: string) => name.normalize('NFKC').trim().toLowerCase().replace(/\s+/gu, ' ');

interface ReconciledEpics { matched: Map<string, string>; linked: Set<string> }

const reconcileEpics = async (proposals: readonly Proposal[], resolve: (key: string) => string | undefined, api: ApiClient): Promise<Result<ReconciledEpics, AppError>> => {
  const matched = new Map<string, string>();
  const linked = new Set<string>();
  if (!proposals.some((proposal) => proposal.rootTaskKeys.some((key) => resolve(key) !== undefined))) return ok({ matched, linked });
  const epics = await collectPages((cursor) => api.listEpics({ cursor }));
  if (!epics.ok) return epics;
  const epicOf = new Map<string, string | null>();
  for (const proposal of proposals) {
    const roots: (string | null)[] = [];
    let missing = false;
    for (const key of proposal.rootTaskKeys) {
      const taskId = resolve(key);
      if (taskId === undefined) {
        missing = true;
        continue;
      }
      let epicId = epicOf.get(taskId);
      if (epicId === undefined) {
        const task = await api.getTask(taskId);
        if (!task.ok) return task;
        epicId = task.value.task.epicId ?? null;
        epicOf.set(taskId, epicId);
      }
      roots.push(epicId);
    }
    if (roots.some((epicId) => epicId !== null)) linked.add(proposal.idempotencyKey);
    if (missing) continue;
    const [first] = roots;
    if (first === undefined || first === null || roots.some((epicId) => epicId !== first) || [...matched.values()].includes(first)) continue;
    if (epics.value.items.some((epic) => epic.id === first && nameKey(epic.name) === nameKey(proposal.name))) matched.set(proposal.idempotencyKey, first);
  }
  return ok({ matched, linked });
};

const CATALOG = new Set<TodoistImportOperation['type']>(['projects', 'statuses', 'sections', 'labels']);
const completes = ({ operation, fields }: PlannedUpdate) => operation.type === 'tasks' && operation.workflow === 'done' && fields.includes('statusId');

const taskDepth = (operations: readonly TodoistImportOperation[]) => {
  const parents = new Map<string, string>();
  for (const operation of operations) if (operation.type === 'tasks' && operation.parentKey !== null) parents.set(operation.key, operation.parentKey);
  return (key: string) => {
    const ancestors = new Set<string>();
    for (let parent = parents.get(key); parent !== undefined && !ancestors.has(parent); parent = parents.get(parent)) ancestors.add(parent);
    return ancestors.size;
  };
};
const byDepth = <T extends { operation: TodoistImportOperation }>(items: readonly T[], depth: (key: string) => number) =>
  [...items].sort((a, b) => depth(a.operation.key) - depth(b.operation.key));

const uniqueSet = (values: readonly string[]) => {
  const set = new Set(values);
  return set.size === values.length ? set : undefined;
};
const sameSet = (a: readonly string[], b: readonly string[]) => {
  const left = uniqueSet(a);
  const right = uniqueSet(b);
  return left !== undefined && right !== undefined && left.size === right.size && [...left].every((value) => right.has(value));
};
const createdEpicIds = z.array(epicIdSchema).min(1).refine((ids) => uniqueSet(ids) !== undefined);
const createdEpicMap = z.record(z.string().min(1), epicIdSchema);
interface SettledBatch { auditId: string; epicByProposal: Record<string, string> }
interface Principal { user: { id: string }; actor: { id: string } | null }

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;
const canonicalId = (prefix: 'usr' | 'act', value: string) => {
  const decoded = decodePublicId(prefix, value);
  if (decoded !== null) return decoded;
  if (UUID.test(value)) return value.toLowerCase();
  return value === '' || PUBLIC_ID_PREFIXES.some((other) => other !== prefix && decodePublicId(other, value) !== null) ? undefined : value;
};
const samePrincipal = (prefix: 'usr' | 'act', a: string | null, b: string | null) => {
  if (a === null || b === null) return a === b;
  const left = canonicalId(prefix, a);
  return left !== undefined && left === canonicalId(prefix, b);
};

const batchSettlement = (
  event: { entityId: string; changes: readonly { field: string; after?: unknown }[] }, members: readonly string[] | undefined,
  reconciled: ReadonlyMap<string, string>,
): SettledBatch | undefined => {
  const created = createdEpicIds.safeParse(event.changes.find((change) => change.field === 'epicIds')?.after);
  const auditId = auditEventIdSchema.safeParse(event.entityId);
  if (members === undefined || !created.success || !auditId.success) return undefined;
  const recorded = event.changes.find((change) => change.field === 'epicByProposal');
  const mapped = recorded === undefined
    ? Object.fromEntries(members.flatMap((member) => { const epicId = reconciled.get(member); return epicId === undefined ? [] : [[member, epicId]]; }))
    : createdEpicMap.safeParse(recorded.after).data;
  if (mapped === undefined || !sameSet(Object.values(mapped), created.data) || !sameSet(Object.keys(mapped), members)) return undefined;
  return { auditId: auditId.data, epicByProposal: mapped };
};

const recoverBatchAudits = async (
  pending: readonly string[], membersOf: (key: string) => readonly string[] | undefined, reconciled: ReadonlyMap<string, string>,
  claimed: ReadonlySet<string>, me: Principal, api: ApiClient,
): Promise<Result<Map<string, SettledBatch>, AppError>> => {
  const settled = new Map<string, SettledBatch>();
  const taken = new Set(claimed);
  const events = await collectPages((cursor) => api.listAudit({ cursor }));
  if (!events.ok) return events;
  for (const event of events.value.items) {
    const key = event.idempotencyKey;
    if (event.entityType !== 'epic_batch' || event.action !== 'epic_batch.create' || key === null || !pending.includes(key) || settled.has(key)) continue;
    if (!samePrincipal('usr', event.actorUserId, me.user.id) || !samePrincipal('act', event.actorId, me.actor?.id ?? null)) continue;
    const batch = batchSettlement(event, membersOf(key), reconciled);
    if (batch === undefined) {
      return err(appError('conflict', `${key}: the audit log records this interrupted batch, but its epics cannot be matched one to one to the batch proposals; the batch stays pending`));
    }
    const epicIds = Object.values(batch.epicByProposal);
    if (epicIds.some((epicId) => taken.has(epicId))) {
      return err(appError('conflict', `${key}: an epic recorded for this interrupted batch is already claimed by another import receipt; the batch stays pending`));
    }
    for (const epicId of epicIds) taken.add(epicId);
    settled.set(key, batch);
  }
  return ok(settled);
};

const sameFields = (a: readonly string[], b: readonly string[]) => [...a].sort().join('\n') === [...b].sort().join('\n');
const retainedReceipt = (error: AppError) => error.code === 'conflict' && z.object({ reason: z.literal('idempotency_receipt_retained') }).safeParse(error.details).success;
const without = <T>(values: Readonly<Record<string, T>>, key: string) => Object.fromEntries(Object.entries(values).filter(([entry]) => entry !== key));
const batchKeyOf = (proposals: readonly Proposal[]) => `${EPIC_BATCH_PREFIX}${importDigest(JSON.stringify(proposals.map((proposal) => proposal.idempotencyKey)))}`;

const execute = async (plan: ImportPlan, deps: ImportDeps, proposeEpics: boolean): Promise<Result<Report, AppError>> => {
  if (plan.legacyConflicts.length > 0) return err(appError('conflict', plan.legacyConflicts.join('\n')));
  if (plan.blockingIssues.length > 0) return err(validation('Todoist import has unresolved validation issues; nothing was written', plan.blockingIssues));
  const data = deps.receipts.read();
  const legacyUpdates = new Set(Object.entries(data.updates).flatMap(([key, entry]) => entry.pending && entry.fields === undefined ? [key] : []));
  const now = deps.now ?? (() => new Date());
  let baselined = false;
  for (const operation of plan.existing) {
    const digests = fieldDigests(operation);
    const stored = data.fields[operation.key];
    if (digests !== null && (stored === undefined || Object.keys(digests).some((field) => !(field in stored)))) {
      data.fields[operation.key] = { ...digests, ...stored };
      baselined = true;
    }
    baselined = track(data, operation) || baselined;
  }
  const pendingBatches = () => Object.keys(data.pending).filter((key) => key.startsWith(EPIC_BATCH_PREFIX));
  const pendingBatch = proposeEpics && pendingBatches().length > 0;
  if (plan.operations.length === 0 && plan.epicProposals.length === 0 && plan.updates.length === 0 && !pendingBatch) {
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
    data.pending = without(data.pending, key);
    data.pendingBatches = without(data.pendingBatches, key);
    if (digests) data.fields[key] = digests;
    deps.receipts.save(data);
  };
  const create = async (operation: TodoistImportOperation): Promise<Result<true, AppError>> => {
    const existing = await reconcileTodoistOperation(operation, resolve, reads, live, claimed, data.pending[operation.key] !== undefined);
    if (!existing.ok) return withKey(operation.key, existing.error);
    data.pending[operation.key] = now().toISOString();
    deps.receipts.save(data);
    const result = await applyTodoistOperation(operation, resolve, deps.apiFor, existing.value);
    if (!result.ok) return withKey(operation.key, result.error);
    track(data, operation);
    record(operation.key, result.value, fieldDigests(operation));
    if (existing.value.size > 0) recovered.push(operation.key);
    return ok(true);
  };
  const updateKeys = new Map<string, string>();
  const reopenStatus = async (operation: TodoistImportOperation, part: readonly string[]): Promise<Result<string | undefined, AppError>> => {
    const entry = data.updates[operation.key];
    if (entry?.reopenStatusId !== undefined) return ok(entry.reopenStatusId);
    const status = await reopenStatusFor(operation, part, resolve, reads);
    if (!status.ok || status.value === undefined || entry === undefined) return status;
    data.updates[operation.key] = { ...entry, reopenStatusId: status.value };
    deps.receipts.save(data);
    return status;
  };
  const update = async ({ operation, fields, digests }: PlannedUpdate, part: readonly string[], suffix = ''): Promise<Result<true, AppError>> => {
    let key = updateKeys.get(operation.key);
    if (key === undefined) {
      const digest = updateDigest(operation.key, digests);
      const previous = data.updates[operation.key];
      const kept = previous?.pending === true && previous.digest === digest && (previous.fields === undefined || sameFields(previous.fields, fields)) ? previous : undefined;
      const revision = kept?.revision ?? (previous?.revision ?? 0) + 1;
      data.updates[operation.key] = {
        revision, digest, pending: true, ...(legacyUpdates.has(operation.key) ? {} : { fields }),
        ...(kept?.reopenStatusId === undefined ? {} : { reopenStatusId: kept.reopenStatusId }),
      };
      deps.receipts.save(data);
      key = `todoist:v1:update:${importDigest(JSON.stringify([operation.key, revision, digest]))}`;
      updateKeys.set(operation.key, key);
    }
    if (part.length === 0) return ok(true);
    const reopen = await reopenStatus(operation, part);
    if (!reopen.ok) return withKey(operation.key, reopen.error);
    const result = await applyTodoistUpdate(operation, part, `${key}${suffix}`, resolve, deps.apiFor, reopen.value);
    return result.ok || retainedReceipt(result.error) ? ok(true) : withKey(operation.key, result.error);
  };
  const confirm = ({ operation, digests }: PlannedUpdate) => {
    const entry = data.updates[operation.key];
    if (entry === undefined) return;
    data.fields[operation.key] = digests;
    data.updates[operation.key] = { revision: entry.revision, digest: entry.digest, pending: false };
    track(data, operation);
    deps.receipts.save(data);
  };
  const advance = ({ operation, digests }: PlannedUpdate, part: readonly string[]) => {
    const entry = data.updates[operation.key];
    if (entry === undefined) return;
    data.fields[operation.key] = { ...data.fields[operation.key], ...Object.fromEntries(part.flatMap((field) => digests[field] === undefined ? [] : [[field, digests[field]]])) };
    data.updates[operation.key] = { revision: entry.revision, digest: entry.digest, pending: true, fields: ['statusId'] };
    deps.receipts.save(data);
  };
  const combined = (planned: PlannedUpdate) => completes(planned) && legacyUpdates.has(planned.operation.key);
  const leading = async (planned: PlannedUpdate) => {
    if (combined(planned)) return update(planned, []);
    const part = completes(planned) ? planned.fields.filter((field) => field !== 'statusId') : planned.fields;
    const sent = await update(planned, part);
    if (!sent.ok) return sent;
    if (!completes(planned)) confirm(planned);
    else if (part.length > 0) advance(planned, part);
    return sent;
  };
  const depth = taskDepth([...plan.operations, ...plan.existing]);
  const awaitsCreate = ({ operation }: PlannedUpdate) => operation.type === 'tasks' && operation.parentKey !== null && data.markers[operation.parentKey] === undefined;
  const steps = [
    ...plan.operations.filter((operation) => CATALOG.has(operation.type)).map((operation) => () => create(operation)),
    ...byDepth(plan.updates.filter((planned) => !awaitsCreate(planned)), depth).map((planned) => () => leading(planned)),
    ...byDepth([
      ...plan.operations.flatMap((operation) => operation.type === 'tasks' ? [{ operation, run: () => create(operation) }] : []),
      ...plan.updates.filter(awaitsCreate).map((planned) => ({ operation: planned.operation, run: () => leading(planned) })),
    ], depth).map(({ run }) => run),
    ...plan.operations.filter((operation) => operation.type !== 'tasks' && !CATALOG.has(operation.type)).map((operation) => () => create(operation)),
    ...byDepth(plan.updates.filter(completes), (key) => -depth(key)).map((planned) => async () => {
      const sent = combined(planned) ? await update(planned, planned.fields) : await update(planned, ['statusId'], ':complete');
      if (sent.ok) confirm(planned);
      return sent;
    }),
  ];
  const proposalKeys = plan.epicProposals.map((proposal) => proposal.idempotencyKey);
  const batchKey = batchKeyOf(plan.epicProposals);
  const audited = new Map<string, string>();
  const supersededBy = (key: string) => {
    const seen = new Set<string>();
    const queue = [...(data.pendingBatches[key]?.supersedes ?? [])];
    for (let next = queue.pop(); next !== undefined; next = queue.pop()) {
      if (seen.has(next)) continue;
      seen.add(next);
      queue.push(...(data.pendingBatches[next]?.supersedes ?? []));
    }
    return seen;
  };
  const settleBatch = (key: string, auditId: string, epicByProposal: Readonly<Record<string, string>>) => {
    const retired = supersededBy(key);
    for (const [proposalKey, epicId] of Object.entries(epicByProposal)) {
      data.markers[proposalKey] = epicId;
      claimed.add(epicId);
    }
    for (const superseded of retired) {
      data.pending = without(data.pending, superseded);
      data.pendingBatches = without(data.pendingBatches, superseded);
    }
    record(key, auditId);
    audited.set(key, auditId);
  };
  const commitBatch = async (key: string, proposals: readonly Proposal[]): Promise<Result<string, AppError>> => {
    const input = epicBatchInputSchema.parse(epicBatch(proposals, resolve));
    const batch = await deps.apiFor(key).commitEpicBatch(input);
    if (!batch.ok) return batch;
    if ('dryRun' in batch.value) return err(internal('Atomic epic import returned a preview instead of a receipt'));
    const receipt = batch.value;
    const epicByProposal: Record<string, string> = {};
    for (const { idempotencyKey: proposalKey } of proposals) {
      const id = receipt.epicIds[proposalKey];
      if (id === undefined) return err(internal('Atomic epic import returned an incomplete receipt'));
      epicByProposal[proposalKey] = id;
    }
    settleBatch(key, receipt.revertAuditId, epicByProposal);
    return ok(receipt.revertAuditId);
  };
  const membersOf = (key: string) => data.pendingBatches[key]?.proposals ?? (key === batchKey && proposalKeys.length > 0 ? proposalKeys : undefined);
  const settlePending = async (proposals: readonly Proposal[]): Promise<Result<ReconciledEpics, AppError>> => {
    const reconciled = await reconcileEpics(proposals.filter((proposal) => data.markers[proposal.idempotencyKey] === undefined), (key) => data.markers[key], reads);
    if (!reconciled.ok) return reconciled;
    const { linked } = reconciled.value;
    const unclaimed = new Map([...reconciled.value.matched].filter(([, epicId]) => !claimed.has(epicId)));
    if (pendingBatches().length === 0) return ok({ matched: unclaimed, linked });
    const me = await reads.currentMe();
    if (!me.ok) return me;
    const audits = await recoverBatchAudits(pendingBatches(), membersOf, unclaimed, claimed, me.value, reads);
    if (!audits.ok) return audits;
    for (const [key, batch] of audits.value) {
      if (data.pending[key] === undefined) continue;
      settleBatch(key, batch.auditId, batch.epicByProposal);
      recovered.push(...Object.keys(batch.epicByProposal));
    }
    return ok({ matched: new Map([...unclaimed].filter(([key, epicId]) => data.markers[key] === undefined && !claimed.has(epicId))), linked });
  };
  const guard = (reconciled: ReadonlyMap<string, string>, linked: ReadonlySet<string>): Result<Set<string>, AppError> => {
    const open = new Set(plan.epicProposals.flatMap(({ idempotencyKey }) => data.markers[idempotencyKey] === undefined && !reconciled.has(idempotencyKey) ? [idempotencyKey] : []));
    const unsettled = pendingBatches();
    const blocked = unsettled.find((key) => {
      const members = membersOf(key);
      return members === undefined || members.length === 0 || members.some((member) => !open.has(member) || linked.has(member));
    });
    if (blocked !== undefined) {
      return err(appError('conflict', `${blocked}: the epics of an interrupted batch may exist in Taskoid but the batch is missing from the audit log; the batch stays pending`));
    }
    const tips = unsettled.filter((key) => unsettled.every((other) => other === key || supersededBy(key).has(other)));
    if (unsettled.length > 1 && tips.length !== 1) {
      return err(appError('conflict', `${unsettled.join(', ')}: no single interrupted batch supersedes all the others, so none of them can be retried safely; the batches stay pending`));
    }
    return ok(open);
  };
  let replayFailure: AppError | undefined;
  const replay = async (): Promise<Result<string | undefined, AppError>> => {
    const replaced = supersededBy(batchKey);
    const replayable = pendingBatches().every((other) => other === batchKey || replaced.has(other));
    if (proposalKeys.length === 0 || data.pending[batchKey] === undefined || !replayable) return ok(undefined);
    const replayed = await commitBatch(batchKey, plan.epicProposals);
    if (replayed.ok) {
      recovered.push(...proposalKeys);
      return replayed;
    }
    if (replayed.error.code !== 'conflict' && replayed.error.code !== 'idempotency_key_reused') return replayed;
    replayFailure = replayed.error;
    return ok(undefined);
  };
  if (proposeEpics) {
    if (pendingBatches().length > 0 && steps.length > 0) {
      const settled = await settlePending(plan.epicProposals);
      if (!settled.ok) return settled;
      const checked = guard(settled.value.matched, settled.value.linked);
      if (!checked.ok) return checked;
    } else if (pendingBatches().length === 0 && plan.epicProposals.some((proposal) => data.markers[proposal.idempotencyKey] === undefined)) {
      const readable = await reads.listAudit({ limit: 1 });
      if (!readable.ok) return readable;
    }
  }
  for (const step of steps) {
    const done = await step();
    if (!done.ok) return done;
  }
  if (!proposeEpics) return ok(report(plan, false, { recovered }));
  const replayed = await replay();
  if (!replayed.ok) return replayed;
  if (replayed.value !== undefined && pendingBatches().length === 0) return ok(report(plan, false, { recovered, revertAuditId: replayed.value }));
  const matched = await settlePending(plan.epicProposals);
  if (!matched.ok) return matched;
  const open = guard(matched.value.matched, matched.value.linked);
  if (!open.ok) return open;
  for (const [key, id] of matched.value.matched) { record(key, id); recovered.push(key); }
  const remaining = plan.epicProposals.filter((proposal) => open.value.has(proposal.idempotencyKey));
  const revertAuditId = audited.get(batchKey) ?? [...audited.values()][0];
  if (remaining.length === 0) return ok(report(plan, false, { recovered, ...(revertAuditId === undefined ? {} : { revertAuditId }) }));
  const idempotencyKey = batchKeyOf(remaining);
  if (replayFailure !== undefined && idempotencyKey === batchKey) return err(replayFailure);
  const unsettled = pendingBatches();
  const retry = unsettled.includes(idempotencyKey);
  if (retry && unsettled.some((other) => other !== idempotencyKey && !supersededBy(idempotencyKey).has(other))) {
    return err(appError('conflict', `${idempotencyKey}: this interrupted batch does not supersede every other interrupted batch, so it cannot be retried safely; the batches stay pending`));
  }
  const existing = data.pendingBatches[idempotencyKey];
  const supersedes = retry ? existing?.supersedes ?? [] : [...new Set([...unsettled, ...unsettled.flatMap((key) => data.pendingBatches[key]?.supersedes ?? [])])];
  data.pending[idempotencyKey] = now().toISOString();
  data.pendingBatches[idempotencyKey] = { proposals: existing?.proposals ?? [...open.value], ...(supersedes.length === 0 ? {} : { supersedes }) };
  deps.receipts.save(data);
  const committed = await commitBatch(idempotencyKey, remaining);
  if (!committed.ok) return committed;
  return ok(report(plan, false, { recovered, revertAuditId: committed.value }));
};

export const runTodoistImport = async (options: ImportOptions, deps: ImportDeps): Promise<Result<Report, AppError>> => {
  const source = await readSource(options, deps);
  if (!source.ok) return source;
  try {
    const plan = () => importPlan(source.value, deps.receipts.read(), options);
    if (options.dryRun || !options.commit) return ok(report(plan(), true));
    return await deps.receipts.exclusive(() => execute(plan(), deps, options.proposeEpics));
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
