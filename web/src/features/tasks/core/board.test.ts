import { describe, expect, it } from 'vitest';

import {
  applyMoves, boardColumns, canDropOn, createTaskBoardCore, isLiveStatus, keyboardStep, placementAt, restorePosition, slotOf, targetStatusId, undoOfferOf, UNDO_WINDOW_MS, wipOf,
  type BoardStatus, type BoardTask, type MoveResult, type TaskBoardGateway,
} from './index.js';

const NOW = Date.parse('2026-11-29T12:00:00.000Z');
const daysAgo = (days: number) => new Date(NOW - days * 86_400_000).toISOString();

const status = (id: string, category: BoardStatus['category'], rank: string, extra: Partial<BoardStatus> = {}): BoardStatus =>
  ({ id, projectId: 'p1', name: id, category, color: 'gray', rank, isDefault: false, wipLimit: null, archivedAt: null, ...extra });

const STATUSES = [
  status('done', 'completed', 'V4'), status('todo', 'unstarted', 'V1', { isDefault: true }), status('doing', 'started', 'V2', { wipLimit: 2 }),
  status('review', 'started', 'V3'), status('gone', 'cancelled', 'V5'), status('old', 'started', 'V0', { archivedAt: daysAgo(1) }),
];

const task = (id: string, statusId: string, rank: string, extra: Partial<BoardTask> = {}): BoardTask => {
  const category = STATUSES.find((s) => s.id === statusId)?.category ?? 'unstarted';
  return { id, projectId: 'p1', statusId, statusCategory: category, rank, version: 1, parentId: null, completedAt: null, cancelledAt: null, ...extra };
};

const TASKS = [
  task('a', 'todo', 'V2'), task('b', 'todo', 'V1'), task('c', 'doing', 'V1'), task('d', 'doing', 'V2'), task('e', 'doing', 'V3'),
  task('child', 'doing', 'V4', { parentId: 'c' }), task('fresh', 'done', 'V1', { completedAt: daysAgo(2) }), task('stale', 'done', 'V2', { completedAt: daysAgo(8) }),
];

