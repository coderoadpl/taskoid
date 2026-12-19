export const MIGRATION_LOCK_KEY = '7391541820317725531';

interface SessionClient {
  query(text: string, values: unknown[]): Promise<unknown>;
}

export const withMigrationLock = async <T>(session: SessionClient, run: () => Promise<T>): Promise<T> => {
  await session.query('SELECT pg_advisory_lock($1)', [MIGRATION_LOCK_KEY]);
  try {
    return await run();
  } finally {
    await session.query('SELECT pg_advisory_unlock($1)', [MIGRATION_LOCK_KEY]);
  }
};
