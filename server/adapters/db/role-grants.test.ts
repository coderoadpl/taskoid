import { describe, expect, it } from 'vitest';

import { grantStatements } from './role-grants.js';

describe('grantStatements', () => {
  it('grants nothing when no role is configured', () => {
    expect(grantStatements({ migrationsSchema: 'drizzle', appRole: undefined, backupRole: undefined })).toEqual([]);
  });

  it('quotes role names, keeps the journal read-only for the app and gives the backup role reads only', () => {
    expect(grantStatements({ migrationsSchema: 'public', appRole: 'app__rw', backupRole: 'host-1__ro' })).toEqual([
      'GRANT USAGE ON SCHEMA "public" TO "app__rw"',
      'GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA "public" TO "app__rw"',
      'GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA "public" TO "app__rw"',
      'REVOKE INSERT, UPDATE, DELETE ON "public"."__drizzle_migrations" FROM "app__rw"',
      'GRANT USAGE ON SCHEMA "public" TO "host-1__ro"',
      'GRANT SELECT ON ALL TABLES IN SCHEMA "public" TO "host-1__ro"',
      'GRANT SELECT ON ALL SEQUENCES IN SCHEMA "public" TO "host-1__ro"',
    ]);
  });

  it('covers a separate journal schema', () => {
    expect(grantStatements({ migrationsSchema: 'drizzle', appRole: 'app', backupRole: undefined })[0]).toBe('GRANT USAGE ON SCHEMA "public", "drizzle" TO "app"');
  });
});
