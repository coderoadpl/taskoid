import { createStore } from '@xstate/store';

import type { InspectorEvent } from './events.js';
import type { ActivityTab } from './timeline.js';

export type GatewayResult =
  | { readonly ok: true }
  | { readonly ok: false; readonly error: unknown };

export interface InspectorGateway {
  addComment(input: { readonly taskId: string; readonly body: string; readonly idempotencyKey: string }): Promise<GatewayResult>;
}

export type PendingStatus = 'sending' | 'failed' | 'sent';

export interface PendingComment {
  readonly key: string;
  readonly body: string;
  readonly status: PendingStatus;
}

export interface TaskActivity {
  readonly tab: ActivityTab;
  readonly cursors: readonly (string | null)[];
  readonly draft: string;
  readonly pending: readonly PendingComment[];
}

export interface InspectorState {
  readonly session: string | null;
  readonly epoch: number;
  readonly tasks: Readonly<Record<string, TaskActivity>>;
}

export interface InspectorStore {
  send(event: InspectorEvent): void;
  subscribe(listener: () => void): () => void;
  getState(): InspectorState;
}

export const EMPTY_ACTIVITY: TaskActivity = { tab: 'all', cursors: [null], draft: '', pending: [] };

const activityOf = (state: InspectorState, taskId: string) => state.tasks[taskId] ?? EMPTY_ACTIVITY;

const withActivity = (state: InspectorState, taskId: string, change: (activity: TaskActivity) => TaskActivity): InspectorState => ({
  ...state,
  tasks: { ...state.tasks, [taskId]: change(activityOf(state, taskId)) },
});

const withStatus = (pending: readonly PendingComment[], key: string, status: PendingStatus) =>
  pending.map((comment) => (comment.key === key ? { ...comment, status } : comment));

const initial: InspectorState = { session: null, epoch: 0, tasks: {} };

interface SendSettled { taskId: string; key: string; epoch: number }
type SendEffect = (send: (event: SendSettled & { type: '_commentSendSucceeded' | '_commentSendFailed' }) => void) => void;

const settle = (ctx: InspectorState, event: SendSettled, status: PendingStatus) =>
  event.epoch !== ctx.epoch ? ctx : withActivity(ctx, event.taskId, (activity) => ({ ...activity, pending: withStatus(activity.pending, event.key, status) }));

export const createInspectorStore = (deps: { readonly gateway: InspectorGateway }): InspectorStore => {
  const deliver = (epoch: number, taskId: string, comment: PendingComment): SendEffect => (send) => {
    void deps.gateway
      .addComment({ taskId, body: comment.body, idempotencyKey: comment.key })
      .then(
        (result) => send({ type: result.ok ? '_commentSendSucceeded' : '_commentSendFailed', taskId, key: comment.key, epoch }),
        () => send({ type: '_commentSendFailed', taskId, key: comment.key, epoch }),
      );
  };

  const store = createStore({
    context: initial,
    on: {
      sessionChanged: (ctx, event: { session: string }) =>
        ctx.session === event.session ? ctx : { session: event.session, epoch: ctx.epoch + 1, tasks: {} },

      sessionClosed: (ctx) => ({ session: null, epoch: ctx.epoch + 1, tasks: {} }),

      tabSelected: (ctx, event: { taskId: string; tab: ActivityTab }) =>
        withActivity(ctx, event.taskId, (activity) => ({ ...activity, tab: event.tab })),

      commentsPageRequested: (ctx, event: { taskId: string; cursor: string }) =>
        activityOf(ctx, event.taskId).cursors.includes(event.cursor)
          ? ctx
          : withActivity(ctx, event.taskId, (activity) => ({ ...activity, cursors: [...activity.cursors, event.cursor] })),

      draftChanged: (ctx, event: { taskId: string; body: string }) =>
        withActivity(ctx, event.taskId, (activity) => ({ ...activity, draft: event.body })),

      commentSendRequested: (ctx, event: { taskId: string; key: string; body: string }, enq) => {
        const body = event.body.trim();
        if (body === '' || activityOf(ctx, event.taskId).pending.some((comment) => comment.key === event.key)) return ctx;
        const comment: PendingComment = { key: event.key, body, status: 'sending' };
        enq.effect(({ send }) => deliver(ctx.epoch, event.taskId, comment)(send));
        return withActivity(ctx, event.taskId, (activity) => ({ ...activity, draft: '', pending: [...activity.pending, comment] }));
      },

      commentRetryRequested: (ctx, event: { taskId: string; key: string }, enq) => {
        const comment = activityOf(ctx, event.taskId).pending.find((candidate) => candidate.key === event.key);
        if (comment?.status !== 'failed') return ctx;
        enq.effect(({ send }) => deliver(ctx.epoch, event.taskId, comment)(send));
        return withActivity(ctx, event.taskId, (activity) => ({ ...activity, pending: withStatus(activity.pending, event.key, 'sending') }));
      },

      commentDiscardRequested: (ctx, event: { taskId: string; key: string }) =>
        withActivity(ctx, event.taskId, (activity) => ({
          ...activity,
          pending: activity.pending.filter((comment) => comment.key !== event.key || comment.status !== 'failed'),
        })),

      commentRefreshSucceeded: (ctx, event: { taskId: string; key: string }) =>
        withActivity(ctx, event.taskId, (activity) => ({
          ...activity,
          pending: activity.pending.filter((comment) => comment.key !== event.key || comment.status !== 'sent'),
        })),

      _commentSendSucceeded: (ctx, event: SendSettled) => settle(ctx, event, 'sent'),

      _commentSendFailed: (ctx, event: SendSettled) => settle(ctx, event, 'failed'),
    },
  });

  return {
    send: (event) => {
      store.send(event);
    },
    subscribe: (listener) => {
      const subscription = store.subscribe(() => {
        listener();
      });
      return () => {
        subscription.unsubscribe();
      };
    },
    getState: () => store.getSnapshot().context,
  };
};
