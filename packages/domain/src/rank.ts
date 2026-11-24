import { z } from 'zod';

const alphabet = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';
export const rankSchema = z.string().regex(/^[0-9A-Za-z]*[1-9A-Za-z]$/);

const midpoint = (lower: string, upper: string | null): string => {
  const a = lower[0] ?? '0';
  const b = upper?.[0];
  if (b === a) return a + midpoint(lower.slice(1), upper?.slice(1) ?? null);
  const low = alphabet.indexOf(a);
  const high = b === undefined ? alphabet.length : alphabet.indexOf(b);
  if (high - low > 1) return alphabet[Math.floor((low + high) / 2)] ?? 'V';
  return a + midpoint(lower.slice(1), null);
};

const integerLength = (head: number) => head < 31 ? 32 - head : head - 29;
const integerPart = (key: string) => {
  const length = integerLength(alphabet.indexOf(key.charAt(0)));
  return key.slice(0, length).padEnd(length, '0');
};
const stepInteger = (integer: string, direction: 1 | -1): string | null => {
  const digits = [...integer.slice(1)];
  for (let i = digits.length - 1; i >= 0; i--) {
    const value = alphabet.indexOf(digits[i] ?? '0') + direction;
    if (value >= 0 && value < alphabet.length) {
      digits[i] = alphabet.charAt(value);
      return integer.charAt(0) + digits.join('');
    }
    digits[i] = direction === 1 ? '0' : 'z';
  }
  const head = alphabet.indexOf(integer.charAt(0)) + direction;
  if (head < 0 || head >= alphabet.length) return null;
  return alphabet.charAt(head) + (direction === 1 ? '0' : 'z').repeat(integerLength(head) - 1);
};

export const generateKeyBetween = (before: string | null, after: string | null): string => {
  if (before !== null) rankSchema.parse(before);
  if (after !== null) rankSchema.parse(after);
  if (before !== null && after !== null && before >= after) throw new Error('Rank anchors must be ascending');
  if (before === null && after === null) return 'V0V';
  if (after === null && before !== null) {
    const integer = integerPart(before);
    const next = before.length <= integer.length ? integer : stepInteger(integer, 1);
    if (next !== null) return next + 'V';
  }
  if (before === null && after !== null) {
    const previous = stepInteger(integerPart(after), -1);
    if (previous !== null) return previous + 'V';
  }
  return midpoint(before ?? '', after);
};
