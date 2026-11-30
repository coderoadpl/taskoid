import { type ChangeItem } from '@taskoid/contract';

export const OWN_WRITE_WINDOW_MS = 5 * 60_000;
export const OWN_WRITE_SETTLE_MS = 500;
const READS: ReadonlySet<string> = new Set(['GET', 'HEAD', 'OPTIONS']);

export interface OwnWrites {
  readonly fetch: typeof fetch;
  isOwn(change: ChangeItem): Promise<boolean>;
}

export const createOwnWrites = (now: () => number, inner: typeof fetch = (input, init) => fetch(input, init)): OwnWrites => {
  const answered = new Map<string, number>();
  const inFlight = new Set<Promise<unknown>>();
  const prune = (at: number) => {
    for (const [requestId, settledAt] of answered) if (at - settledAt >= OWN_WRITE_WINDOW_MS) answered.delete(requestId);
  };

  const tracked: typeof fetch = async (input, init) => {
    if (READS.has((init?.method ?? 'GET').toUpperCase())) return inner(input, init);
    const request = inner(input, init).then((response) => {
      const requestId = response.headers.get('x-request-id');
      if (requestId !== null) answered.set(requestId, now());
      return response;
    });
    const settled = request.catch(() => undefined);
    inFlight.add(settled);
    void settled.then(() => inFlight.delete(settled));
    return request;
  };

  const settleInFlight = () => new Promise<void>((resolve) => {
    const giveUp = setTimeout(resolve, OWN_WRITE_SETTLE_MS);
    void Promise.all([...inFlight]).then(() => {
      clearTimeout(giveUp);
      resolve();
    });
  });

  const knows = (requestId: string) => {
    prune(now());
    return answered.has(requestId);
  };

  return {
    fetch: tracked,
    isOwn: async (change) => {
      const { requestId } = change;
      if (requestId === null) return false;
      // The stream can deliver a change before the write's response names its request id, so wait briefly for the writes already in flight; a stalled one must not hold back a remote change.
      if (!knows(requestId)) await settleInFlight();
      return knows(requestId);
    },
  };
};
