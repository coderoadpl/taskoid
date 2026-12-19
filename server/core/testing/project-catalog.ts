import { catalogSnapshotSchema, taskCascadeSchema } from '../project-catalog.js';
import { appError, encodePublicId, err, ok, type AppError, type Result, type Identity } from '@taskoid/domain';
import type { CatalogDeps, CatalogRow, CatalogSnapshot, ProjectCatalog } from '../project-catalog.js';
import type { AppliedWrite, StoredResponse, WriteRequest, PlannedWrite } from '../write.js';

export const catalogFixture = () => {
  let counter = 0;
  const ids = { nextId: () => `019b0000-0000-7000-8000-${String(++counter).padStart(12, '0')}` };
  const identity: Identity = { userId: 'user', name: 'User', email: 'user@example.test', emailVerified: true, tenantId: 'tenant', tenantSlug: 'tenant', tenantName: 'Tenant', memberId: null, staffRole: 'owner',
    actor: { id: ids.nextId(), tenantId: 'tenant', kind: 'human', displayName: 'User', userId: 'user', agentKind: null, hostLabel: null, color: 'gray', disabledAt: null } };
  const state: CatalogSnapshot = catalogSnapshotSchema.parse({ revision: 0, projects: [], statuses: [], sections: [], workspaceId: ids.nextId(), actors: [{ id: identity.actor?.id, disabledAt: null }] });
  const writes: PlannedWrite<CatalogRow>[] = [];
  let seq = 0n;
  type Linked = { epicId: string | null; epicLinkSeq: string | null; parentId: string | null; deletedAt: string | null };
  const linkSeq = (before: Linked | undefined, next: Omit<Linked, 'epicLinkSeq'>, at: bigint, link?: 'keep' | 'advance') => {
    if (link === 'advance') return String(at);
    if (before === undefined) return next.epicId === null ? null : String(at);
    if (link === 'keep' && before.deletedAt !== null && next.deletedAt === null && before.parentId === next.parentId) return before.epicLinkSeq;
    return before.epicId !== next.epicId || before.parentId !== next.parentId ? String(at) : before.epicLinkSeq;
  };
  const wipCounts = (tenantId: string) => Object.fromEntries(state.statuses.filter((s) => s.tenantId === tenantId && s.deletedAt === null && s.wipLimit !== null)
    .map((s) => [s.id, state.tasks.filter((t) => t.statusId === s.id && t.parentId === null && t.deletedAt === null).length]));
  const liveProjects = (tenantId: string) => state.projects.filter((p) => p.tenantId === tenantId && p.deletedAt === null);
  const children = (tenantId: string, kind: 'status' | 'section') => (kind === 'status' ? state.statuses.map((value) => ({ kind, value })) : state.sections.map((value) => ({ kind, value })))
    .filter((row) => row.value.tenantId === tenantId && row.value.deletedAt === null && liveProjects(tenantId).some((p) => p.id === row.value.projectId));
  const receipts: { tenantId: string; request: WriteRequest; response: StoredResponse }[] = [];
  const receipt = (tenantId: string, request: WriteRequest): Result<AppliedWrite | null, AppError> => {
    const write = !request.dryRun && request.idempotencyKey !== null ? [...writes, ...receipts].find((w) => w.tenantId === tenantId && w.request.idempotencyKey === request.idempotencyKey && w.request.principal === request.principal) : undefined;
    return write ? write.request.requestHash === request.requestHash ? ok({ response: write.response, replayed: true }) : err(appError('idempotency_key_reused', 'Reused key')) : ok(null);
  };
  const catalog: ProjectCatalog = {
    findLabel: async (tenantId, id) => state.labels.find((l) => l.tenantId === tenantId && l.id === id && l.deletedAt === null) ?? null,
    listLabels: async (tenantId, page) => state.labels.filter((l) => l.tenantId === tenantId && l.deletedAt === null)
      .filter((l) => page.after === null || l.createdAt > page.after.createdAt || (l.createdAt === page.after.createdAt && l.id > page.after.id))
      .sort((a, b) => a.createdAt < b.createdAt ? -1 : a.createdAt > b.createdAt ? 1 : a.id < b.id ? -1 : 1).slice(0, page.limit + 1),
    labelNameExists: async (tenantId, name, exceptId, revision) => revision !== state.revision ? null : state.labels.some((l) => l.tenantId === tenantId && l.deletedAt === null && l.id !== exceptId && l.name.toLowerCase() === name.toLowerCase()),
    recordReceipt: async (tenantId, revision, _resultingIds, request, response) => {
      const replay = receipt(tenantId, request);
      if (!replay.ok) return replay;
      if (replay.value) return ok(replay.value);
      if (revision !== state.revision) return err(appError('conflict', 'Stale catalog', { reason: 'workspace_changed' }));
      receipts.push({ tenantId, request, response });
      return ok({ response, replayed: false });
    },
    findProject: async (tenantId, id) => liveProjects(tenantId).find((p) => p.id === id) ?? null,
    listProjects: async (tenantId, page) => liveProjects(tenantId)
      .filter((p) => page.includeArchived || p.archivedAt === null)
      .filter((p) => page.after === null || p.createdAt > page.after.createdAt || (p.createdAt === page.after.createdAt && p.id > page.after.id))
      .sort((a, b) => a.createdAt < b.createdAt ? -1 : a.createdAt > b.createdAt ? 1 : a.id < b.id ? -1 : 1).slice(0, page.limit + 1)
      .map((project) => page.includeOpenTaskCount ? { ...project, openTaskCount: state.tasks.filter((task) =>
        task.tenantId === tenantId && task.projectId === project.id && task.deletedAt === null &&
        task.statusCategory !== 'completed' && task.statusCategory !== 'cancelled').length } : project),
    findChild: async (tenantId, kind, id) => children(tenantId, kind).find((row) => row.value.id === id) ?? null,
    listChildren: async (tenantId, kind, projectId, page) => children(tenantId, kind)
      .filter(({ value }) => value.projectId === projectId && (page.includeArchived || value.archivedAt === null))
      .filter(({ value }) => page.after === null || value.rank > page.after.rank || (value.rank === page.after.rank && value.id > page.after.id))
      .sort((a, b) => a.value.rank < b.value.rank ? -1 : a.value.rank > b.value.rank ? 1 : a.value.id < b.value.id ? -1 : 1).slice(0, page.limit + 1),
    snapshot: async (tenantId, selection) => structuredClone({ ...state, relationEndpoints: state.tasks.filter((task) => task.tenantId === tenantId), epicStates: state.epics.filter((e) => e.tenantId === tenantId && e.deletedAt === null).map((e) => ({ id: e.id, state: e.state, deletedAt: e.deletedAt })), taskTree: state.tasks.filter((t) => t.tenantId === tenantId && t.deletedAt === null), wipCounts: selection?.wipCounts ? wipCounts(tenantId) : {}, externalRefOwners: state.tasks.flatMap((t) => t.externalRefs.map((r) => ({ ...r, taskId: t.id, projectId: t.deletedAt === null ? null : t.projectId }))), cascadeTasks: state.tasks.map((task) => taskCascadeSchema.parse(task)), importedAuditSourceIds: writes.flatMap((write) => write.audit).filter((event) => event.action === 'task.imported_audit' && event.entityId === selection?.importedAudit?.taskId).flatMap((event) => event.changes.flatMap((change) => change.field === 'sourceId' && typeof change.after === 'string' ? [change.after] : [])), projects: state.projects.filter((p) => p.tenantId === tenantId), statuses: state.statuses.filter((p) => p.tenantId === tenantId), sections: state.sections.filter((p) => p.tenantId === tenantId) }),
    replay: async (tenantId, request) => receipt(tenantId, request),
    statusReferences: async (tenantId, statusId) => state.tasks.filter((t) => t.tenantId === tenantId && t.statusId === statusId && t.deletedAt === null).length,
    apply: async (plan, revision) => {
      if (revision !== state.revision) return err(appError('conflict', 'Stale catalog', { reason: 'workspace_changed' }));
      for (const [index, row] of plan.rows.entries()) {
        const at = seq + BigInt(index) + 1n;
        const prior = state.tasks.find((t) => t.id === row.value.id);
        if (row.kind === 'epic') {
          state.epics = [...state.epics.filter((e) => e.id !== row.value.id), row.value];
          if (row.advanceEpicCounter) state.nextEpicNumber = Math.max(state.nextEpicNumber, Number(row.value.ref.slice(2)) + 1);
          const group = row.detachGroup;
          for (const link of row.workLogLinks ?? []) state.workLogs = state.workLogs.map((log) => log.id === link.workLogId && !log.links.some((l) => l.taskId === link.taskId) ? { ...log, links: [...log.links, { taskId: link.taskId, relation: 'supporting' }] } : log);
          for (const link of row.workLogUnlinks ?? []) state.workLogs = state.workLogs.map((log) => log.id === link.workLogId ? { ...log, links: log.links.filter((l) => l.taskId !== link.taskId || l.relation !== 'supporting') } : log);
          if (group) state.epicDetachments.push(...group.taskIds.map((taskId) => ({ groupId: group.groupId, taskId, linkSeq: String(seq + BigInt(plan.rows.findIndex((r) => r.kind !== 'epic' && r.value.id === taskId)) + 1n) })));
        }
        if (row.kind === 'task-cascade') state.tasks = state.tasks.map((task) => task.id === row.value.id ? { ...task, ...row.value, parentId: task.parentId, epicLinkSeq: linkSeq(task, { ...task, epicId: row.value.epicId }, at) } : task);
        if (row.kind === 'task') { state.tasks = [...state.tasks.filter((t) => t.id !== row.value.id), { ...row.value, epicLinkSeq: linkSeq(prior, row.value, at, row.epicLink) }]; state.refNumbers[row.value.projectId] = Math.max(state.refNumbers[row.value.projectId] ?? 1, Number(row.value.ref.split('-')[1]) + 1); }
        if (row.kind === 'task_relation') state.relations = [...state.relations.filter((edge) => edge.id !== row.value.id), ...(row.operation === 'delete' ? [] : [row.value])];
        if (row.kind === 'label') state.labels = [...state.labels.filter((l) => l.id !== row.value.id), row.value];
        if (row.kind === 'project') state.projects = [...state.projects.filter((p) => p.id !== row.value.id), row.value];
        if (row.kind === 'status') state.statuses = [...state.statuses.filter((p) => p.id !== row.value.id), ...(row.operation === 'delete' ? [] : [row.value])];
        if (row.kind === 'section') state.sections = [...state.sections.filter((p) => p.id !== row.value.id), ...(row.operation === 'delete' ? [] : [row.value])];
      }
      state.lastTaskRanks = Object.fromEntries(state.projects.flatMap((p) => {
        const rank = state.tasks.filter((t) => t.projectId === p.id && t.deletedAt === null).map((t) => t.rank).sort().at(-1);
        return rank ? [[p.id, rank]] : [];
      }));
      state.reservedTaskKeys = [...new Set(state.tasks.filter((t) => t.deletedAt === null).map((t) => t.ref.split('-')[0] ?? ''))];
      seq += BigInt(plan.audit.length + Number(plan.primaryAudit !== undefined));
      state.revision++;
      writes.push(plan);
      return ok({ response: plan.response, replayed: false });
    },
  };
  const deps: CatalogDeps = { catalog, ids, clock: { nowIso: () => '2026-11-24T00:00:00.000Z' } };
  const ctx = { identity, tenantCreationMode: 'closed' as const };
  const publicId = (kind: 'prj' | 'sts' | 'sec' | 'tsk' | 'lbl' | 'act' | 'epc' | 'aud' | 'rel' | 'wl', id: string | undefined) => {
    const value = encodePublicId(kind, id);
    if (!value) throw new Error('Missing fixture id');
    return value;
  };
  return { deps, ctx, state, writes, publicId };
};
