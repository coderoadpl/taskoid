import { describe, expect, it, vi } from 'vitest';

import { appError, err, ok } from '@taskoid/domain';

import { collectPages } from './pages.js';

describe('collectPages', () => {
  it('follows nextCursor across pages until it is null', async () => {
    const fetchPage = vi.fn(async (cursor: string | undefined) => {
      if (cursor === undefined) return ok({ items: [1, 2], nextCursor: 'c1' });
      if (cursor === 'c1') return ok({ items: [3, 4], nextCursor: 'c2' });
      return ok({ items: [5], nextCursor: null });
    });
    expect(await collectPages(fetchPage)).toEqual(ok({ items: [1, 2, 3, 4, 5], nextCursor: null }));
    expect(fetchPage.mock.calls).toEqual([[undefined], ['c1'], ['c2']]);
  });

  it('stops after the page budget and hands back the cursor it stopped at', async () => {
    const fetchPage = vi.fn(async (cursor: string | undefined) => ok({ items: [cursor ?? 'c0'], nextCursor: `c${String(fetchPage.mock.calls.length)}` }));
    expect(await collectPages(fetchPage, 2)).toEqual(ok({ items: ['c0', 'c1'], nextCursor: 'c2' }));
    expect(fetchPage.mock.calls).toEqual([[undefined], ['c1']]);
  });

  it('stops at the first failed page and returns its error', async () => {
    const failure = err(appError('forbidden', 'Task access denied'));
    const fetchPage = vi.fn(async (cursor: string | undefined) =>
      cursor === undefined ? ok({ items: [1], nextCursor: 'c1' }) : failure,
    );
    expect(await collectPages(fetchPage)).toEqual(failure);
    expect(fetchPage).toHaveBeenCalledTimes(2);
  });
});
