import { describe, expect, it } from 'vitest';

import { allowsProject, staffRoleSchema } from './identity.js';

describe('staffRoleSchema', () => {
  it('accepts the known roles', () => {
    expect(staffRoleSchema.parse('owner')).toBe('owner');
    expect(staffRoleSchema.parse('admin')).toBe('admin');
  });

  it('rejects an unknown role', () => {
    expect(staffRoleSchema.safeParse('member').success).toBe(false);
  });

  it('rejects a non-string value', () => {
    expect(staffRoleSchema.safeParse(1).success).toBe(false);
  });
});

describe('allowsProject', () => {
  it('allows every project without a listed access and only the listed ones otherwise', () => {
    expect(allowsProject(undefined, 'p1')).toBe(true);
    expect(allowsProject({ mode: 'all_including_future' }, 'p1')).toBe(true);
    expect(allowsProject({ mode: 'listed', projectIds: ['p1'] }, 'p1')).toBe(true);
    expect(allowsProject({ mode: 'listed', projectIds: ['p1'] }, 'p2')).toBe(false);
  });
});
