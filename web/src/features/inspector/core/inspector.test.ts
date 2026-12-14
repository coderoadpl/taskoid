import { describe, expect, it } from 'vitest';

import {
  buildTimeline,
  createInspectorCore,
  hasMoreComments,
  inspectorMode,
  neighbours,
  nextCommentCursor,
  TASK_REF_PATTERN,
  toWorkLogEntries,
  type CommentPage,
  type GatewayResult,
  type InspectorGateway,
} from './index.js';
import { isWebUrl, shellCommand, workLogAction, type WorkLogEntry, type WorkLogRecord } from './work-log.js';

interface Comment { id: string; createdAt: string; deletedAt: string | null }
interface Audit { id: string; seq: string; at: string }

const at = (minute: number) => new Date(Date.UTC(2026, 10, 1, 9, minute)).toISOString();
const comment = (id: string, minute: number, deletedAt: string | null = null): Comment => ({ id, createdAt: at(minute), deletedAt });
const audit = (seq: number, minute: number): Audit => ({ id: `aud_${seq}`, seq: String(seq), at: at(minute) });
const page = (items: Comment[], nextCursor: string | null = null): CommentPage<Comment> => ({ items, nextCursor });
const workLogRecord = (id: string, startedAt: string, open: WorkLogRecord['open']): WorkLogRecord => ({
  id,
  agentKind: 'claude-code',
  state: 'ended',
  host: 'elitedesk',
  title: null,
  summary: null,
  startedAt,
  lastActivityAt: startedAt,
  open,
});
const workLogEntry = (id: string, startedAt: string): WorkLogEntry => {
  const [entry] = toWorkLogEntries([workLogRecord(id, startedAt, { kind: 'url', url: 'https://example.test/thread' })]);
  if (entry === undefined) throw new Error('no entry');
  return entry;
};
const keys = (items: readonly { key: string }[]) => items.map((item) => item.key);

describe('inspector timeline', () => {
  it('orders every source oldest first', () => {
    const timeline = buildTimeline({
      tab: 'all',
      commentPages: [page([comment('cmt_b', 5), comment('cmt_a', 1)])],
      audit: [audit(1, 0), audit(2, 3)],
      workLog: [workLogEntry('wlg_1', at(4))],
    });
    expect(keys(timeline)).toEqual(['aud_1', 'cmt_a', 'aud_2', 'wlg_1', 'cmt_b']);
  });

  it('breaks a tie on time by kind, then by audit sequence or id', () => {
    const timeline = buildTimeline({
      tab: 'all',
      commentPages: [page([comment('cmt_b', 2), comment('cmt_a', 2)])],
      audit: [audit(10, 2), audit(9, 2)],
      workLog: [workLogEntry('wlg_1', at(2))],
    });
    expect(keys(timeline)).toEqual(['aud_9', 'aud_10', 'cmt_a', 'cmt_b', 'wlg_1']);
  });

  it('orders audit sequences numerically, not as text', () => {
    const timeline = buildTimeline({ tab: 'all', commentPages: [], audit: [audit(10, 2), audit(9, 2)], workLog: [] });
    expect(keys(timeline)).toEqual(['aud_9', 'aud_10']);
  });

  it('leaves deleted comments out', () => {
    const timeline = buildTimeline({ tab: 'all', commentPages: [page([comment('cmt_a', 1), comment('cmt_gone', 2, at(3))])], audit: [], workLog: [] });
    expect(keys(timeline)).toEqual(['cmt_a']);
  });

  it('keeps one copy of a comment seen on two pages, the later read winning', () => {
    const first = { ...comment('cmt_a', 1), body: 'old' };
    const again = { ...comment('cmt_a', 1), body: 'new' };
    const timeline = buildTimeline({ tab: 'all', commentPages: [page([first], 'c1'), page([again])], audit: [], workLog: [] });
    expect(timeline).toEqual([{ kind: 'comment', at: at(1), key: 'cmt_a', comment: again }]);
  });

  it('places nothing after the last loaded comment while older comment pages remain', () => {
    const commentPages = [page([comment('cmt_a', 1), comment('cmt_b', 4)], 'c1')];
    const timeline = buildTimeline({ tab: 'all', commentPages, audit: [audit(1, 0), audit(2, 5)], workLog: [workLogEntry('wlg_1', at(9))] });
    expect(keys(timeline)).toEqual(['aud_1', 'cmt_a', 'cmt_b']);
    expect(hasMoreComments(commentPages)).toBe(true);
    expect(nextCommentCursor(commentPages)).toBe('c1');
    const all = buildTimeline({ tab: 'all', commentPages: [...commentPages, page([comment('cmt_c', 6)])], audit: [audit(1, 0), audit(2, 5)], workLog: [] });
    expect(keys(all)).toEqual(['aud_1', 'cmt_a', 'cmt_b', 'aud_2', 'cmt_c']);
    expect(nextCommentCursor([])).toBeNull();
  });

  it('filters the timeline by tab', () => {
    const sources = {
      commentPages: [page([comment('cmt_a', 1)])],
      audit: [audit(1, 0)],
      workLog: [workLogEntry('wlg_1', at(2))],
    };
    expect(keys(buildTimeline({ ...sources, tab: 'all' }))).toEqual(['aud_1', 'cmt_a', 'wlg_1']);
    expect(keys(buildTimeline({ ...sources, tab: 'comments' }))).toEqual(['cmt_a']);
    expect(keys(buildTimeline({ ...sources, tab: 'history' }))).toEqual(['aud_1', 'wlg_1']);
  });

  it('shows the whole history on the History tab while newer comment pages remain', () => {
    const commentPages = [page([comment('cmt_a', 1)], 'c1')];
    const timeline = buildTimeline({ tab: 'history', commentPages, audit: [audit(1, 0), audit(2, 5)], workLog: [workLogEntry('wlg_1', at(9))] });
    expect(keys(timeline)).toEqual(['aud_1', 'aud_2', 'wlg_1']);
  });

  it('cuts at the newest loaded comment even when every loaded comment is deleted', () => {
    const commentPages = [page([comment('cmt_gone', 3, at(4))], 'c1')];
    const timeline = buildTimeline({ tab: 'all', commentPages, audit: [audit(1, 0), audit(2, 3), audit(3, 5)], workLog: [] });
    expect(keys(timeline)).toEqual(['aud_1', 'aud_2']);
  });

  it('cuts nothing while no comment has loaded yet', () => {
    const timeline = buildTimeline({ tab: 'all', commentPages: [page([], 'c1')], audit: [audit(1, 0), audit(2, 5)], workLog: [] });
    expect(keys(timeline)).toEqual(['aud_1', 'aud_2']);
  });
});

