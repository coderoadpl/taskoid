import { describe, expect, it } from 'vitest';
import { notFound } from '@taskoid/domain';

import { errorResult, markUntrusted, successResult, truncateToBudget } from './shape.js';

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
    expect(truncateToBudget(data, 1000)).toEqual({ data, truncated: false });
  });

  it('drops trailing items of the largest array before shortening strings', () => {
    const data = { items: Array.from({ length: 50 }, (_, n) => ({ id: n })), note: 'n' };
    const result = truncateToBudget(data, 200);
    expect(result.truncated).toBe(true);
    expect(JSON.stringify(result.data).length).toBeLessThanOrEqual(200);
    expect(data.items).toHaveLength(50);
  });

  it('halves long strings when no array is left', () => {
    const result = truncateToBudget({ text: 'y'.repeat(1000) }, 300);
    expect(result.truncated).toBe(true);
    expect(JSON.stringify(result.data).length).toBeLessThanOrEqual(300);
    expect(JSON.stringify(result.data)).toContain('…');
  });
});

describe('tool results', () => {
  it('carries meta and a text copy on success and an RFC 9457 problem on error', () => {
    const success = successResult({ title: 't' }, 'req-1', 'c2');
    expect(success.structuredContent).toEqual({ ok: true, data: { untrustedTitle: 't' }, meta: { requestId: 'req-1', schemaVersion: '1', nextCursor: 'c2', truncated: false } });
    const failure = errorResult(notFound('Task not found'), 'mcp:tools/get_tasks', 'req-2');
    expect(failure.isError).toBe(true);
    expect(failure.structuredContent['error']).toMatchObject({ code: 'not_found', status: 404, title: 'not found', instance: 'mcp:tools/get_tasks', requestId: 'req-2', detail: 'Task not found' });
    expect(JSON.parse(failure.content[0]?.text ?? '')).toEqual(failure.structuredContent);
  });
});
