import { describe, expect, it } from 'vitest';
import { timezoneSchema, workspaceUpdateSchema } from './workspace.js';
import { normalizeSlug } from './slug.js';

describe('workspace settings', () => {
  it('validates IANA timezone with Intl and bounded weekStart and locale', () => {
    for (const timezone of ['UTC', 'Europe/Warsaw', 'America/New_York']) expect(timezoneSchema.safeParse(timezone).success).toBe(true);
    for (const timezone of ['', '+01:00', '-05:00', 'Not/AZone', 'x'.repeat(101)]) expect(timezoneSchema.safeParse(timezone).success).toBe(false);
    for (const input of [{ weekStart: 0 }, { weekStart: 8 }, { weekStart: 1.2 }, { locale: 'de' }, { name: '' }, { name: 'x'.repeat(121) }, { extra: true }, {}]) expect(workspaceUpdateSchema.safeParse(input).success).toBe(false);
    expect(workspaceUpdateSchema.parse({ name: '  Home  ', weekStart: 7, locale: 'pl' })).toEqual({ name: 'Home', weekStart: 7, locale: 'pl' });
  });
  it('Zażółć gęślą jaźń slugs to zazolc-gesla-jazn', () => {
    expect(normalizeSlug('Zażółć gęślą jaźń')).toBe('zazolc-gesla-jazn');
    expect(normalizeSlug('ŁÓDŹ')).toBe('lodz');
  });
});