describe('inspector navigation', () => {
  it('picks the layout mode from the viewport width', () => {
    expect([1600, 1440, 1439, 1000, 900, 899, 600].map(inspectorMode)).toEqual(['docked', 'docked', 'overlay', 'overlay', 'overlay', 'fullscreen', 'fullscreen']);
  });

  it('finds the previous and next task of the published list', () => {
    expect(neighbours(['INB-1', 'INB-2', 'INB-3'], 'INB-2')).toEqual({ previous: 'INB-1', next: 'INB-3' });
    expect(neighbours(['INB-1', 'INB-2'], 'INB-1')).toEqual({ previous: null, next: 'INB-2' });
    expect(neighbours(['INB-1'], 'WRK-4')).toEqual({ previous: null, next: null });
  });

  it('accepts only task references in the URL', () => {
    expect(['INB-1', 'WORK-42'].every((ref) => TASK_REF_PATTERN.test(ref))).toBe(true);
    expect(['inb-1', 'INB-0', 'tsk_x', 'I-1'].some((ref) => TASK_REF_PATTERN.test(ref))).toBe(false);
  });
});

describe('inspector work logs', () => {
  it('places a work log at its start and keeps every display field', () => {
    const record = { ...workLogRecord('wlg_1', at(4), { kind: 'url', url: 'https://example.test/t/1' }), title: 'Fix', summary: 'Done', lastActivityAt: at(7) };
    expect(toWorkLogEntries([record])).toEqual([{
      id: 'wlg_1', at: at(4), agentKind: 'claude-code', state: 'ended', host: 'elitedesk', title: 'Fix', summary: 'Done',
      startedAt: at(4), lastActivityAt: at(7), action: { kind: 'link', url: 'https://example.test/t/1' },
    }]);
  });

  it('links only http and https addresses', () => {
    expect(['https://a.test/x', 'http://a.test'].every(isWebUrl)).toBe(true);
    expect(['javascript:alert(1)', 'file:///etc/passwd', 't3://thread/1', 'not a url'].some(isWebUrl)).toBe(false);
    expect(workLogAction({ kind: 'url', url: 'javascript:alert(1)' })).toEqual({ kind: 'copyLink', text: 'javascript:alert(1)' });
  });

  it('turns a terminal session into a quoted resume command to copy, never to run', () => {
    expect(workLogAction({ kind: 'terminal', agentKind: 'claude-code', sessionId: 'abc', host: 'elitedesk', cwd: '/home/me/my repo', argv: ['claude', '--resume', 'abc', "it's"] })).toEqual({ kind: 'copyCommand', text: `cd '/home/me/my repo' && claude --resume abc 'it'\\''s'` });
    expect(shellCommand(['codex', 'resume', 'x-1'], null)).toBe('codex resume x-1');
  });

  it('copies an opaque handle under its own label', () => {
    expect(workLogAction({ kind: 'copy', text: 'session-42', label: 'Session id' })).toEqual({ kind: 'copy', text: 'session-42', label: 'Session id' });
  });

  it('threads the injected descriptors through the core', () => {
    const descriptors = { task: { queryKey: ['task'] }, comments: { queryKey: ['comments'] }, audit: { queryKey: ['audit'] }, workLogs: { queryKey: ['worklogs'] } };
    const core = createInspectorCore({ descriptors, gateway: { addComment: () => Promise.resolve({ ok: true }) } });
    expect(core.inspectorSelectors.task).toBe(descriptors.task);
    expect(core.inspectorSelectors.workLogs).toBe(descriptors.workLogs);
  });
});

