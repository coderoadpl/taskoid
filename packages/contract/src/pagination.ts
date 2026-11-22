import { z } from 'zod';

import { pageKeySchema, type PageKey, type PageRequest } from '@taskoid/domain';

export const PAGE_LIMIT_DEFAULT = 50;
export const PAGE_LIMIT_MAX = 200;

const toBase64Url = (text: string): string =>
  btoa(text).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');

const fromBase64Url = (token: string): string =>
  atob(token.replaceAll('-', '+').replaceAll('_', '/'));

const cursorPayloadSchema = z.tuple([z.string(), z.string()]);

export const encodeCursor = (key: PageKey): string => toBase64Url(JSON.stringify([key.createdAt, key.id]));

export const decodeCursor = (cursor: string): PageKey | null => {
  let payload: unknown;
  try {
    payload = JSON.parse(fromBase64Url(cursor));
  } catch {
    return null;
  }
  const tuple = cursorPayloadSchema.safeParse(payload);
  if (!tuple.success) return null;
  const key = pageKeySchema.safeParse({ createdAt: tuple.data[0], id: tuple.data[1] });
  return key.success ? key.data : null;
};

const limitSchema = z.coerce.number().int().min(1).max(PAGE_LIMIT_MAX);

export const pageQueryInputSchema = z.object({
  cursor: z.string().min(1).optional(),
  limit: limitSchema.optional(),
});

export type PageQuery = z.output<typeof pageQueryInputSchema>;

export const pageQuerySchema = z
  .object({
    cursor: z
      .string()
      .optional()
      .transform((cursor, ctx) => {
        if (cursor === undefined) return null;
        const key = decodeCursor(cursor);
        if (key === null) {
          ctx.addIssue({ code: 'custom', message: 'Invalid cursor' });
          return z.NEVER;
        }
        return key;
      }),
    limit: limitSchema.default(PAGE_LIMIT_DEFAULT),
  })
  .transform(({ cursor, limit }): PageRequest => ({ after: cursor, limit }));

export const pageSchema = <T extends z.ZodTypeAny>(item: T) =>
  z.object({
    items: z.array(item),
    nextCursor: z.string().min(1).nullable(),
  });

export const pageQueryString = (query: PageQuery): string => {
  const params = new URLSearchParams();
  if (query.cursor !== undefined) params.set('cursor', query.cursor);
  if (query.limit !== undefined) params.set('limit', String(query.limit));
  const encoded = params.toString();
  return encoded === '' ? '' : `?${encoded}`;
};
