import { describe, expect, it } from 'vitest';
import { EPIC_STATES, EPIC_TRANSITIONS, epicProgress, epicTransition, isClosedEpicState, newEpicSchema, validateEpicDates, type EpicAction, type EpicProgressBucket } from './epic.js';

const at = '2026-11-29T10:00:00.000Z';
const earlier = '2026-11-01T10:00:00.000Z';
const ACTIONS: readonly EpicAction[] = ['start', 'complete', 'cancel', 'reopen'];
const ALLOWED: Record<string, string | null> = {
  'planned start': 'active', 'planned complete': 'completed', 'planned cancel': 'cancelled', 'planned reopen': null,
  'active start': null, 'active complete': 'completed', 'active cancel': 'cancelled', 'active reopen': null,
  'completed start': null, 'completed complete': null, 'completed cancel': null, 'completed reopen': 'active',
  'cancelled start': null, 'cancelled complete': null, 'cancelled cancel': null, 'cancelled reopen': 'active',
};
const bucket = (patch: Partial<EpicProgressBucket>): EpicProgressBucket => ({ root: true, statusCategory: 'unstarted', pointsScheme: false, count: 1, estimate: 0, unestimated: 1, ...patch });

describe('epic transition table (ADR-0018 decision 5)', () => {
  it.each(EPIC_STATES.flatMap((state) => ACTIONS.map((action) => [state, action] as const)))('%s --%s--> matches the table', (state, action) => {
    const expected = ALLOWED[`${state} ${action}`];
    expect(EPIC_TRANSITIONS[state][action]).toBe(expected);
    const result = epicTransition({ state, startedAt: earlier, completedAt: state === 'completed' ? earlier : null, cancelledAt: state === 'cancelled' ? earlier : null }, action, at);
    if (expected === null) expect(result).toMatchObject({ ok: false, error: { code: 'conflict', details: { reason: 'invalid_transition', state, action } } });
    else expect(result).toMatchObject({ ok: true, value: { state: expected } });
  });

  it('rejects planned → reopen and completed → start', () => {
    expect(epicTransition({ state: 'planned', startedAt: null, completedAt: null, cancelledAt: null }, 'reopen', at).ok).toBe(false);
    expect(epicTransition({ state: 'completed', startedAt: earlier, completedAt: earlier, cancelledAt: null }, 'start', at).ok).toBe(false);
  });

  it('sets the server timestamps and reopens to planned when the epic never started', () => {
    expect(epicTransition({ state: 'planned', startedAt: null, completedAt: null, cancelledAt: null }, 'start', at)).toEqual({ ok: true, value: { state: 'active', startedAt: at, completedAt: null, cancelledAt: null } });
    expect(epicTransition({ state: 'planned', startedAt: null, completedAt: null, cancelledAt: null }, 'complete', at)).toEqual({ ok: true, value: { state: 'completed', startedAt: null, completedAt: at, cancelledAt: null } });
    expect(epicTransition({ state: 'active', startedAt: earlier, completedAt: null, cancelledAt: null }, 'cancel', at)).toEqual({ ok: true, value: { state: 'cancelled', startedAt: earlier, completedAt: null, cancelledAt: at } });
    expect(epicTransition({ state: 'cancelled', startedAt: null, completedAt: null, cancelledAt: earlier }, 'reopen', at)).toEqual({ ok: true, value: { state: 'planned', startedAt: null, completedAt: null, cancelledAt: null } });
    expect(epicTransition({ state: 'completed', startedAt: earlier, completedAt: earlier, cancelledAt: null }, 'reopen', at)).toEqual({ ok: true, value: { state: 'active', startedAt: earlier, completedAt: null, cancelledAt: null } });
  });

  it('closes completed and cancelled only', () => {
    expect(EPIC_STATES.filter(isClosedEpicState)).toEqual(['completed', 'cancelled']);
  });
});

