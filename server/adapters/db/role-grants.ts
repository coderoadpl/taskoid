import pg from 'pg';

import { MIGRATIONS_TABLE } from './migration-status.js';

interface GrantOptions {
  migrationsSchema: string;
  appRole: string | undefined;
  backupRole: string | undefined;
}

export const grantStatements = ({ migrationsSchema, appRole, backupRole }: GrantOptions): readonly string[] => {
  const schemas = [...new Set(['public', migrationsSchema])].map(pg.escapeIdentifier).join(', ');
  const journal = `${pg.escapeIdentifier(migrationsSchema)}.${pg.escapeIdentifier(MIGRATIONS_TABLE)}`;
  const grant = (role: string, tables: string, sequences: string): string[] => {
    const grantee = pg.escapeIdentifier(role);
    return [
      `GRANT USAGE ON SCHEMA ${schemas} TO ${grantee}`,
      `GRANT ${tables} ON ALL TABLES IN SCHEMA ${schemas} TO ${grantee}`,
      `GRANT ${sequences} ON ALL SEQUENCES IN SCHEMA ${schemas} TO ${grantee}`,
    ];
  };
  return [
    ...(appRole === undefined ? [] : [
      ...grant(appRole, 'SELECT, INSERT, UPDATE, DELETE', 'USAGE, SELECT'),
      `REVOKE INSERT, UPDATE, DELETE ON ${journal} FROM ${pg.escapeIdentifier(appRole)}`,
    ]),
    ...(backupRole === undefined ? [] : grant(backupRole, 'SELECT', 'SELECT')),
  ];
};
