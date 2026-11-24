import { appError, decodePublicId, err, ok, validation } from '@taskoid/domain';
import { projectChildrenQuerySchema, encodeRankCursor, decodeRankCursor } from '@taskoid/contract';
import { authorizeTenant } from '../authorize.js';
import type { Ctx } from '../context.js';
import { catalogWire, type CatalogDeps, type CatalogRow } from '../project-catalog.js';

export const listProjectChildren = async (ctx: Ctx, kind: 'status' | 'section', input: unknown, deps: CatalogDeps) => {
  const scope = authorizeTenant(ctx, kind === 'status' ? 'status:read' : 'section:read');
  if (!scope.ok) return scope;
  const query = projectChildrenQuerySchema.safeParse(input);
  if (!query.success) return err(validation('Invalid project collection query'));
  const projectId = decodePublicId('prj', query.data.projectId);
  const snapshot = await deps.catalog.snapshot(scope.value);
  if (!snapshot.projects.some((p) => p.id === projectId && p.deletedAt === null)) return err(appError('not_found', 'Project not found'));
  const rows = kind === 'status' ? snapshot.statuses.map((value) => ({ kind, value })) : snapshot.sections.map((value) => ({ kind, value }));
  const after = query.data.cursor === undefined ? null : decodeRankCursor(query.data.cursor);
  if (query.data.cursor !== undefined && after === null) return err(validation('Invalid rank cursor'));
  const limit = query.data.limit ?? 50;
  const filtered = rows.filter((row) => row.value.projectId === projectId && row.value.deletedAt === null && (query.data.includeArchived === 'true' || row.value.archivedAt === null))
    .filter((row) => after === null || row.value.rank > after.rank || (row.value.rank === after.rank && row.value.id > after.id))
    .sort((a, b) => a.value.rank < b.value.rank ? -1 : a.value.rank > b.value.rank ? 1 : a.value.id < b.value.id ? -1 : 1);
  const items = filtered.slice(0, limit);
  const last = items.at(-1);
  return ok({ items: items.map(catalogWire), nextCursor: filtered.length > items.length && last ? encodeRankCursor(last.value.rank, last.value.id) : null });
};
export const getProjectChild = async (ctx: Ctx, kind: 'status' | 'section', id: string, deps: CatalogDeps) => {
  const scope = authorizeTenant(ctx, kind === 'status' ? 'status:read' : 'section:read');
  if (!scope.ok) return scope;
  const uuid = decodePublicId(kind === 'status' ? 'sts' : 'sec', id);
  if (!uuid) return err(validation('Invalid item id'));
  const snapshot = await deps.catalog.snapshot(scope.value);
  const row: CatalogRow | undefined = kind === 'status'
    ? snapshot.statuses.filter((value) => value.id === uuid && value.deletedAt === null).map((value) => ({ kind, value })).at(0)
    : snapshot.sections.filter((value) => value.id === uuid && value.deletedAt === null).map((value) => ({ kind, value })).at(0);
  if (!row || !snapshot.projects.some((p) => p.id === row.value.projectId && p.deletedAt === null)) return err(appError('not_found', 'Item not found'));
  return ok(catalogWire(row));
};
