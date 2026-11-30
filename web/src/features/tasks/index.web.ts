import { taskBoardGateway } from '../../api.js';

import { createTaskBoardCore } from './core/index.js';

export * from './core/index.js';

const core = createTaskBoardCore({ gateway: taskBoardGateway, generateId: () => crypto.randomUUID(), now: () => Date.now() });

export const send = core.send;
export const subscribe = core.subscribe;
export const boardSelectors = core.boardSelectors;
