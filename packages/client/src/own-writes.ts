import { type ChangeItem } from '@taskoid/contract';

export const OWN_WRITE_WINDOW_MS = 30_000;
const PUBLIC_ID = /\b[a-z]{2,3}_[0-7][0-9abcdefghjkmnpqrstvwxyz]{25}\b/g;
const READS: ReadonlySet<string> = new Set(['GET', 'HEAD', 'OPTIONS']);

interface Write {
  readonly ids: Set<string>;
  settledAt: number | null;
}

export interface OwnWrites {
  readonly fetch: typeof fetch;
  isOwn(change: ChangeItem, actorId: string | null): boolean;
}

const idsIn = (text: string): string[] => text.match(PUBLIC_ID) ?? [];

const urlOf = (input: RequestInfo | URL): string => (typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);

export const createOwnWrites = (now: () => number, inner: typeof fetch = (input, init) => fetch(input, init)): OwnWrites => {
  const writes = new Set<Write>();
  const prune = (at: number) => {
    for (const write of writes) if (write.settledAt !== null && at - write.settledAt >= OWN_WRITE_WINDOW_MS) writes.delete(write);
  };

  const tracked: typeof fetch = async (input, init) => {
    if (READS.has((init?.method ?? 'GET').toUpperCase())) return inner(input, init);
    prune(now());
    const write: Write = { ids: new Set(idsIn(`${urlOf(input)} ${typeof init?.body === 'string' ? init.body : ''}`)), settledAt: null };
    writes.add(write);
    try {
      const response = await inner(input, init);
      for (const id of idsIn(await response.clone().text().catch(() => ''))) write.ids.add(id);
      return response;
    } finally {
      write.settledAt = now();
    }
  };

  return {
    fetch: tracked,
    isOwn: (change, actorId) => {
      if (actorId === null || change.actorId !== actorId) return false;
      prune(now());
      const ids = [change.entityId, ...change.taskIds];
      // The stream can deliver a create before its response names the new id, so a write still in flight claims it.
      return [...writes].some((write) => write.settledAt === null || ids.some((id) => write.ids.has(id)));
    },
  };
};
