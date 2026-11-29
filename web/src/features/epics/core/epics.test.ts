import { describe, expect, it } from 'vitest';

import { createEpicsCore, UNDO_WINDOW_MS, type EpicsGateway, type GatewayResult } from './index.js';

const gateway = (results: GatewayResult[]) => {
  const calls: string[] = [];
  const fake: EpicsGateway = {
    restoreEpic: (input) => {
      calls.push(input.id);
      return Promise.resolve(results.shift() ?? { ok: true });
    },
  };
  return { calls, fake };
};

const flush = (): Promise<void> => new Promise<void>((resolve) => setTimeout(resolve, 0));

const coreWith = (results: GatewayResult[] = []) => {
  const { calls, fake } = gateway(results);
  const invalidates = () => [{ queryKey: ['epics'] }];
  return { calls, invalidates, core: createEpicsCore({ gateway: fake, descriptors: { invalidates } }) };
};

describe('epics island core', () => {
  it('threads the injected invalidation descriptor through its selectors', () => {
    const { core, invalidates } = coreWith();
    expect(core.epicsSelectors.invalidates).toBe(invalidates);
  });

  it('offers Undo for the rest of the window after a delete, then stops offering it', () => {
    const { core } = coreWith();
    core.send({ type: 'epicRemoveSucceeded', id: 'epc_1', name: 'Launch', at: 1_000 });

    expect(core.epicsSelectors.undoOffer(4_000)).toEqual({ id: 'epc_1', name: 'Launch', remainingMs: UNDO_WINDOW_MS - 3_000, restoring: false, failure: null });
    expect(core.epicsSelectors.undoOffer(1_000 + UNDO_WINDOW_MS)).toBeNull();
  });

  it('restores through the gateway, clears the offer and bumps the committed revision', async () => {
    const { core, calls } = coreWith([{ ok: true }]);
    core.send({ type: 'epicRemoveSucceeded', id: 'epc_1', name: 'Launch', at: 0 });
    core.send({ type: 'undoRequested' });
    core.send({ type: 'undoRequested' });

    expect(core.epicsSelectors.undoOffer(UNDO_WINDOW_MS * 2)).toMatchObject({ restoring: true, remainingMs: null });
    await flush();
    expect(calls).toEqual(['epc_1']);
    expect(core.epicsSelectors.undoOffer(0)).toBeNull();
    expect(core.epicsSelectors.snapshot().committedRev).toBe(1);
  });

  it('keeps a failed restore on offer past the window until it is closed', async () => {
    const error = new Error('conflict');
    const { core } = coreWith([{ ok: false, error }]);
    core.send({ type: 'epicRemoveSucceeded', id: 'epc_1', name: 'Launch', at: 0 });
    core.send({ type: 'undoRequested' });
    await flush();

    expect(core.epicsSelectors.undoOffer(UNDO_WINDOW_MS * 3)).toEqual({ id: 'epc_1', name: 'Launch', remainingMs: null, restoring: false, failure: { error } });
    expect(core.epicsSelectors.snapshot().committedRev).toBe(0);
    core.send({ type: 'undoClosed' });
    expect(core.epicsSelectors.undoOffer(0)).toBeNull();
  });

  it('ignores an Undo with nothing deleted', async () => {
    const { core, calls } = coreWith();
    core.send({ type: 'undoRequested' });
    await flush();
    expect(calls).toEqual([]);
  });
});
