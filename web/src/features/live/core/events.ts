import { type ChangeItem } from '@taskoid/contract';

export type LiveIslandEvent =
  | { type: 'startRequested' }
  | { type: 'stopRequested' }
  | { type: 'visibilityChanged'; visible: boolean; at: number }
  | { type: 'streamOpened'; seq: string }
  | { type: 'streamFailed'; closed: boolean; at: number }
  | { type: 'retryRequested' }
  | { type: 'changeAdded'; change: ChangeItem; at: number }
  | { type: 'remoteChangeConfirmed'; change: ChangeItem; at: number }
  | { type: 'cursorMoved'; seq: string }
  | { type: 'pollSucceeded'; seq: string; at: number }
  | { type: 'pollFailed'; at: number }
  | { type: 'pauseRequested'; at: number }
  | { type: 'presenceExpiryRequested'; at: number }
  | { type: 'accessRemoved' };
