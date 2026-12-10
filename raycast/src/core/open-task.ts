import { collectPages, type ApiClient } from '@taskoid/client';
import { PAGE_LIMIT_MAX } from '@taskoid/contract';
import { requireValue } from './client.js';
import { taskLink } from './links.js';

export const loadOpenTasks = async (client: Pick<ApiClient, 'listTasks'>, signal?: AbortSignal) => {
  const cursors = new Set<string>();
  const { items } = requireValue(await collectPages((cursor) => {
    signal?.throwIfAborted();
    if (cursor !== undefined) {
      if (cursors.has(cursor)) throw new Error('Taskoid returned a repeated task page cursor.');
      cursors.add(cursor);
    }
    return client.listTasks({ open: 'true', limit: PAGE_LIMIT_MAX, cursor }, signal);
  }));
  signal?.throwIfAborted();
  const rows = new Map<string, { id: string; title: string; ref: string; keywords: string[]; url: string }>();
  for (const { id, title, ref, priority } of items) {
    if (!rows.has(id)) rows.set(id, { id, title, ref, keywords: [ref, ref.split('-')[0] ?? ref, `p${String(priority)}`], url: taskLink(id) });
  }
  return [...rows.values()];
};
