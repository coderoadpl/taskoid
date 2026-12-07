import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { notFound } from '@taskoid/domain';

import { MAX_RESULT_CHARS, errorResult, markUntrusted, proposalResult, serializedSize, successResult, truncateToBudget, type PagedData } from './shape.js';

const within = (limit: number) => (candidate: unknown) => serializedSize(candidate) <= limit;

describe('markUntrusted', () => {
  it('renames user-text string fields at any depth and keeps everything else', () => {
    expect(markUntrusted({ id: 't', title: 'x', name: 7, items: [{ description: 'd', labels: [{ name: 'l' }] }], body: null })).toEqual({
      id: 't', untrustedTitle: 'x', name: 7, items: [{ untrustedDescription: 'd', labels: [{ untrustedName: 'l' }] }], body: null,
    });
  });
});

describe('truncateToBudget', () => {
  it('leaves data within budget untouched', () => {
    const data = { items: [1, 2, 3] };
    expect(truncateToBudget(data, within(1000))).toEqual({ data, truncated: false });
  });

  it('drops trailing items of the largest array before shortening strings', () => {
    const data = { items: Array.from({ length: 50 }, (_, n) => ({ id: n })), note: 'n' };
    const result = truncateToBudget(data, within(200));
    expect(result.truncated).toBe(true);
    expect(serializedSize(result.data)).toBeLessThanOrEqual(200);
    expect(data.items).toHaveLength(50);
  });

  it('halves long strings when no array is left or arrays must be kept', () => {
    const result = truncateToBudget({ text: 'y'.repeat(1000) }, within(300));
    expect(result.truncated).toBe(true);
    expect(serializedSize(result.data)).toBeLessThanOrEqual(300);
    expect(JSON.stringify(result.data)).toContain('…');
    const kept = truncateToBudget({ items: ['z'.repeat(1000)] }, within(300), { keepArrays: true });
    expect(kept.data).toMatchObject({ items: [expect.stringContaining('…')] });
  });
});

const pagedOf = (count: number, size: number): PagedData => {
  const items = Array.from({ length: count }, (_, n) => ({ id: `item-${n}`, title: 'x'.repeat(size) }));
  return { items, build: (kept, dropped) => ({ items: kept, dropped }), resumeAfter: (index) => `after-${index}` };
};

describe('tool results', () => {
  it('carries meta and a text copy on success and an RFC 9457 problem on error', () => {
    const success = successResult({ title: 't' }, 'req-1', 'c2');
    expect(success.structuredContent).toEqual({ ok: true, data: { untrustedTitle: 't' }, meta: { requestId: 'req-1', schemaVersion: '1', nextCursor: 'c2', truncated: false } });
    const failure = errorResult(notFound('Task not found'), 'mcp:tools/get_tasks', 'req-2');
    expect(failure.isError).toBe(true);
    expect(failure.structuredContent['error']).toMatchObject({ code: 'not_found', status: 404, title: 'not found', instance: 'mcp:tools/get_tasks', requestId: 'req-2', detail: 'Task not found' });
    expect(JSON.parse(failure.content[0]?.text ?? '')).toEqual(failure.structuredContent);
  });

  it('keeps the whole result, text copy included, within the budget', () => {
    const result = successResult({ items: Array.from({ length: 200 }, (_, n) => ({ n, title: 'y'.repeat(200) })) }, 'req');
    expect(serializedSize(result)).toBeLessThanOrEqual(MAX_RESULT_CHARS);
    expect(result.structuredContent['meta']).toMatchObject({ truncated: true });
  });

  it('pages instead of dropping: the cursor resumes after the last delivered item', () => {
    const paged = pagedOf(200, 300);
    const result = successResult(null, 'req', 'server-cursor', paged);
    expect(serializedSize(result)).toBeLessThanOrEqual(MAX_RESULT_CHARS);
    const content = result.structuredContent;
    const delivered = z.object({ items: z.array(z.unknown()) }).parse(content['data']).items.length;
    expect(delivered).toBeGreaterThan(1);
    expect(delivered).toBeLessThan(200);
    expect(content['meta']).toMatchObject({ truncated: true, nextCursor: `after-${delivered - 1}` });
    expect(content['data']).toMatchObject({ dropped: true });
  });

  it('keeps the server cursor when every item fits and shrinks a single oversized item', () => {
    expect(successResult(null, 'req', 'server-cursor', pagedOf(3, 10)).structuredContent['meta']).toMatchObject({ truncated: false, nextCursor: 'server-cursor' });
    const huge = successResult(null, 'req', null, pagedOf(2, 60_000));
    expect(serializedSize(huge)).toBeLessThanOrEqual(MAX_RESULT_CHARS);
    expect(huge.structuredContent['meta']).toMatchObject({ truncated: true, nextCursor: 'after-0' });
  });
});

describe('proposalResult', () => {
  const planOf = (count: number) => ({
    proposed: true, plan: { tool: 'create_tasks', arguments: { items: Array.from({ length: count }, (_, index) => ({ title: `T${index}`, description: 'd'.repeat(1000) })) } }, hint: 'h',
  });

  it('keeps the executable argument keys of a plan within the budget', () => {
    const result = proposalResult(planOf(2), 'mcp:tools/create_tasks', 'req');
    expect(result.isError).toBeUndefined();
    expect(result.structuredContent).toMatchObject({ ok: true, data: planOf(2), meta: { truncated: false } });
  });

  it('answers payload_too_large for a plan over the budget and never truncates it', () => {
    const result = proposalResult(planOf(40), 'mcp:tools/create_tasks', 'req');
    expect(result.isError).toBe(true);
    expect(result.structuredContent).toMatchObject({ ok: false, error: { code: 'payload_too_large', detail: expect.stringContaining('split it into fewer operations') } });
    expect(serializedSize(result)).toBeLessThanOrEqual(MAX_RESULT_CHARS);
  });
});
