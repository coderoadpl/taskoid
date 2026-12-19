import { createHmac } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { formatApiToken, parseApiToken } from '@taskoid/domain';
import { createApiTokenCrypto } from './api-token-crypto.js';

const pepperOne = 'a'.repeat(40);
const pepperTwo = 'b'.repeat(40);
const crypto = createApiTokenCrypto('test', { current: 2, peppers: new Map([[1, pepperOne], [2, pepperTwo]]) });

describe('api token crypto', () => {
  it('mints a selector and secret that format into a parseable token', () => {
    const selector = crypto.newSelector();
    const secret = crypto.newSecret();
    expect(selector).toMatch(/^[0-9a-f]{24}$/);
    expect(secret).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(parseApiToken(formatApiToken({ env: 'test', selector, secret }))).toEqual({ env: 'test', selector, secret });
    expect(crypto.newSelector()).not.toBe(selector);
    expect(crypto.newSecret()).not.toBe(secret);
  });

  it('digests with the pepper of the stored version and never returns the secret', () => {
    const secret = crypto.newSecret();
    const digest = crypto.digest(1, 'f'.repeat(24), secret);
    expect(digest).toBe(createHmac('sha256', pepperOne).update(`taskoid-pat-v1:${'f'.repeat(24)}:${secret}`).digest('hex'));
    expect(digest).toMatch(/^[0-9a-f]{64}$/);
    expect(digest).not.toContain(secret);
    expect(crypto.digest(2, 'f'.repeat(24), secret)).not.toBe(digest);
    expect(crypto.digest(3, 'f'.repeat(24), secret)).toBeNull();
    expect(crypto.currentPepperVersion).toBe(2);
  });

  it('compares digests by value and rejects a length mismatch without throwing', () => {
    const digest = crypto.digest(2, '0'.repeat(24), 'x'.repeat(43)) ?? '';
    const flipped = `${digest.slice(0, 63)}${digest.endsWith('0') ? '1' : '0'}`;
    expect(crypto.equals(digest, String(digest))).toBe(true);
    expect(crypto.equals(digest, flipped)).toBe(false);
    expect(crypto.equals(digest, digest.slice(1))).toBe(false);
    expect(crypto.equals('', '')).toBe(true);
  });
});
