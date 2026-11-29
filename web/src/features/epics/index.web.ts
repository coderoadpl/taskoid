import { actions, epicsGateway } from '../../api.js';

import { createEpicsCore } from './core/index.js';

export { UNDO_WINDOW_MS, type UndoOffer } from './core/index.js';

const core = createEpicsCore({
  gateway: epicsGateway,
  descriptors: { invalidates: actions.epicWriteInvalidates },
});

export const send = core.send;
export const subscribe = core.subscribe;
export const epicsSelectors = core.epicsSelectors;
