import { describe, expect, it } from 'vitest';
import { timezoneSchema, workspaceUpdateSchema, workspaceSchema, actorSchema, truncateName } from './workspace.js';
import { normalizeSlug } from './slug.js';

describe('workspace settings', () => {
  it('counts and truncates names at Unicode code point boundaries', () => {
    const name = 'a'.repeat(119) + '😀';
    expect(truncateName(name + 'x')).toBe(name);
    expect(workspaceUpdateSchema.parse({ name })).toEqual({ name });
    expect(actorSchema.shape.displayName.parse('😀'.repeat(61))).toBe('😀'.repeat(61));
    expect(actorSchema.shape.displayName.safeParse('😀'.repeat(121)).success).toBe(false);
  });
  it('preserves legacy stored names without applying new-write constraints', () => {
    for (const name of ['x'.repeat(200), '  Legacy  ']) expect(workspaceSchema.shape.name.parse(name)).toBe(name);
  });
  it('validates IANA timezone with Intl and bounded weekStart and locale', () => {
    for (const timezone of ['UTC', 'Europe/Warsaw', 'America/New_York']) expect(timezoneSchema.safeParse(timezone).success).toBe(true);
    for (const timezone of ['', '+01:00', '-05:00', 'Not/AZone', 'x'.repeat(101)]) expect(timezoneSchema.safeParse(timezone).success).toBe(false);
    expect(['US/Pacific-New', 'PST', 'US/Pacific', 'europe/warsaw', 'Etc/UTC'].map((timezone) => timezoneSchema.parse(timezone))).toEqual(['America/Los_Angeles', 'America/Los_Angeles', 'America/Los_Angeles', 'Europe/Warsaw', 'UTC']);
    for (const input of [{ weekStart: 0 }, { weekStart: 8 }, { weekStart: 1.2 }, { locale: 'de' }, { name: '' }, { name: 'x'.repeat(121) }, { extra: true }, {}]) expect(workspaceUpdateSchema.safeParse(input).success).toBe(false);
    expect(workspaceUpdateSchema.parse({ name: '  Home  ', weekStart: 7, locale: 'pl' })).toEqual({ name: 'Home', weekStart: 7, locale: 'pl' });
  });
  it('Zażółć gęślą jaźń slugs to zazolc-gesla-jazn', () => {
    expect(normalizeSlug('Zażółć gęślą jaźń')).toBe('zazolc-gesla-jazn');
    expect(normalizeSlug('ŁÓDŹ')).toBe('lodz');
  });
});
