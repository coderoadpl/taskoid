export type EpicsEvent =
  | { type: 'epicRemoveSucceeded'; id: string; name: string; at: number }
  | { type: 'undoRequested'; at: number }
  | { type: 'undoClosed' };
