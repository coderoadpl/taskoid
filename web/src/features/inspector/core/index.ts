import type { InspectorEvent } from './events.js';
import { inspectorSelectorsOf, type InspectorDescriptors, type InspectorSelectors } from './selectors.js';
import { createInspectorStore, type InspectorGateway } from './store.js';
import type { WorkLogSource } from './work-log.js';

export { withDate } from './dates.js';
export type { InspectorEvent } from './events.js';
export type { InspectorDescriptors, InspectorSelectors } from './selectors.js';
export type { GatewayResult, InspectorGateway, PendingComment, PendingStatus, TaskActivity } from './store.js';
export { DOCKED_MIN_WIDTH, inspectorMode, neighbours, OVERLAY_MIN_WIDTH, TASK_REF_PATTERN, type InspectorMode } from './navigation.js';
export { buildTimeline, compareTimeline, hasMoreComments, nextCommentCursor, type ActivityTab, type CommentPage, type TimelineItem, type WorkLogEntry } from './timeline.js';
export { fixtureWorkLog, type WorkLogSource, type WorkLogTask } from './work-log.js';

export interface InspectorCoreDeps<TTask, TComments, TAudit> {
  readonly descriptors: InspectorDescriptors<TTask, TComments, TAudit>;
  readonly workLog: WorkLogSource;
  readonly gateway: InspectorGateway;
}

export interface InspectorCore<TTask, TComments, TAudit> {
  send(event: InspectorEvent): void;
  subscribe(listener: () => void): () => void;
  readonly inspectorSelectors: InspectorSelectors<TTask, TComments, TAudit>;
}

/** Rung 2: per-task activity state (tab, comment pages, composer draft, comments in flight) lives in an island store keyed by task id, so it outlives the inspector's container switching between docked, overlay and full screen. Binding a different session, or ending the bound one when the signed-in shell goes away (sign-out, an expired session), empties it, so neither another account nor a later sign-in sees or resends unsent comments. */
export const createInspectorCore = <TTask, TComments, TAudit>(
  deps: InspectorCoreDeps<TTask, TComments, TAudit>,
): InspectorCore<TTask, TComments, TAudit> => {
  const store = createInspectorStore({ gateway: deps.gateway });
  return {
    send: (event) => {
      store.send(event);
    },
    subscribe: (listener) => store.subscribe(listener),
    inspectorSelectors: inspectorSelectorsOf(deps.descriptors, deps.workLog, () => store.getState()),
  };
};
