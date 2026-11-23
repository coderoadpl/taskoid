import { randomBytes } from 'node:crypto';

import type { IdGenerator } from '#core/ports.js';

const RANDOM_MASK = (1n << 74n) - 1n;
const VARIANT_RANDOM_MASK = (1n << 62n) - 1n;

export const createUuidV7Generator = (): IdGenerator => {
  let lastMillis = -1;
  let random = 0n;
  return {
    nextId: () => {
      const now = Date.now();
      if (now > lastMillis) {
        lastMillis = now;
        random = BigInt(`0x${randomBytes(10).toString('hex')}`) & RANDOM_MASK;
      } else if (random === RANDOM_MASK) {
        lastMillis++;
        random = 0n;
      } else {
        random++;
      }
      const bits = (BigInt(lastMillis) << 80n)
        | (7n << 76n)
        | ((random >> 62n) << 64n)
        | (2n << 62n)
        | (random & VARIANT_RANDOM_MASK);
      const hex = bits.toString(16).padStart(32, '0');
      return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
    },
  };
};
