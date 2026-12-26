import { describe, expect, it } from 'vitest';

import { MIGRATION_LOCK_KEY, withMigrationLock } from './migration-lock.js';

const recordingSession = (failOn?: string) => {
  const events: string[] = [];
  return {
    events,
    query: async (text: string, values: unknown[]): Promise<unknown> => {
      events.push(`${text} ${JSON.stringify(values)}`);
      if (failOn !== undefined && text.includes(failOn)) throw new Error(`${failOn} failed`);
      return { rows: [] };
    },
  };
};

const lock = `SELECT pg_advisory_lock($1) ["${MIGRATION_LOCK_KEY}"]`;
const unlock = `SELECT pg_advisory_unlock($1) ["${MIGRATION_LOCK_KEY}"]`;

describe('withMigrationLock', () => {
  it('runs the migration between acquiring and releasing the lock on the same session', async () => {
    const session = recordingSession();
    const result = await withMigrationLock(session, async () => {
      session.events.push('migrate');
      return 'applied';
    });
    expect(result).toBe('applied');
    expect(session.events).toEqual([lock, 'migrate', unlock]);
  });

  it('releases the lock and rethrows when the migration fails', async () => {
    const session = recordingSession();
    const failure = new Error('relation already exists');
    await expect(withMigrationLock(session, async () => {
      session.events.push('migrate');
      throw failure;
    })).rejects.toBe(failure);
    expect(session.events).toEqual([lock, 'migrate', unlock]);
  });

  it('reports the migration failure, not the lost session that cannot release the lock', async () => {
    const failure = new Error('role does not exist');
    await expect(withMigrationLock(recordingSession('pg_advisory_unlock'), async () => Promise.reject(failure))).rejects.toBe(failure);
    await expect(withMigrationLock(recordingSession('pg_advisory_unlock'), async () => Promise.resolve())).rejects.toThrow('pg_advisory_unlock failed');
  });

  it('never migrates when the lock cannot be acquired', async () => {
    const session = recordingSession('pg_advisory_lock');
    let migrated = false;
    await expect(withMigrationLock(session, async () => {
      migrated = true;
    })).rejects.toThrow('pg_advisory_lock failed');
    expect(migrated).toBe(false);
    expect(session.events).toEqual([lock]);
  });

  it('uses a key inside the PostgreSQL bigint range', () => {
    expect(BigInt(MIGRATION_LOCK_KEY)).toBeLessThanOrEqual(2n ** 63n - 1n);
    expect(BigInt(MIGRATION_LOCK_KEY)).toBeGreaterThan(0n);
  });
});
