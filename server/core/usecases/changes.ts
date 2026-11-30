import { appError, err, forbidden, ok, type AppError, type Capability, type Result } from '@taskoid/domain';
import { authorizeTenant, mayOnProject, mayOnUnresolvedProject } from '../authorize.js';
import type { Ctx } from '../context.js';
import type { ChangeFeed, ChangeRecord } from '../ports.js';

export interface ChangeView extends Omit<ChangeRecord, 'projectIds' | 'projectMatch' | 'requestId'> {
  projectId: string | null;
  requestId: string | null;
}

export interface ChangePage {
  items: ChangeView[];
  nextSeq: string;
  hasMore: boolean;
}

const PROJECT_READS: Readonly<Record<string, readonly Capability[]>> = {
  task: ['task:read'],
  task_relation: ['task:read'],
  comment: ['task:read', 'comment:read'],
  project: ['project:read'],
  status: ['status:read'],
  section: ['section:read'],
};

const viewFor = (ctx: Ctx) => ({ projectIds, projectMatch, requestId, ...record }: ChangeRecord): ChangeView[] => {
  const change = { ...record, requestId: record.actorId !== null && record.actorId === ctx.identity.actor?.id ? requestId : null };
  const reads = PROJECT_READS[change.entityType];
  if (reads === undefined) return [{ ...change, projectId: projectIds[0] ?? null }];
  if (projectIds.length === 0) return reads.every((capability) => mayOnUnresolvedProject(ctx, capability)) ? [{ ...change, projectId: null }] : [];
  const readable = (projectId: string) => reads.every((capability) => mayOnProject(ctx, capability, projectId));
  if (projectMatch === 'all' && !projectIds.every(readable)) return [];
  const shown = projectIds.find(readable);
  return shown === undefined ? [] : [{ ...change, projectId: shown }];
};

export const listChanges = async (
  ctx: Ctx, since: string | undefined, limit: number, deps: { changes: ChangeFeed },
): Promise<Result<ChangePage, AppError>> => {
  const scope = authorizeTenant(ctx, 'change:read');
  if (!scope.ok) return scope;
  if (ctx.identity.scopes?.includes('changes:read') === false) return err(forbidden('The token cannot read the change feed'));
  const head = await deps.changes.head(scope.value);
  if (since === undefined) return ok({ items: [], nextSeq: head, hasMore: false });
  if (BigInt(since) > BigInt(head)) return err(appError('cursor_expired', 'The cursor is ahead of this workspace; start again without since', { nextSeq: head }));
  const rows = await deps.changes.list(scope.value, since, limit + 1);
  const page = rows.slice(0, limit);
  return ok({ items: page.flatMap(viewFor(ctx)), nextSeq: page.at(-1)?.seq ?? since, hasMore: rows.length > limit });
};
