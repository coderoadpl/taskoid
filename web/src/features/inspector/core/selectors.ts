import { EMPTY_ACTIVITY, type InspectorState, type TaskActivity } from './store.js';
import type { WorkLogSource } from './work-log.js';

export interface InspectorDescriptors<TTask, TComments, TAudit> {
  readonly task: TTask;
  readonly comments: TComments;
  readonly audit: TAudit;
}

export interface InspectorSelectors<TTask, TComments, TAudit> extends InspectorDescriptors<TTask, TComments, TAudit> {
  readonly workLog: WorkLogSource;
  activity(taskId: string): TaskActivity;
  session(): string | null;
}

export const inspectorSelectorsOf = <TTask, TComments, TAudit>(
  descriptors: InspectorDescriptors<TTask, TComments, TAudit>,
  workLog: WorkLogSource,
  state: () => InspectorState,
): InspectorSelectors<TTask, TComments, TAudit> => ({
  ...descriptors,
  workLog,
  activity: (taskId) => state().tasks[taskId] ?? EMPTY_ACTIVITY,
  session: () => state().session,
});