const flush = (): Promise<void> => new Promise<void>((resolve) => setTimeout(resolve, 0));

const deferredGateway = () => {
  const calls: { taskId: string; body: string; idempotencyKey: string; settle: (result: GatewayResult) => void }[] = [];
  const gateway: InspectorGateway = {
    addComment: (input) => new Promise<GatewayResult>((resolve) => {
      calls.push({ ...input, settle: resolve });
    }),
  };
  const descriptors = { task: null, comments: null, audit: null, workLogs: null };
  return { calls, core: createInspectorCore({ descriptors, gateway }) };
};

const statuses = (core: ReturnType<typeof deferredGateway>['core'], taskId: string) =>
  core.inspectorSelectors.activity(taskId).pending.map((comment) => `${comment.key}:${comment.status}`);

describe('inspector activity store', () => {
  it('settles every rapid submit on its own, so an earlier failure still offers Retry', async () => {
    const { core, calls } = deferredGateway();
    core.send({ type: 'commentSendRequested', taskId: 'tsk_1', key: 'k1', body: 'First' });
    core.send({ type: 'commentSendRequested', taskId: 'tsk_1', key: 'k2', body: 'Second' });
    expect(statuses(core, 'tsk_1')).toEqual(['k1:sending', 'k2:sending']);

    calls[1]?.settle({ ok: true });
    calls[0]?.settle({ ok: false, error: new Error('down') });
    await flush();
    expect(statuses(core, 'tsk_1')).toEqual(['k1:failed', 'k2:sent']);

    core.send({ type: 'commentRefreshSucceeded', taskId: 'tsk_1', key: 'k2' });
    core.send({ type: 'commentRetryRequested', taskId: 'tsk_1', key: 'k1' });
    expect(calls.map((call) => call.idempotencyKey)).toEqual(['k1', 'k2', 'k1']);
    expect(statuses(core, 'tsk_1')).toEqual(['k1:sending']);
  });

  it('leaves no pending entry once two rapid submits both succeed and the list has refreshed', async () => {
    const { core, calls } = deferredGateway();
    core.send({ type: 'commentSendRequested', taskId: 'tsk_1', key: 'k1', body: 'First' });
    core.send({ type: 'commentSendRequested', taskId: 'tsk_1', key: 'k2', body: 'Second' });
    for (const call of calls) call.settle({ ok: true });
    await flush();
    core.send({ type: 'commentRefreshSucceeded', taskId: 'tsk_1', key: 'k1' });
    core.send({ type: 'commentRefreshSucceeded', taskId: 'tsk_1', key: 'k2' });
    expect(statuses(core, 'tsk_1')).toEqual([]);
  });

  it('treats a rejected gateway call as a failed send', async () => {
    const descriptors = { task: null, comments: null, audit: null, workLogs: null };
    const core = createInspectorCore({ descriptors, gateway: { addComment: () => Promise.reject(new Error('offline')) } });
    core.send({ type: 'commentSendRequested', taskId: 'tsk_1', key: 'k1', body: 'Note' });
    await flush();
    expect(core.inspectorSelectors.activity('tsk_1').pending).toEqual([{ key: 'k1', body: 'Note', status: 'failed' }]);
  });

  it('ignores blank and repeated submits, retries only failures and discards only failures', async () => {
    const { core, calls } = deferredGateway();
    core.send({ type: 'commentSendRequested', taskId: 'tsk_1', key: 'k0', body: '   ' });
    core.send({ type: 'commentSendRequested', taskId: 'tsk_1', key: 'k1', body: '  Note  ' });
    core.send({ type: 'commentSendRequested', taskId: 'tsk_1', key: 'k1', body: 'Note' });
    core.send({ type: 'commentRetryRequested', taskId: 'tsk_1', key: 'k1' });
    core.send({ type: 'commentDiscardRequested', taskId: 'tsk_1', key: 'k1' });
    core.send({ type: 'commentRefreshSucceeded', taskId: 'tsk_1', key: 'k1' });
    expect(calls.map((call) => call.body)).toEqual(['Note']);
    expect(statuses(core, 'tsk_1')).toEqual(['k1:sending']);

    calls[0]?.settle({ ok: false, error: null });
    await flush();
    core.send({ type: 'commentDiscardRequested', taskId: 'tsk_1', key: 'k1' });
    expect(statuses(core, 'tsk_1')).toEqual([]);
  });

  it('keeps the tab, loaded comment pages and draft per task and clears the draft on send', () => {
    const { core } = deferredGateway();
    expect(core.inspectorSelectors.activity('tsk_1')).toEqual({ tab: 'all', cursors: [null], draft: '', pending: [] });
    core.send({ type: 'tabSelected', taskId: 'tsk_1', tab: 'history' });
    core.send({ type: 'commentsPageRequested', taskId: 'tsk_1', cursor: 'c1' });
    core.send({ type: 'commentsPageRequested', taskId: 'tsk_1', cursor: 'c1' });
    core.send({ type: 'draftChanged', taskId: 'tsk_1', body: 'Half a thought' });
    core.send({ type: 'draftChanged', taskId: 'tsk_2', body: 'Other task' });
    expect(core.inspectorSelectors.activity('tsk_1')).toMatchObject({ tab: 'history', cursors: [null, 'c1'], draft: 'Half a thought' });
    expect(core.inspectorSelectors.activity('tsk_2')).toMatchObject({ tab: 'all', cursors: [null], draft: 'Other task' });

    const before = core.inspectorSelectors.activity('tsk_3');
    expect(core.inspectorSelectors.activity('tsk_3')).toBe(before);
    core.send({ type: 'commentSendRequested', taskId: 'tsk_1', key: 'k1', body: 'Half a thought' });
    expect(core.inspectorSelectors.activity('tsk_1').draft).toBe('');
  });

  it('forgets drafts and unsent comments when another session binds, and ignores sends that settle afterwards', async () => {
    const { core, calls } = deferredGateway();
    core.send({ type: 'sessionChanged', session: 'userA:acme' });
    core.send({ type: 'draftChanged', taskId: 'tsk_1', body: 'A typed this' });
    core.send({ type: 'commentSendRequested', taskId: 'tsk_2', key: 'k1', body: 'A sent this' });
    core.send({ type: 'commentSendRequested', taskId: 'tsk_2', key: 'k2', body: 'A lost this' });
    calls[1]?.settle({ ok: false, error: null });
    await flush();
    core.send({ type: 'sessionChanged', session: 'userA:acme' });
    expect(core.inspectorSelectors.activity('tsk_1').draft).toBe('A typed this');
    expect(statuses(core, 'tsk_2')).toEqual(['k1:sending', 'k2:failed']);

    core.send({ type: 'sessionChanged', session: 'userB:acme' });
    expect(core.inspectorSelectors.session()).toBe('userB:acme');
    expect(core.inspectorSelectors.activity('tsk_1').draft).toBe('');
    expect(statuses(core, 'tsk_2')).toEqual([]);
    core.send({ type: 'commentRetryRequested', taskId: 'tsk_2', key: 'k2' });
    calls[0]?.settle({ ok: false, error: null });
    await flush();
    expect(statuses(core, 'tsk_2')).toEqual([]);
    expect(calls).toHaveLength(2);
  });

  it('forgets drafts and unsent comments when the bound session ends, even if the same session binds again', async () => {
    const { core, calls } = deferredGateway();
    core.send({ type: 'sessionChanged', session: 'userA:acme' });
    core.send({ type: 'draftChanged', taskId: 'tsk_1', body: 'Half a thought' });
    core.send({ type: 'commentSendRequested', taskId: 'tsk_2', key: 'k1', body: 'Lost note' });
    calls[0]?.settle({ ok: false, error: null });
    await flush();
    expect(statuses(core, 'tsk_2')).toEqual(['k1:failed']);

    core.send({ type: 'sessionClosed' });
    expect(core.inspectorSelectors.session()).toBeNull();
    core.send({ type: 'sessionChanged', session: 'userA:acme' });
    expect(core.inspectorSelectors.activity('tsk_1').draft).toBe('');
    expect(statuses(core, 'tsk_2')).toEqual([]);
  });

  it('notifies subscribers until they unsubscribe', () => {
    const { core } = deferredGateway();
    let calls = 0;
    const unsubscribe = core.subscribe(() => {
      calls += 1;
    });
    core.send({ type: 'tabSelected', taskId: 'tsk_1', tab: 'comments' });
    unsubscribe();
    core.send({ type: 'tabSelected', taskId: 'tsk_1', tab: 'all' });
    expect(calls).toBe(1);
  });
});
