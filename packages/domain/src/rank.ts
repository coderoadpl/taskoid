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

export const generateKeyBetween = (before: string | null, after: string | null): string => {
  if (before !== null) rankSchema.parse(before);
  if (after !== null) rankSchema.parse(after);
  if (before !== null && after !== null && before >= after) throw new Error('Rank anchors must be ascending');
  return midpoint(before ?? '', after);
};
