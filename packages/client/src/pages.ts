import { ok, type AppError, type Result } from '@taskoid/domain';

export interface CursorPage<T> {
  items: T[];
  nextCursor: string | null;
}

export const collectPages = async <T>(
  fetchPage: (cursor: string | undefined) => Promise<Result<CursorPage<T>, AppError>>,
): Promise<Result<CursorPage<T>, AppError>> => {
  const items: T[] = [];
  let cursor: string | undefined;
  for (;;) {
    const page = await fetchPage(cursor);
    if (!page.ok) return page;
    items.push(...page.value.items);
    if (page.value.nextCursor === null) return ok({ items, nextCursor: null });
    cursor = page.value.nextCursor;
  }
};
