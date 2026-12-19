import { describe, expect, it } from 'vitest';

import {
  API_TOKEN_LENGTH,
  apiTokenDisplayPrefix,
  apiTokenScopesSchema,
  crc32,
  formatApiToken,
  looksLikeApiToken,
  parseApiToken,
} from './index.js';

const parts = { env: 'live', selector: '0123456789abcdef01234567', secret: 'A'.repeat(42) + 'b' } as const;

describe('api token format', () => {
  it('computes the standard CRC-32 check value', () => {
    expect(crc32('123456789')).toBe(0xcbf43926);
    expect(() => crc32('ż')).toThrow();
  });

  it('round-trips through format and parse', () => {
    const raw = formatApiToken(parts);
    expect(raw).toHaveLength(API_TOKEN_LENGTH);
    expect(raw.startsWith('taskoid_live_v1_0123456789abcdef01234567_')).toBe(true);
    expect(parseApiToken(raw)).toEqual(parts);
    expect(looksLikeApiToken(raw)).toBe(true);
  });

  it('rejects a tampered secret, selector, checksum or length', () => {
    const raw = formatApiToken(parts);
    const flip = (index: number) => `${raw.slice(0, index)}${raw[index] === 'A' ? 'B' : 'A'}${raw.slice(index + 1)}`;
    expect(parseApiToken(flip(50))).toBeNull();
    expect(parseApiToken(raw.replace('0123456789abcdef', 'f123456789abcdef'))).toBeNull();
    expect(parseApiToken(`${raw.slice(0, -1)}${raw.endsWith('0') ? '1' : '0'}`)).toBeNull();
    expect(parseApiToken(`${raw}0`)).toBeNull();
    expect(parseApiToken('taskoid_prod_v1_x')).toBeNull();
    expect(looksLikeApiToken('session-token')).toBe(false);
  });

  it('refuses malformed parts', () => {
    expect(() => formatApiToken({ ...parts, selector: 'XYZ' })).toThrow();
    expect(() => formatApiToken({ ...parts, secret: 'short' })).toThrow();
  });

  it('shows only a short display prefix', () => {
    expect(apiTokenDisplayPrefix('live', parts.selector)).toBe('taskoid_live_v1_012345…');
  });

  it('requires at least one unique known scope', () => {
    expect(apiTokenScopesSchema.safeParse([]).success).toBe(false);
    expect(apiTokenScopesSchema.safeParse(['tasks:read', 'tasks:read']).success).toBe(false);
    expect(apiTokenScopesSchema.safeParse(['token:manage']).success).toBe(false);
    expect(apiTokenScopesSchema.safeParse(['tasks:read', 'projects:read']).success).toBe(true);
  });
});