describe('board model', () => {
  it('steps a lifted card through slots and over illegal columns with the arrow keys', () => {
    const columns = [{ key: 'todo', size: 2, legal: true }, { key: 'gone', size: 0, legal: false }, { key: 'review', size: 1, legal: true }];
    expect(keyboardStep(columns, { key: 'todo', slot: 0 }, 'up')).toEqual({ key: 'todo', slot: 0 });
    expect(keyboardStep(columns, { key: 'todo', slot: 1 }, 'down')).toEqual({ key: 'todo', slot: 2 });
    expect(keyboardStep(columns, { key: 'todo', slot: 2 }, 'down')).toEqual({ key: 'todo', slot: 2 });
    expect(keyboardStep(columns, { key: 'todo', slot: 2 }, 'right')).toEqual({ key: 'review', slot: 1 });
    expect(keyboardStep(columns, { key: 'review', slot: 1 }, 'right')).toEqual({ key: 'review', slot: 1 });
    expect(keyboardStep(columns, { key: 'review', slot: 0 }, 'left')).toEqual({ key: 'todo', slot: 0 });
    expect(keyboardStep(columns, { key: 'missing', slot: 3 }, 'left')).toEqual({ key: 'missing', slot: 3 });
    const parked = [{ key: 'old', size: 2, legal: false }, ...columns];
    expect(keyboardStep(parked, { key: 'old', slot: 0 }, 'down')).toEqual({ key: 'old', slot: 0 });
    expect(keyboardStep(parked, { key: 'old', slot: 1 }, 'up')).toEqual({ key: 'old', slot: 1 });
    expect(keyboardStep(parked, { key: 'old', slot: 1 }, 'right')).toEqual({ key: 'todo', slot: 1 });
  });

  it('maps live statuses to rank-ordered columns of top-level cards and drops archived statuses with no cards', () => {
    const columns = boardColumns({ statuses: STATUSES, tasks: TASKS, matches: () => true, now: NOW });
    expect(columns.map((c) => c.key)).toEqual(['todo', 'doing', 'review', 'done', 'gone']);
    expect(columns[0]?.cards.map((c) => c.id)).toEqual(['b', 'a']);
    expect(columns[1]?.cards.map((c) => c.id)).toEqual(['c', 'd', 'e']);
    expect(columns.map((c) => c.terminal)).toEqual([false, false, false, true, true]);
  });

  it('shows only completed cards closed within the recent window but counts every one of them as full, like the server WIP warning', () => {
    const limited = STATUSES.map((s) => (s.id === 'done' ? { ...s, wipLimit: 1 } : s));
    const done = boardColumns({ statuses: limited, tasks: TASKS, matches: () => true, now: NOW }).find((c) => c.key === 'done');
    expect(done).toMatchObject({ visible: 1, inScope: 1, full: 2, wipLimit: 1, exceeded: true, overBy: 1 });
    expect(done?.cards.map((c) => c.id)).toEqual(['fresh']);
    expect(boardColumns({ statuses: limited, tasks: TASKS, matches: () => true, now: NOW, recentDays: 30 }).find((c) => c.key === 'done')).toMatchObject({ visible: 2, full: 2 });
  });

  it('counts every live top-level task of a status as full while an epic scope picks which cards show, like the server WIP warning', () => {
    const limited = STATUSES.map((s) => (s.id === 'done' ? { ...s, wipLimit: 2 } : s));
    const tasks = [...TASKS, task('mine', 'done', 'V3', { completedAt: daysAgo(1) }), task('parkedOther', 'old', 'V1')];
    const columns = boardColumns({ statuses: limited, tasks, scope: (t) => t.id === 'mine', matches: () => true, now: NOW });
    expect(columns.find((c) => c.key === 'done')).toMatchObject({ visible: 1, inScope: 1, full: 3, wipLimit: 2, exceeded: true, overBy: 1 });
    expect(columns.find((c) => c.key === 'done')?.cards.map((c) => c.id)).toEqual(['mine']);
    expect(columns.find((c) => c.key === 'doing')).toMatchObject({ visible: 0, full: 3, exceeded: true });
    expect(columns.map((c) => c.key)).not.toContain('old');
  });

  it('shows a task in an archived status as a read-only column and moves it out to a live status', () => {
    const parked = task('p', 'old', 'V7');
    const columns = boardColumns({ statuses: STATUSES, tasks: [...TASKS, parked], matches: () => true, now: NOW });
    const archived = columns.find((c) => c.key === 'old');
    expect(archived?.cards.map((c) => c.id)).toEqual(['p']);
    expect(columns.map((c) => c.key)).toEqual(['old', 'todo', 'doing', 'review', 'done', 'gone']);
    expect(canDropOn({ statusId: 'old', category: 'started' }, parked, STATUSES)).toBe(false);
    expect(canDropOn({ statusId: 'old', category: 'started' }, task('a', 'todo', 'V2'), STATUSES)).toBe(false);
    expect(targetStatusId({ statusId: 'old', category: 'started' }, parked, STATUSES)).toBeNull();
    expect(canDropOn({ statusId: 'review', category: 'started' }, parked, STATUSES)).toBe(true);
    expect(targetStatusId({ statusId: null, category: 'started' }, parked, STATUSES)).toBe('doing');
    expect(targetStatusId({ statusId: null, category: 'started' }, parked, STATUSES.filter((s) => s.category !== 'started' || s.id === 'old'))).toBeNull();
  });

  it('counts WIP as visible / full · limit, exceeded only when the full count is over the limit', () => {
    const columns = boardColumns({ statuses: STATUSES, tasks: TASKS, matches: (t) => t.id !== 'e', now: NOW });
    expect(columns[1]).toMatchObject({ visible: 2, inScope: 3, full: 3, wipLimit: 2, exceeded: true, overBy: 1 });
    expect(columns[0]).toMatchObject({ visible: 2, full: 2, wipLimit: null, exceeded: false, overBy: 0 });
    expect(wipOf(3, 3)).toEqual({ exceeded: false, overBy: 0 });
    expect(wipOf(5, 3)).toEqual({ exceeded: true, overBy: 2 });
    expect(wipOf(5, null)).toEqual({ exceeded: false, overBy: 0 });
  });

  it('groups a cross-project board by status category', () => {
    const columns = boardColumns({ statuses: null, tasks: [...TASKS, task('x', 'review', 'V0', { projectId: 'p2' })], matches: () => true, now: NOW });
    expect(columns.map((c) => c.key)).toEqual(['backlog', 'unstarted', 'started', 'completed', 'cancelled']);
    expect(columns[2]?.cards.map((c) => c.id)).toEqual(['x', 'c', 'd', 'e']);
    expect(columns[2]?.statusId).toBeNull();
  });

  it('ranks a drop between its same-project neighbours and sends them as position anchors', () => {
    const column = [task('a', 'review', 'V1'), task('b', 'review', 'V3'), task('z', 'review', 'V5')];
    const moving = task('m', 'todo', 'V9');
    const middle = placementAt(column, 1, moving);
    expect(middle.position).toEqual({ after: 'a', before: 'b' });
    expect(middle.rank > 'V1' && middle.rank < 'V3').toBe(true);
    expect(placementAt(column, 0, moving).position).toEqual({ before: 'a' });
    expect(placementAt(column, 0, moving).rank < 'V1').toBe(true);
    expect(placementAt(column, 9, moving).position).toEqual({ after: 'z' });
    expect(placementAt([], 0, moving)).toEqual({ position: {}, rank: 'V9' });
    expect(placementAt([...column, moving], 3, moving).position).toEqual({ after: 'z' });
    const mixed = [task('a', 'review', 'V1'), task('q', 'review', 'V2', { projectId: 'p2' }), task('b', 'review', 'V3')];
    expect(placementAt(mixed, 2, moving).position).toEqual({ after: 'a', before: 'b' });
    expect(placementAt([task('s', 'review', 'V1'), task('t', 'review', 'V1')], 1, moving).rank).toBe('V9');
    expect(slotOf(column, 'b')).toBe(1);
    const project = [task('a', 'todo', 'V1'), task('h', 'review', 'V2'), moving, task('q', 'todo', 'V3', { projectId: 'p2' }), task('z', 'done', 'W1')];
    expect(restorePosition(project, task('m', 'todo', 'V3'))).toEqual({ after: 'h' });
    expect(restorePosition(project, task('m', 'todo', 'V0'))).toEqual({ before: 'a' });
    expect(restorePosition([moving], moving)).toEqual({});
    expect(slotOf(column, 'missing')).toBe(3);
  });

  it('allows every target but a jump between completed and cancelled, and needs a status of the category in the task project', () => {
    const doneTask = task('f', 'done', 'V1', { completedAt: daysAgo(1) });
    const target = (key: string) => {
      const found = STATUSES.find((s) => s.id === key);
      if (!found) throw new Error(key);
      return { statusId: found.id, category: found.category };
    };
    expect(canDropOn(target('gone'), doneTask, STATUSES)).toBe(false);
    expect(canDropOn(target('review'), doneTask, STATUSES)).toBe(true);
    expect(canDropOn(target('done'), task('t', 'todo', 'V1'), STATUSES)).toBe(true);
    expect(canDropOn({ statusId: null, category: 'backlog' }, task('t', 'todo', 'V1'), STATUSES)).toBe(false);
    expect(targetStatusId({ statusId: null, category: 'started' }, task('t', 'todo', 'V1'), STATUSES)).toBe('doing');
    expect(targetStatusId({ statusId: null, category: 'unstarted' }, task('t', 'todo', 'V1'), STATUSES)).toBe('todo');
    expect(targetStatusId({ statusId: null, category: 'started' }, task('t', 'todo', 'V1', { projectId: 'p2' }), undefined)).toBeNull();
  });

  it('keeps a cross-project card in its own status only once its project statuses show that status live', () => {
    const elsewhere = task('x', 'theirs', 'V1', { projectId: 'p2', statusCategory: 'started' });
    const target = { statusId: null, category: 'started' as const };
    expect(targetStatusId(target, elsewhere, STATUSES)).toBeNull();
    expect(canDropOn(target, elsewhere, undefined)).toBe(false);
    expect(targetStatusId(target, elsewhere, [...STATUSES, status('theirs', 'started', 'V1', { projectId: 'p2' })])).toBe('theirs');
    const archived = [...STATUSES, status('theirs', 'started', 'V1', { projectId: 'p2', archivedAt: daysAgo(1) }), status('live', 'started', 'V2', { projectId: 'p2' })];
    expect(targetStatusId(target, elsewhere, archived)).toBe('live');
    expect(isLiveStatus('theirs', archived)).toBe(false);
    expect(isLiveStatus('live', archived)).toBe(true);
    expect(isLiveStatus('live', undefined)).toBe(false);
  });
});

