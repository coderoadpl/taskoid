import { describe, expect, it } from 'vitest';

import { decodePublicId, encodePublicId, PUBLIC_ID_PREFIXES, type PublicIdPrefix } from './public-id.js';

const uuid = '01234567-89ab-cdef-0123-456789abcdef';

const samples = (): string[] => {
  let state = 0x12345678;
  const word = () => {
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    return (state >>> 0).toString(16).padStart(8, '0');
  };
  return Array.from({ length: 10_000 }, () => {
    const hex = word() + word() + word() + word();
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
  });
};

describe('public id codec', () => {
  it('pins the closed PRD 6.1 prefix list', () => {
    expect(PUBLIC_ID_PREFIXES).toEqual([
      'wsp', 'prj', 'sts', 'sec', 'tsk', 'lbl', 'fld', 'cmt', 'att', 'act', 'wl', 'rem',
      'rec', 'tpl', 'viw', 'spr', 'epc', 'rel', 'opt', 'pln', 'tok', 'aud', 'whk', 'usr', 'ins', 'grt',
    ]);
    expect(decodePublicId('foo', `foo_${'0'.repeat(26)}`)).toBeNull();
  });

  it.each(PUBLIC_ID_PREFIXES)('round-trips the closed %s prefix', (prefix: PublicIdPrefix) => {
    const id = encodePublicId(prefix, uuid);
    expect(id).toMatch(new RegExp(`^${prefix}_[0-7][0-9abcdefghjkmnpqrstvwxyz]{25}$`));
    expect(decodePublicId(prefix, id)).toBe(uuid);
  });

  const seeded = samples();

  it.each([0, 1, 2, 3])('round-trips seeded UUID batch %i of 10,000', (batch) => {
    const uuids = seeded.slice(batch * 2500, (batch + 1) * 2500);
    expect(uuids.map((value) => decodePublicId('tsk', encodePublicId('tsk', value)))).toEqual(uuids);
  });

  it('preserves UUID byte order across 10,000 seeded UUIDs', () => {
    const ids = [...seeded].sort().map((value) => encodePublicId('tsk', value));
    expect([...ids].sort()).toEqual(ids);
  });

  it('pins the zero and maximum 128-bit values', () => {
    expect(encodePublicId('tsk', '00000000-0000-0000-0000-000000000000')).toBe(`tsk_${'0'.repeat(26)}`);
    expect(encodePublicId('tsk', 'ffffffff-ffff-ffff-ffff-ffffffffffff')).toBe(`tsk_7${'z'.repeat(25)}`);
    expect(decodePublicId('tsk', `tsk_7${'z'.repeat(25)}`)).toBe('ffffffff-ffff-ffff-ffff-ffffffffffff');
  });

  it.each([
    null, undefined, 123, {}, '', 'tsk_', `tsk_${'0'.repeat(25)}`, `tsk_${'0'.repeat(27)}`,
    `tsk_8${'0'.repeat(25)}`, `tsk_${'Z'.repeat(26)}`, `TSK_${'0'.repeat(26)}`,
    ...['i', 'l', 'o', 'u', '-', ' ', '\n'].map((char) => `tsk_0${char}${'0'.repeat(24)}`),
    `foo_${'0'.repeat(26)}`, `wsp_${'0'.repeat(26)}`, `tsk_${'0'.repeat(26)}\n`,
  ])('rejects invalid public input %j without throwing', (input) => {
    expect(decodePublicId('tsk', input)).toBeNull();
  });

  it.each([null, undefined, 123, {}, '', 'task', 'TSK', 'foo'])('rejects invalid prefix %j in both directions', (prefix) => {
    expect(encodePublicId(prefix, uuid)).toBeNull();
    expect(decodePublicId(prefix, `tsk_${'0'.repeat(26)}`)).toBeNull();
  });

  it.each([null, undefined, 123, {}, '', 'not-a-uuid', `${uuid}\n`, uuid.replace('0', 'g')])('rejects invalid UUID %j without throwing', (input) => {
    expect(encodePublicId('tsk', input)).toBeNull();
  });
});
