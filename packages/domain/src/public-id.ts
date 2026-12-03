import { z } from 'zod';

export const PUBLIC_ID_PREFIXES = [
  'wsp', 'prj', 'sts', 'sec', 'tsk', 'lbl', 'fld', 'cmt', 'att', 'act', 'wl', 'rem',
  'rec', 'tpl', 'viw', 'spr', 'epc', 'rel', 'opt', 'pln', 'tok', 'aud', 'whk', 'usr', 'ins', 'grt',
] as const;

export type PublicIdPrefix = (typeof PUBLIC_ID_PREFIXES)[number];

const prefixSchema = z.enum(PUBLIC_ID_PREFIXES);
const uuidBitsSchema = z.string().length(36).regex(/^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/);
export const PUBLIC_ID_ALPHABET = '0123456789abcdefghjkmnpqrstvwxyz';
const encodedBitsSchema = z.string().length(26).regex(/^[0-7][0-9abcdefghjkmnpqrstvwxyz]{25}$/);

export const encodePublicId = (prefix: unknown, uuid: unknown): string | null => {
  const parsedPrefix = prefixSchema.safeParse(prefix);
  const parsedUuid = uuidBitsSchema.safeParse(uuid);
  if (!parsedPrefix.success || !parsedUuid.success) return null;
  let bits = BigInt(`0x${parsedUuid.data.replaceAll('-', '')}`);
  let encoded = '';
  for (let i = 0; i < 26; i++) {
    encoded = PUBLIC_ID_ALPHABET[Number(bits & 31n)] + encoded;
    bits >>= 5n;
  }
  return `${parsedPrefix.data}_${encoded}`;
};

export const decodePublicId = (prefix: unknown, publicId: unknown): string | null => {
  const parsedPrefix = prefixSchema.safeParse(prefix);
  if (!parsedPrefix.success || typeof publicId !== 'string') return null;
  if (!publicId.startsWith(`${parsedPrefix.data}_`)) return null;
  const encoded = encodedBitsSchema.safeParse(publicId.slice(parsedPrefix.data.length + 1));
  if (!encoded.success) return null;
  let bits = 0n;
  for (const char of encoded.data) bits = (bits << 5n) | BigInt(PUBLIC_ID_ALPHABET.indexOf(char));
  const hex = bits.toString(16).padStart(32, '0');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
};
