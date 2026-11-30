import { encodePublicId, err, ok, validation } from '@taskoid/domain';
import { encodeCursor, pageQuerySchema, trashItemSchema, trashQuerySchema } from '@taskoid/contract';
import { authorizeTenant, commentReadProjectIds } from '../authorize.js';
import type { Ctx } from '../context.js';
import type { TrashItem, TrashRepository } from '../ports.js';

const PREFIX = { task: 'tsk', project: 'prj', label: 'lbl', epic: 'epc', comment: 'cmt' } as const;
const trashToWire = (item: TrashItem) => trashItemSchema.parse({ ...item, id: encodePublicId(PREFIX[item.entityType], item.id),
  projectId: item.projectId === null ? null : encodePublicId('prj', item.projectId),
  deletedByActorId: item.deletedByActorId === null ? null : encodePublicId('act', item.deletedByActorId) });

export const listTrash = async (ctx: Ctx, input: unknown, deps: { trash: TrashRepository }) => {
  const scope = authorizeTenant(ctx, 'trash:read');
  if (!scope.ok) return scope;
  const query = trashQuerySchema.safeParse(input);
  const page = pageQuerySchema.safeParse(input);
  if (!query.success || !page.success) return err(validation('Invalid trash query'));
  const after = page.data.after === null ? null : { deletedAt: page.data.after.createdAt, id: page.data.after.id };
  const commentProjectIds = commentReadProjectIds(ctx);
  const rows = await deps.trash.list(scope.value, { after, limit: page.data.limit + 1, entityType: query.data.entityType,
    ...(commentProjectIds === undefined ? {} : { commentProjectIds }) });
  const items = rows.slice(0, page.data.limit);
  const last = items.at(-1);
  return ok({ items: items.map(trashToWire), nextCursor: rows.length > items.length && last ? encodeCursor({ createdAt: last.deletedAt, id: last.id }) : null });
};
