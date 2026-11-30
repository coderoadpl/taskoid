import { ok, type AppError, type Result } from '@taskoid/domain';

export interface CursorPage<T> {
  items: T[];
  nextCursor: string | null;
}

export const collectPages = async <T>(
  fetchPage: (cursor: string | undefined) => Promise<Result<CursorPage<T>, AppError>>,
  maxPages = Number.POSITIVE_INFINITY,
): Promise<Result<CursorPage<T>, AppError>> => {
  const items: T[] = [];
  let cursor: string | undefined;
  for (let read = 1; ; read += 1) {
    const page = await fetchPage(cursor);
    if (!page.ok) return page;
    items.push(...page.value.items);
    if (page.value.nextCursor === null || read >= maxPages) return ok({ items, nextCursor: page.value.nextCursor });
    cursor = page.value.nextCursor;
  }
};
