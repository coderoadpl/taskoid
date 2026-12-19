import { appError, decodePublicId, err, ok, validation } from '@taskoid/domain';
import { projectIdInputSchema, projectChildrenQuerySchema, encodeRankCursor, decodeRankCursor } from '@taskoid/contract';
import { authorizeTenant, reachesProject } from '../authorize.js';
import type { Ctx } from '../context.js';
import { catalogWire, type CatalogDeps } from '../project-catalog.js';

export const listProjectChildren = async (ctx: Ctx, kind: 'status' | 'section', input: unknown, deps: CatalogDeps) => {
  const scope = authorizeTenant(ctx, kind === 'status' ? 'status:read' : 'section:read');
  if (!scope.ok) return scope;
  const query = projectChildrenQuerySchema.safeParse(input);
  if (!query.success) return err(validation('Invalid project collection query'));
  const projectId = projectIdInputSchema.parse(query.data.projectId);
  const after = query.data.cursor === undefined ? null : decodeRankCursor(query.data.cursor);
  if (query.data.cursor !== undefined && after === null) return err(validation('Invalid rank cursor'));
  const limit = query.data.limit ?? 50;
  if (!reachesProject(ctx, projectId) || !await deps.catalog.findProject(scope.value, projectId)) return err(appError('not_found', 'Project not found'));
  const filtered = await deps.catalog.listChildren(scope.value, kind, projectId, { after, limit, includeArchived: query.data.includeArchived === 'true' });
  const items = filtered.slice(0, limit);
  const last = items.at(-1);
  return ok({ items: items.map(catalogWire), nextCursor: filtered.length > items.length && last ? encodeRankCursor(last.value.rank, last.value.id) : null });
};
export const getProjectChild = async (ctx: Ctx, kind: 'status' | 'section', id: string, deps: CatalogDeps) => {
  const scope = authorizeTenant(ctx, kind === 'status' ? 'status:read' : 'section:read');
  if (!scope.ok) return scope;
  const uuid = decodePublicId(kind === 'status' ? 'sts' : 'sec', id);
  if (!uuid) return err(validation('Invalid item id'));
  const row = await deps.catalog.findChild(scope.value, kind, uuid);
  if (!row || !reachesProject(ctx, row.value.projectId)) return err(appError('not_found', 'Item not found'));
  return ok(catalogWire(row));
};