describe('epic fields', () => {
  it('rejects targetOn before startOn as validation and accepts equal or open dates', () => {
    expect(validateEpicDates({ startOn: '2026-12-10', targetOn: '2026-12-09' })).toMatchObject({ ok: false, error: { code: 'validation', details: { fieldErrors: { targetOn: [expect.any(String)] } } } });
    expect(validateEpicDates({ startOn: '2026-12-10', targetOn: '2026-12-10' }).ok).toBe(true);
    expect(validateEpicDates({ startOn: null, targetOn: '2026-12-01' }).ok).toBe(true);
    expect(newEpicSchema.safeParse({ name: 'Launch', startOn: '2026-12-10', targetOn: '2026-12-01' }).success).toBe(false);
    for (const field of ['startOn', 'targetOn']) {
      expect(newEpicSchema.safeParse({ name: 'Launch', [field]: '0000-01-01' }).success).toBe(false);
      expect(newEpicSchema.safeParse({ name: 'Launch', [field]: '0001-01-01' }).success).toBe(true);
      expect(newEpicSchema.safeParse({ name: 'Launch', [field]: '9999-12-31' }).success).toBe(true);
    }
    expect(newEpicSchema.parse({ name: '  Launch hosted beta  ' })).toEqual({ name: 'Launch hosted beta', description: '', ownerActorId: null, startOn: null, targetOn: null, color: 'gray' });
  });

  it('bounds the name to 120 code points and the description to 32 KiB', () => {
    expect(newEpicSchema.safeParse({ name: '😀'.repeat(120) }).success).toBe(true);
    expect(newEpicSchema.safeParse({ name: 'x'.repeat(121) }).success).toBe(false);
    expect(newEpicSchema.safeParse({ name: 'x', description: 'ą'.repeat(16385) }).success).toBe(false);
    expect(newEpicSchema.safeParse({ name: 'x', state: 'active' }).success).toBe(false);
  });
});

describe('epic progress (ADR-0018 decision 7)', () => {
  it('counts root tasks only and keeps cancelled work out of the denominator', () => {
    const progress = epicProgress([
      bucket({ statusCategory: 'completed', count: 2 }), bucket({ statusCategory: 'started' }), bucket({ statusCategory: 'backlog' }), bucket({ statusCategory: 'unstarted' }),
      bucket({ statusCategory: 'cancelled', count: 3 }), bucket({ root: false, statusCategory: 'completed', count: 5 }),
    ]);
    expect(progress).toEqual({ total: 8, notStarted: 2, started: 1, completed: 2, cancelled: 3, percent: 40, points: null });
  });

  it('floors the percentage', () => {
    expect(epicProgress([bucket({ statusCategory: 'completed' }), bucket({ statusCategory: 'started', count: 2 })]).percent).toBe(33);
    expect(epicProgress([bucket({ statusCategory: 'completed', count: 2 })]).percent).toBe(100);
  });

  it('returns a null percentage for an empty denominator', () => {
    expect(epicProgress([]).percent).toBeNull();
    expect(epicProgress([bucket({ statusCategory: 'cancelled', count: 2 })])).toMatchObject({ total: 2, cancelled: 2, percent: null });
    expect(epicProgress([bucket({ root: false })])).toMatchObject({ total: 0, percent: null });
  });

  it('sums points only over points projects, never with other schemes, and nulls them without one', () => {
    expect(epicProgress([bucket({ estimate: 30, unestimated: 0 })]).points).toBeNull();
    expect(epicProgress([
      bucket({ pointsScheme: true, statusCategory: 'completed', count: 2, estimate: 5, unestimated: 0 }),
      bucket({ pointsScheme: true, statusCategory: 'started', count: 2, estimate: 3, unestimated: 1 }),
      bucket({ pointsScheme: true, statusCategory: 'cancelled', estimate: 8, unestimated: 0 }),
      bucket({ pointsScheme: false, statusCategory: 'completed', estimate: 120, unestimated: 0 }),
      bucket({ pointsScheme: true, root: false, statusCategory: 'completed', estimate: 13, unestimated: 0 }),
    ]).points).toEqual({ total: 8, completed: 5, unestimated: 1 });
  });

  it('holds its invariants over every bucket mix', () => {
    const categories = ['backlog', 'unstarted', 'started', 'completed', 'cancelled'] as const;
    let state = 7;
    const next = (n: number) => { state = (state * 1103515245 + 12345) % 2147483648; return state % n; };
    for (let run = 0; run < 500; run++) {
      const buckets = Array.from({ length: next(8) }, () => bucket({ root: next(4) !== 0, statusCategory: categories[next(5)] ?? 'backlog', pointsScheme: next(2) === 0, count: next(5), estimate: next(20), unestimated: next(3) }));
      const progress = epicProgress(buckets);
      expect(progress.notStarted + progress.started + progress.completed + progress.cancelled).toBe(progress.total);
      expect(progress.total).toBe(buckets.filter((b) => b.root).reduce((sum, b) => sum + b.count, 0));
      if (progress.percent !== null) expect(progress.percent).toBe(Math.floor((100 * progress.completed) / (progress.total - progress.cancelled)));
      else expect(progress.total - progress.cancelled).toBe(0);
      if (progress.points) expect(progress.points.completed).toBeLessThanOrEqual(progress.points.total);
    }
  });
});
