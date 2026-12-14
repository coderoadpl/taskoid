import { EMPTY_ACTIVITY, type InspectorState, type TaskActivity } from './store.js';

export interface InspectorDescriptors<TTask, TComments, TAudit, TWorkLogs> {
  readonly task: TTask;
  readonly comments: TComments;
  readonly audit: TAudit;
  readonly workLogs: TWorkLogs;
}

export interface InspectorSelectors<TTask, TComments, TAudit, TWorkLogs> extends InspectorDescriptors<TTask, TComments, TAudit, TWorkLogs> {
  activity(taskId: string): TaskActivity;
  session(): string | null;
}

export const inspectorSelectorsOf = <TTask, TComments, TAudit, TWorkLogs>(
  descriptors: InspectorDescriptors<TTask, TComments, TAudit, TWorkLogs>,
  state: () => InspectorState,
): InspectorSelectors<TTask, TComments, TAudit, TWorkLogs> => ({
  ...descriptors,
  activity: (taskId) => state().tasks[taskId] ?? EMPTY_ACTIVITY,
  session: () => state().session,
});
