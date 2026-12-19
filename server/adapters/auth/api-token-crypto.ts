import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import type { ApiTokenEnv } from '@taskoid/domain';
import type { ApiTokenCrypto } from '#core/api-token-port.js';

export const createApiTokenCrypto = (
  env: ApiTokenEnv,
  keys: { current: number; peppers: ReadonlyMap<number, string> },
): ApiTokenCrypto => ({
  env,
  currentPepperVersion: keys.current,
  newSelector: () => randomBytes(12).toString('hex'),
  newSecret: () => randomBytes(32).toString('base64url'),
  digest: (pepperVersion, selector, secret) => {
    const pepper = keys.peppers.get(pepperVersion);
    return pepper === undefined ? null : createHmac('sha256', pepper).update(`taskoid-pat-v1:${selector}:${secret}`).digest('hex');
  },
  equals: (left, right) => {
    const a = Buffer.from(left, 'utf8');
    const b = Buffer.from(right, 'utf8');
    return a.length === b.length && timingSafeEqual(a, b);
  },
});