const clock = (start = NOW) => {
  let at = start;
  return { now: () => at, set: (next: number) => { at = next; } };
};

const deferred = () => {
  const calls: { input: Parameters<TaskBoardGateway['moveTask']>[0]; resolve: (result: MoveResult) => void }[] = [];
  const gateway: TaskBoardGateway = { moveTask: (input) => new Promise((resolve) => calls.push({ input, resolve })) };
  return { gateway, calls };
};

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

const moved = (at = NOW) => ({
  type: 'cardMoved' as const, taskId: 'a', title: 'Task A', columnName: 'Review', version: 1, at,
  from: { statusId: 'todo', category: 'unstarted' as const, rank: 'V2', position: { after: 'b' } },
  to: { statusId: 'review', category: 'started' as const, rank: 'V5', position: {} },
});

describe('task board core', () => {
  it('moves optimistically, writes status and position in one request and offers a 10 s undo that moves back', async () => {
    const { gateway, calls } = deferred();
    let id = 0;
    const core = createTaskBoardCore({ gateway, generateId: () => String(++id), now: () => NOW });
    core.send(moved());
    expect(core.boardSelectors.withMoves([task('a', 'todo', 'V2')])[0]).toMatchObject({ statusId: 'review', statusCategory: 'started', rank: 'V5', saving: true });
    expect(calls.map((c) => c.input)).toEqual([{ taskId: 'a', statusId: 'review', position: {}, version: 1 }]);
    core.send(moved());
    expect(calls).toHaveLength(1);
    calls[0]?.resolve({ ok: true, version: 2, wipExceeded: true });
    await flush();
    expect(core.boardSelectors.snapshot().committedRev).toBe(1);
    expect(core.boardSelectors.withMoves([task('a', 'todo', 'V2')])[0]).toMatchObject({ statusId: 'review', version: 2, saving: false });
    expect(core.boardSelectors.withMoves([task('a', 'review', 'V5', { version: 2 })])[0]).toMatchObject({ rank: 'V5', saving: false });
    expect(core.boardSelectors.undoOffer(NOW + 1)).toEqual({ title: 'Task A', columnName: 'Review', wipExceeded: true, undoable: true, canUndo: true });
    expect(core.boardSelectors.undoOffer(NOW + UNDO_WINDOW_MS)).toBeNull();
    core.send({ type: 'undoRequested', at: NOW + UNDO_WINDOW_MS });
    expect(calls).toHaveLength(1);
    core.send({ type: 'undoRequested', at: NOW + 1 });
    expect(calls[1]?.input).toEqual({ taskId: 'a', statusId: 'todo', position: { after: 'b' }, version: 2 });
    expect(core.boardSelectors.undoOffer(NOW + 1)?.canUndo).toBe(false);
    calls[1]?.resolve({ ok: true, version: 3, wipExceeded: false });
    await flush();
    expect(core.boardSelectors.undoOffer(NOW + 1)).toBeNull();
    expect(core.boardSelectors.withMoves([task('a', 'review', 'V5', { version: 2 })])[0]).toMatchObject({ statusId: 'todo', rank: 'V2', version: 3 });
  });

  it('rolls back a refused move, asks for a refetch and keeps the error until the next intent', async () => {
    const { gateway, calls } = deferred();
    const core = createTaskBoardCore({ gateway, generateId: () => crypto.randomUUID(), now: () => NOW });
    let notified = 0;
    const unsubscribe = core.subscribe(() => { notified += 1; });
    core.send(moved());
    calls[0]?.resolve({ ok: false, error: 'precondition_failed' });
    await flush();
    expect(core.boardSelectors.withMoves([task('a', 'todo', 'V2')])[0]).toMatchObject({ statusId: 'todo', saving: false });
    expect(core.boardSelectors.snapshot()).toMatchObject({ failure: { error: 'precondition_failed' }, failureRev: 1, committedRev: 0 });
    expect(core.boardSelectors.undoOffer(NOW)).toBeNull();
    core.send({ type: 'undoClosed' });
    expect(core.boardSelectors.snapshot().failure).toBeNull();
    expect(notified).toBeGreaterThan(1);
    unsubscribe();
  });

  it('reports a refused undo and closes its offer, since a retry would resend the same stale version', async () => {
    const { gateway, calls } = deferred();
    const core = createTaskBoardCore({ gateway, generateId: () => crypto.randomUUID(), now: () => NOW });
    core.send(moved());
    calls[0]?.resolve({ ok: true, version: 2, wipExceeded: false });
    await flush();
    core.send({ type: 'undoRequested', at: NOW });
    calls[1]?.resolve({ ok: false, error: 'precondition_failed' });
    await flush();
    expect(core.boardSelectors.snapshot()).toMatchObject({ restoringOpId: null, undo: null, failure: { error: 'precondition_failed' }, failureRev: 1 });
    core.send({ type: 'failureClosed', at: NOW });
    expect(core.boardSelectors.undoOffer(NOW)).toBeNull();
    core.send({ type: 'undoRequested', at: NOW });
    expect(calls).toHaveLength(2);
  });

  it('keeps the undo offer after a transport failure so the user can retry within the window', async () => {
    const { gateway, calls } = deferred();
    const core = createTaskBoardCore({ gateway, generateId: () => crypto.randomUUID(), now: () => NOW });
    core.send(moved());
    calls[0]?.resolve({ ok: true, version: 2, wipExceeded: false });
    await flush();
    core.send({ type: 'undoRequested', at: NOW + 1 });
    calls[1]?.resolve({ ok: false, error: 'internal', retryable: true });
    await flush();
    expect(core.boardSelectors.snapshot()).toMatchObject({ restoringOpId: null, failure: { error: 'internal' }, failureRev: 1, undo: { taskId: 'a', version: 2 } });
    core.send({ type: 'failureClosed', at: NOW + 2 });
    expect(core.boardSelectors.undoOffer(NOW + 2)?.canUndo).toBe(true);
    core.send({ type: 'undoRequested', at: NOW + 2 });
    expect(calls[2]?.input).toEqual({ taskId: 'a', statusId: 'todo', position: { after: 'b' }, version: 2 });
  });

  it('keeps the undo offer of a newer move when an older undo settles', async () => {
    const { gateway, calls } = deferred();
    const core = createTaskBoardCore({ gateway, generateId: () => crypto.randomUUID(), now: () => NOW });
    core.send(moved());
    calls[0]?.resolve({ ok: true, version: 2, wipExceeded: false });
    await flush();
    core.send({ type: 'undoRequested', at: NOW });
    core.send({ ...moved(), taskId: 'b', title: 'Task B' });
    calls[2]?.resolve({ ok: true, version: 2, wipExceeded: false });
    await flush();
    expect(core.boardSelectors.undoOffer(NOW)).toMatchObject({ title: 'Task B', canUndo: false });
    calls[1]?.resolve({ ok: true, version: 3, wipExceeded: false });
    await flush();
    expect(core.boardSelectors.undoOffer(NOW)).toEqual({ title: 'Task B', columnName: 'Review', wipExceeded: false, undoable: true, canUndo: true });
    core.send({ type: 'undoRequested', at: NOW });
    expect(calls[3]?.input).toMatchObject({ taskId: 'b', version: 2 });
  });

  it('confirms a move out of an archived status without an undo, since that status takes no new tasks', async () => {
    const { gateway, calls } = deferred();
    const core = createTaskBoardCore({ gateway, generateId: () => crypto.randomUUID(), now: () => NOW });
    core.send({ ...moved(), from: null });
    calls[0]?.resolve({ ok: true, version: 2, wipExceeded: false });
    await flush();
    expect(core.boardSelectors.undoOffer(NOW)).toEqual({ title: 'Task A', columnName: 'Review', wipExceeded: false, undoable: false, canUndo: false });
    core.send({ type: 'undoRequested', at: NOW });
    expect(calls).toHaveLength(1);
    expect(core.boardSelectors.snapshot().restoringOpId).toBeNull();
  });

  it('dismisses a refused older undo without dropping the undo offer of a newer move', async () => {
    const { gateway, calls } = deferred();
    const core = createTaskBoardCore({ gateway, generateId: () => crypto.randomUUID(), now: () => NOW });
    core.send(moved());
    calls[0]?.resolve({ ok: true, version: 2, wipExceeded: false });
    await flush();
    core.send({ type: 'undoRequested', at: NOW });
    core.send({ ...moved(), taskId: 'b', title: 'Task B' });
    calls[2]?.resolve({ ok: true, version: 2, wipExceeded: false });
    await flush();
    calls[1]?.resolve({ ok: false, error: 'conflict' });
    await flush();
    expect(core.boardSelectors.snapshot().failure).toEqual({ error: 'conflict', at: NOW });
    core.send({ type: 'failureClosed', at: NOW });
    expect(core.boardSelectors.snapshot().failure).toBeNull();
    expect(core.boardSelectors.undoOffer(NOW)).toMatchObject({ title: 'Task B', canUndo: true });
    core.send({ type: 'undoRequested', at: NOW });
    expect(calls[3]?.input).toMatchObject({ taskId: 'b', version: 2 });
  });

  it('pauses the undo window of a newer move while a refused older undo hides it', async () => {
    const { gateway, calls } = deferred();
    const time = clock();
    const core = createTaskBoardCore({ gateway, generateId: () => crypto.randomUUID(), now: time.now });
    core.send(moved());
    calls[0]?.resolve({ ok: true, version: 2, wipExceeded: false });
    await flush();
    core.send({ type: 'undoRequested', at: NOW });
    core.send({ ...moved(NOW + 500), taskId: 'b', title: 'Task B' });
    time.set(NOW + 1_000);
    calls[2]?.resolve({ ok: true, version: 2, wipExceeded: false });
    await flush();
    time.set(NOW + 2_000);
    calls[1]?.resolve({ ok: false, error: 'conflict' });
    await flush();
    time.set(NOW + 2_500);
    core.send({ ...moved(NOW + 2_500), taskId: 'c', title: 'Task C' });
    time.set(NOW + 3_000);
    calls[3]?.resolve({ ok: false, error: 'precondition_failed' });
    await flush();
    expect(core.boardSelectors.snapshot().failure).toEqual({ error: 'precondition_failed', at: NOW + 3_000 });
    core.send({ type: 'failureClosed', at: NOW + 15_000 });
    expect(core.boardSelectors.undoOffer(NOW + 15_000)).toMatchObject({ title: 'Task B', canUndo: true });
    expect(core.boardSelectors.undoOffer(NOW + 15_000 + 8_499)).not.toBeNull();
    expect(core.boardSelectors.undoOffer(NOW + 15_000 + 8_500)).toBeNull();
    core.send({ type: 'undoRequested', at: NOW + 15_001 });
    expect(calls[4]?.input).toMatchObject({ taskId: 'b', version: 2 });
  });

  it('pauses the undo window of a move confirmed while an error is already showing from that moment on', async () => {
    const { gateway, calls } = deferred();
    const time = clock();
    const core = createTaskBoardCore({ gateway, generateId: () => crypto.randomUUID(), now: time.now });
    core.send({ ...moved(), taskId: 'b', title: 'Task B' });
    core.send(moved());
    time.set(NOW + 1_000);
    calls[1]?.resolve({ ok: false, error: 'conflict' });
    await flush();
    time.set(NOW + 2_000);
    calls[0]?.resolve({ ok: true, version: 2, wipExceeded: false });
    await flush();
    core.send({ type: 'failureClosed', at: NOW + 30_000 });
    expect(core.boardSelectors.undoOffer(NOW + 30_000 + UNDO_WINDOW_MS - 1)).toMatchObject({ title: 'Task B', canUndo: true });
    expect(core.boardSelectors.undoOffer(NOW + 30_000 + UNDO_WINDOW_MS)).toBeNull();
  });

  it('does not bring back an undo offer that had already expired before the error appeared', async () => {
    const { gateway, calls } = deferred();
    const time = clock();
    const core = createTaskBoardCore({ gateway, generateId: () => crypto.randomUUID(), now: time.now });
    core.send({ ...moved(), taskId: 'b', title: 'Task B' });
    calls[0]?.resolve({ ok: true, version: 2, wipExceeded: false });
    await flush();
    core.send(moved(NOW + 11_000));
    time.set(NOW + 12_000);
    calls[1]?.resolve({ ok: false, error: 'conflict' });
    await flush();
    core.send({ type: 'failureClosed', at: NOW + 20_000 });
    expect(core.boardSelectors.undoOffer(NOW + 20_000)).toBeNull();
  });

  it('counts the undo window from when the move is confirmed, not from the drop', async () => {
    const { gateway, calls } = deferred();
    const time = clock();
    const core = createTaskBoardCore({ gateway, generateId: () => crypto.randomUUID(), now: time.now });
    core.send(moved(NOW));
    time.set(NOW + 12_000);
    calls[0]?.resolve({ ok: true, version: 2, wipExceeded: false });
    await flush();
    expect(core.boardSelectors.undoOffer(NOW + 12_001)?.canUndo).toBe(true);
    expect(core.boardSelectors.undoOffer(NOW + 12_000 + UNDO_WINDOW_MS)).toBeNull();
    core.send({ type: 'undoRequested', at: NOW + 12_001 });
    expect(calls).toHaveLength(2);
  });

  it('stamps a completion time on a card moved into a completed status so the recent filter keeps it', () => {
    const state = { ops: [{ opId: '1', taskId: 'a', statusId: 'done', category: 'completed' as const, rank: 'V1', at: NOW, committedVersion: null }], undo: null, restoringOpId: null, failure: null, committedRev: 0, failureRev: 0 };
    expect(applyMoves(state, [task('a', 'todo', 'V2')])[0]).toMatchObject({ completedAt: new Date(NOW).toISOString(), cancelledAt: null });
    expect(undoOfferOf(state, NOW)).toBeNull();
  });
});
