import { DrizzleQueryError } from 'drizzle-orm';
import pg from 'pg';

export const databaseExceptionFixtures = () => {
  const privateValue = 'fixture-private-value\n    at fakeFrame (query.sql:1:1)';
  const query = "insert into tasks (title) values ($1) returning 'fixture-private-sql'";
  const driverError = Object.assign(new pg.DatabaseError(`invalid input: ${privateValue}`, 0, 'error'), {
    code: '23505', table: 'tasks', constraint: 'tasks_live_ref_uidx', detail: 'fixture-private-detail', internalQuery: query,
  });
  return [
    ['DrizzleQueryError', new DrizzleQueryError(query, [privateValue], driverError)],
    ['DatabaseError', driverError],
  ] as const;
};
