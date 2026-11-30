import { actions, inspectorGateway } from '../../api.js';

import { createInspectorCore, fixtureWorkLog } from './core/index.js';

export { buildTimeline, DOCKED_MIN_WIDTH, hasMoreComments, neighbours, nextCommentCursor, OVERLAY_MIN_WIDTH, type ActivityTab, type InspectorMode, type PendingComment, type TaskActivity, type TimelineItem, type WorkLogEntry, withDate } from './core/index.js';

const core = createInspectorCore({
  descriptors: { task: actions.task, comments: actions.comments, audit: actions.taskAudit },
  workLog: fixtureWorkLog,
  gateway: inspectorGateway,
});

export const send = core.send;
export const subscribe = core.subscribe;
export const inspectorSelectors = core.inspectorSelectors;

export const commentPageQueries = (taskId: string, cursors: readonly (string | null)[]) => ({
  queries: cursors.map((cursor) => inspectorSelectors.comments(taskId, cursor ?? undefined)),
});
