import { createHash, createHmac, randomBytes, randomInt, timingSafeEqual } from 'node:crypto';
import type { OAuthCrypto } from '#core/oauth-port.js';

const USER_CODE_ALPHABET = 'BCDFGHJKLMNPQRSTVWXZ';
const USER_CODE_LENGTH = 8;

export const createOAuthCrypto = (keys: { current: number; peppers: ReadonlyMap<number, string> }): OAuthCrypto => ({
  currentPepperVersion: keys.current,
  newSelector: () => randomBytes(12).toString('hex'),
  newSecret: () => randomBytes(32).toString('base64url'),
  newUserCode: () => Array.from({ length: USER_CODE_LENGTH }, () => USER_CODE_ALPHABET.charAt(randomInt(USER_CODE_ALPHABET.length))).join(''),
  digest: (kind, pepperVersion, selector, secret) => {
    const pepper = keys.peppers.get(pepperVersion);
    return pepper === undefined ? null : createHmac('sha256', pepper).update(`taskoid-oauth-v1:${kind}:${selector}:${secret}`).digest('hex');
  },
  equals: (left, right) => {
    const a = Buffer.from(left, 'utf8');
    const b = Buffer.from(right, 'utf8');
    return a.length === b.length && timingSafeEqual(a, b);
  },
  s256: (verifier) => createHash('sha256').update(verifier, 'ascii').digest('base64url'),
});
