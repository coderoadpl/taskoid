import { describe, expect, it } from 'vitest';
import { createOAuthCrypto } from './oauth-crypto.js';

const crypto = createOAuthCrypto({ current: 2, peppers: new Map([[1, 'a'.repeat(32)], [2, 'b'.repeat(32)]]) });

describe('createOAuthCrypto', () => {
  it('computes the S256 challenge as unpadded base64url SHA-256', async () => {
    const verifier = 'dBjftJeZ4CVP-mJ92K9DWdPYXrxCEq6XSVvJ-QF1bh6';
    const digest = new Uint8Array(await globalThis.crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier)));
    const expected = btoa(String.fromCharCode(...digest)).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
    expect(crypto.s256(verifier)).toBe(expected);
    expect(expected).toBe('pTk3gnpW2RW38aDH-CoMydurtJ7_0MpgaYEbMehsuJo');
  });

  it('separates digests by kind and pepper and refuses an unknown pepper', () => {
    const code = crypto.digest('code', 2, 'a'.repeat(24), 's'.repeat(43));
    expect(code).toMatch(/^[0-9a-f]{64}$/);
    expect(crypto.digest('refresh', 2, 'a'.repeat(24), 's'.repeat(43))).not.toBe(code);
    expect(crypto.digest('code', 1, 'a'.repeat(24), 's'.repeat(43))).not.toBe(code);
    expect(crypto.digest('code', 3, 'a'.repeat(24), 's'.repeat(43))).toBeNull();
  });

  it('mints selectors and secrets in the wire shape and compares in constant time', () => {
    expect(crypto.newSelector()).toMatch(/^[0-9a-f]{24}$/);
    expect(crypto.newSecret()).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(crypto.currentPepperVersion).toBe(2);
    expect(crypto.equals('abc', 'abc')).toBe(true);
    expect(crypto.equals('abc', 'abd')).toBe(false);
    expect(crypto.equals('abc', 'abcd')).toBe(false);
  });
});
