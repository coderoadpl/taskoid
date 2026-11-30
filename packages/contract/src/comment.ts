import { z } from 'zod';
import { commentSchema, encodePublicId, type Comment, type newCommentSchema, type editCommentSchema } from '@taskoid/domain';
import { actorIdSchema } from './epic-id.js';
import { pageSchema } from './pagination.js';
import { taskIdSchema } from './task.js';
import { dryRunSchema } from './write.js';

export const commentIdSchema = z.string().regex(/^cmt_[0-7][0-9abcdefghjkmnpqrstvwxyz]{25}$/);
export const commentWireSchema = commentSchema.omit({ tenantId: true }).extend({ id: commentIdSchema, taskId: taskIdSchema, authorActorId: actorIdSchema });
export const commentToWire = (comment: Comment) => commentWireSchema.parse({ ...comment,
  id: encodePublicId('cmt', comment.id), taskId: encodePublicId('tsk', comment.taskId), authorActorId: encodePublicId('act', comment.authorActorId),
});
export const commentsPageSchema = pageSchema(commentWireSchema);
export const commentWriteResultSchema = z.object({ comment: commentWireSchema });
export const commentWriteOutputSchema = z.union([commentWriteResultSchema, dryRunSchema(commentWriteResultSchema)]);
export type CommentCreateInput = z.input<typeof newCommentSchema>;
export type CommentEditInput = z.input<typeof editCommentSchema>;
