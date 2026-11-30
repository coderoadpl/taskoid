import { actions } from '../../api.js';

import { createInspectorCore, fixtureWorkLog } from './core/index.js';

export type { InspectorEvent } from './core/index.js';
export { buildTimeline, DOCKED_MIN_WIDTH, hasMoreComments, neighbours, nextCommentCursor, onTab, OVERLAY_MIN_WIDTH, type ActivityTab, type InspectorMode, type TimelineItem, type WorkLogEntry } from './core/index.js';

const core = createInspectorCore({
  descriptors: { task: actions.task, comments: actions.comments, audit: actions.taskAudit },
  workLog: fixtureWorkLog,
});

export const send = core.send;
export const inspectorSelectors = core.inspectorSelectors;

export const commentPageQueries = (taskId: string, cursors: readonly (string | undefined)[]) => ({
  queries: cursors.map((cursor) => inspectorSelectors.comments(taskId, cursor)),
});
