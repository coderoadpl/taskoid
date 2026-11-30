import { z } from 'zod';
import { describe, expect, it } from 'vitest';

import {
  PAGE_LIMIT_DEFAULT,
  PAGE_LIMIT_MAX,
  decodeCursor,
  encodeCursor,
  pageQueryInputSchema,
  pageQuerySchema,
  pageQueryString,
  pageSchema,
} from './pagination.js';

const key = { createdAt: '2026-07-03T00:00:00.000Z', id: '3f0c2a52-7d1e-4c8b-9a10-5b6d7e8f9a01' };

describe('cursor codec', () => {
  it('round-trips the sort key and id tiebreak through an opaque url-safe token', () => {
    const cursor = encodeCursor(key);
    expect(cursor).toMatch(/^[A-Za-z0-9_-]+$/);
    expect(cursor).not.toContain(key.id);
    expect(cursor).not.toContain('2026');
    expect(decodeCursor(cursor)).toEqual(key);
  });

  it.each([
    ['not base64', '!!!'],
    ['not json', btoa('not json')],
    ['wrong shape', btoa(JSON.stringify({ createdAt: key.createdAt, id: key.id }))],
    ['not a timestamp', btoa(JSON.stringify(['yesterday', key.id]))],
    ['not a uuid', btoa(JSON.stringify([key.createdAt, 'task-1']))],
  ])('rejects a cursor that is %s', (_label, cursor) => {
    expect(decodeCursor(cursor)).toBeNull();
  });
});

describe('pageQuerySchema', () => {
  it('defaults to the first page of the default size', () => {
    expect(pageQuerySchema.parse({})).toEqual({ after: null, limit: PAGE_LIMIT_DEFAULT });
    expect(PAGE_LIMIT_DEFAULT).toBe(50);
  });

  it('decodes the cursor into the next page key and coerces the limit', () => {
    expect(pageQuerySchema.parse({ cursor: encodeCursor(key), limit: '200' })).toEqual({ after: key, limit: PAGE_LIMIT_MAX });
  });

  it.each([{ limit: '0' }, { limit: String(PAGE_LIMIT_MAX + 1) }, { limit: '1.5' }, { limit: 'two' }, { cursor: 'garbage' }])(
    'rejects %o',
    (query) => {
      expect(pageQuerySchema.safeParse(query).success).toBe(false);
    },
  );

  it('rejects year zero and accepts the first year supported by the cursor queries', () => {
    const cursor = encodeCursor({ ...key, createdAt: '0000-01-01T00:00:00.000Z' });
    expect(decodeCursor(cursor)).toBeNull();
    expect(pageQuerySchema.safeParse({ cursor }).error?.issues).toMatchObject([{ message: 'Invalid cursor' }]);
    const firstYear = { ...key, createdAt: '0001-01-01T00:00:00.000Z' };
    expect(decodeCursor(encodeCursor(firstYear))).toEqual(firstYear);
  });

  it('accepts the same limits on the client side', () => {
    expect(pageQueryInputSchema.parse({ limit: '2' })).toEqual({ limit: 2 });
    expect(pageQueryInputSchema.safeParse({ limit: '201' }).success).toBe(false);
    expect(pageQueryInputSchema.safeParse({ cursor: '' }).success).toBe(false);
  });
});

describe('pageSchema', () => {
  const numbers = pageSchema(z.number());

  it('carries items and a string nextCursor, or null on the last page', () => {
    expect(numbers.parse({ items: [1, 2], nextCursor: 'abc' })).toEqual({ items: [1, 2], nextCursor: 'abc' });
    expect(numbers.parse({ items: [], nextCursor: null })).toEqual({ items: [], nextCursor: null });
    expect(numbers.safeParse({ items: [1] }).success).toBe(false);
    expect(numbers.safeParse({ items: [1], nextCursor: '' }).success).toBe(false);
  });
});

describe('pageQueryString', () => {
  it('serialises only the given parameters', () => {
    expect(pageQueryString({})).toBe('');
    expect(pageQueryString({ limit: 2 })).toBe('?limit=2');
    expect(pageQueryString({ cursor: 'a-b_c', limit: 2 })).toBe('?cursor=a-b_c&limit=2');
  });
});
