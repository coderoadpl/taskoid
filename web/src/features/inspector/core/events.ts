import type { ActivityTab } from './timeline.js';

export type InspectorEvent =
  | { type: 'sessionChanged'; session: string }
  | { type: 'sessionClosed' }
  | { type: 'tabSelected'; taskId: string; tab: ActivityTab }
  | { type: 'commentsPageRequested'; taskId: string; cursor: string }
  | { type: 'draftChanged'; taskId: string; body: string }
  | { type: 'commentSendRequested'; taskId: string; key: string; body: string }
  | { type: 'commentRetryRequested'; taskId: string; key: string }
  | { type: 'commentDiscardRequested'; taskId: string; key: string }
  | { type: 'commentRefreshSucceeded'; taskId: string; key: string };
