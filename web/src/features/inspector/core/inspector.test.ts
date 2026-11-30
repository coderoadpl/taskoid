import { describe, expect, it } from 'vitest';

import {
  buildTimeline,
  createInspectorCore,
  fixtureWorkLog,
  hasMoreComments,
  inspectorMode,
  neighbours,
  nextCommentCursor,
  onTab,
  TASK_REF_PATTERN,
  type CommentPage,
} from './index.js';

interface Comment { id: string; createdAt: string; deletedAt: string | null }
interface Audit { id: string; seq: string; at: string }

const at = (minute: number) => new Date(Date.UTC(2026, 10, 1, 9, minute)).toISOString();
const comment = (id: string, minute: number, deletedAt: string | null = null): Comment => ({ id, createdAt: at(minute), deletedAt });
const audit = (seq: number, minute: number): Audit => ({ id: `aud_${seq}`, seq: String(seq), at: at(minute) });
const page = (items: Comment[], nextCursor: string | null = null): CommentPage<Comment> => ({ items, nextCursor });
const keys = (items: readonly { key: string }[]) => items.map((item) => item.key);

describe('inspector timeline', () => {
  it('orders every source oldest first', () => {
    const timeline = buildTimeline({
      commentPages: [page([comment('cmt_b', 5), comment('cmt_a', 1)])],
      audit: [audit(1, 0), audit(2, 3)],
      workLog: [{ id: 'wlg_1', at: at(4), minutes: 30, sample: true }],
    });
    expect(keys(timeline)).toEqual(['aud_1', 'cmt_a', 'aud_2', 'wlg_1', 'cmt_b']);
  });

  it('breaks a tie on time by kind, then by audit sequence or id', () => {
    const timeline = buildTimeline({
      commentPages: [page([comment('cmt_b', 2), comment('cmt_a', 2)])],
      audit: [audit(10, 2), audit(9, 2)],
      workLog: [{ id: 'wlg_1', at: at(2), minutes: 15, sample: true }],
    });
    expect(keys(timeline)).toEqual(['aud_9', 'aud_10', 'cmt_a', 'cmt_b', 'wlg_1']);
  });

  it('orders audit sequences numerically, not as text', () => {
    const timeline = buildTimeline({ commentPages: [], audit: [audit(10, 2), audit(9, 2)], workLog: [] });
    expect(keys(timeline)).toEqual(['aud_9', 'aud_10']);
  });

  it('leaves deleted comments out', () => {
    const timeline = buildTimeline({ commentPages: [page([comment('cmt_a', 1), comment('cmt_gone', 2, at(3))])], audit: [], workLog: [] });
    expect(keys(timeline)).toEqual(['cmt_a']);
  });

  it('keeps one copy of a comment seen on two pages, the later read winning', () => {
    const first = { ...comment('cmt_a', 1), body: 'old' };
    const again = { ...comment('cmt_a', 1), body: 'new' };
    const timeline = buildTimeline({ commentPages: [page([first], 'c1'), page([again])], audit: [], workLog: [] });
    expect(timeline).toEqual([{ kind: 'comment', at: at(1), key: 'cmt_a', comment: again }]);
  });

  it('places nothing after the last loaded comment while older comment pages remain', () => {
    const commentPages = [page([comment('cmt_a', 1), comment('cmt_b', 4)], 'c1')];
    const timeline = buildTimeline({ commentPages, audit: [audit(1, 0), audit(2, 5)], workLog: [{ id: 'wlg_1', at: at(9), minutes: 15, sample: true }] });
    expect(keys(timeline)).toEqual(['aud_1', 'cmt_a', 'cmt_b']);
    expect(hasMoreComments(commentPages)).toBe(true);
    expect(nextCommentCursor(commentPages)).toBe('c1');
    const all = buildTimeline({ commentPages: [...commentPages, page([comment('cmt_c', 6)])], audit: [audit(1, 0), audit(2, 5)], workLog: [] });
    expect(keys(all)).toEqual(['aud_1', 'cmt_a', 'cmt_b', 'aud_2', 'cmt_c']);
    expect(nextCommentCursor([])).toBeNull();
  });

  it('filters the timeline by tab', () => {
    const timeline = buildTimeline({
      commentPages: [page([comment('cmt_a', 1)])],
      audit: [audit(1, 0)],
      workLog: [{ id: 'wlg_1', at: at(2), minutes: 15, sample: true }],
    });
    expect(keys(onTab(timeline, 'all'))).toEqual(['aud_1', 'cmt_a', 'wlg_1']);
    expect(keys(onTab(timeline, 'comments'))).toEqual(['cmt_a']);
    expect(keys(onTab(timeline, 'history'))).toEqual(['aud_1', 'wlg_1']);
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

describe('inspector work log seam', () => {
  it('gives every task one deterministic sample entry at its creation', () => {
    const task = { id: 'tsk_01', createdAt: at(0) };
    const [entry] = fixtureWorkLog.entries(task);
    expect(entry).toMatchObject({ at: at(0), sample: true });
    expect(entry?.minutes).toBeGreaterThan(0);
    expect((entry?.minutes ?? 1) % 15).toBe(0);
    expect(fixtureWorkLog.entries(task)).toEqual(fixtureWorkLog.entries({ ...task }));
  });

  it('threads the injected descriptors and work log through the core', () => {
    const descriptors = { task: { queryKey: ['task'] }, comments: { queryKey: ['comments'] }, audit: { queryKey: ['audit'] } };
    const core = createInspectorCore({ descriptors, workLog: fixtureWorkLog });
    expect(core.inspectorSelectors.task).toBe(descriptors.task);
    expect(core.inspectorSelectors.workLog).toBe(fixtureWorkLog);
    expect(() => core.send({ type: 'refreshRequested' })).not.toThrow();
  });
});
