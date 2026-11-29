import { describe, expect, it } from 'vitest';
import { isOpenBlocker, normalizeTaskRelation, sameTaskRelation, validateRelationGraph } from './task-relation.js';

const a = '00000000-0000-7000-8000-000000000001';
const b = '00000000-0000-7000-8000-000000000002';

const blocks = (fromTaskId: string, toTaskId: string) => ({ kind: 'blocks' as const, fromTaskId, toTaskId });

describe('task relation domain', () => {
  it.each([
    ['blocks', a, b, 'blocks', a, b], ['blocked_by', b, a, 'blocks', a, b],
    ['relates_to', a, b, 'relates_to', a, b], ['relates_to', b, a, 'relates_to', a, b],
    ['duplicate_of', a, b, 'duplicate_of', a, b], ['duplicate_of', b, a, 'duplicate_of', b, a],
  ] as const)('normalizes %s from %s to %s', (kind, from, to, stored, normalizedFrom, normalizedTo) => {
    expect(normalizeTaskRelation(kind, from, to)).toEqual({ ok: true, value: { kind: stored, fromTaskId: normalizedFrom, toTaskId: normalizedTo } });
    expect(normalizeTaskRelation(kind, from, from)).toMatchObject({ ok: false, error: { code: 'validation' } });
  });

  it('checks long blocker chains without traversing the call stack or treating other kinds as blockers', () => {
    const chain = Array.from({ length: 20_000 }, (_, i) => blocks(String(i), String(i + 1)));
    const back = blocks('20000', '0');
    expect(validateRelationGraph(back, chain)).toMatchObject({ ok: false, error: { code: 'conflict', details: { reason: 'relation_cycle' } } });
    expect(validateRelationGraph({ ...back, kind: 'duplicate_of' }, chain)).toEqual({ ok: true, value: true });
    expect(validateRelationGraph(blocks('20001', '0'), [...chain, { ...blocks('20000', '20001'), kind: 'relates_to' }])).toEqual({ ok: true, value: true });
    expect(validateRelationGraph(blocks('7', 'start'), [blocks('start', '1'), blocks('start', '2'), blocks('2', '1')])).toEqual({ ok: true, value: true });
    expect(sameTaskRelation(back, blocks('0', '20000'))).toBe(false);
    expect(sameTaskRelation(back, { ...back, kind: 'duplicate_of' })).toBe(false);
    expect(sameTaskRelation(back, { ...back })).toBe(true);
  });

  it.each([['backlog', true], ['unstarted', true], ['started', true], ['completed', false], ['cancelled', false]] as const)('counts %s only for incoming blockers', (statusCategory, expected) => {
    expect(isOpenBlocker({ kind: 'blocked_by', task: { statusCategory } })).toBe(expected);
    expect(isOpenBlocker({ kind: 'blocks', task: { statusCategory } })).toBe(false);
  });
});
