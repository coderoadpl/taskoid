import { sql } from 'drizzle-orm';
import { z } from 'zod';

import type { MigrationStatus } from '#core/index.js';

import journalJson from '../../drizzle/meta/_journal.json' with { type: 'json' };
import type { Db } from './client.js';

const journalSchema = z.object({ entries: z.array(z.object({ when: z.number().int() })) });
const presenceSchema = z.object({ rows: z.tuple([z.object({ present: z.boolean() })]) });
const appliedSchema = z.object({
  rows: z.tuple([z.object({ applied: z.coerce.number().int().nonnegative(), latest: z.coerce.number().int().nullable() })]),
});

interface AppliedMigrations {
  applied: number;
  latest: number | null;
}

export const compareMigrations = (journal: readonly { when: number }[], database: AppliedMigrations): MigrationStatus => {
  const expected = journal.length;
  const { applied, latest } = database;
  if (latest === null) return { state: expected === 0 ? 'current' : 'pending', applied, expected };
  if (journal.some((entry) => entry.when > latest)) return { state: 'pending', applied, expected };
  return { state: journal.every((entry) => entry.when < latest) ? 'ahead' : 'current', applied, expected };
};

export const createMigrationStatusReader = (db: Db, journal: unknown = journalJson) => async (): Promise<MigrationStatus> => {
  const parsedJournal = journalSchema.safeParse(journal);
  if (!parsedJournal.success) return { state: 'unknown', applied: 0, expected: 0 };
  const { entries } = parsedJournal.data;
  try {
    const { rows: [table] } = presenceSchema.parse(await db.execute(sql`SELECT to_regclass('drizzle.__drizzle_migrations') IS NOT NULL AS present`));
    if (!table.present) return compareMigrations(entries, { applied: 0, latest: null });
    const { rows: [row] } = appliedSchema.parse(await db.execute(sql`SELECT count(*) AS applied, max(created_at)::text AS latest FROM drizzle.__drizzle_migrations`));
    return compareMigrations(entries, row);
  } catch {
    return { state: 'unknown', applied: 0, expected: entries.length };
  }
};
