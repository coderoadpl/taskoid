import type { WorkLogSource } from './work-log.js';

export interface InspectorDescriptors<TTask, TComments, TAudit> {
  readonly task: TTask;
  readonly comments: TComments;
  readonly audit: TAudit;
}

export interface InspectorSelectors<TTask, TComments, TAudit> extends InspectorDescriptors<TTask, TComments, TAudit> {
  readonly workLog: WorkLogSource;
}

export const inspectorSelectorsOf = <TTask, TComments, TAudit>(
  descriptors: InspectorDescriptors<TTask, TComments, TAudit>,
  workLog: WorkLogSource,
): InspectorSelectors<TTask, TComments, TAudit> => ({ ...descriptors, workLog });
