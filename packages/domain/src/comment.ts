import { z } from 'zod';

const publicCommentKindSchema = z.enum(['note', 'question', 'answer']);
const commentBodySchema = z.string().min(1).regex(/^[^\u0000\uD800-\uDFFF]*$/u)
  .refine((body) => body.length <= 15_000 || [...body].length <= 15_000, 'Comment body must have at most 15,000 characters')
  .meta({ maxLength: 15_000 });

export const commentSchema = z.object({
  id: z.uuid(),
  tenantId: z.string(),
  taskId: z.uuid(),
  kind: publicCommentKindSchema.or(z.literal('system')),
  body: commentBodySchema,
  authorActorId: z.uuid(),
  createdAt: z.iso.datetime(),
  editedAt: z.iso.datetime().nullable(),
  deletedAt: z.iso.datetime().nullable(),
  version: z.number().int().positive(),
});
export type Comment = z.infer<typeof commentSchema>;

export const newCommentSchema = z.strictObject({ kind: publicCommentKindSchema.default('note'), body: commentBodySchema });
export const editCommentSchema = z.strictObject({ body: commentBodySchema });
