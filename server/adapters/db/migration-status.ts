import { sql } from 'drizzle-orm';
import { z } from 'zod';

import type { MigrationStatus } from '#core/index.js';

import journalJson from '../../drizzle/meta/_journal.json' with { type: 'json' };
import type { Db } from './db-type.js';

export const MIGRATIONS_TABLE = '__drizzle_migrations';

const journalSchema = z.object({ entries: z.array(z.object({ when: z.number().int() })) });
const presenceSchema = z.object({ rows: z.tuple([z.object({ present: z.boolean() })]) });
const appliedSchema = z.object({ rows: z.array(z.object({ created_at: z.string().regex(/^-?\d+$/u).transform((value) => Number(value)).pipe(z.number().int()) })) });

export const compareMigrations = (journal: readonly { when: number }[], appliedTimestamps: readonly number[]): MigrationStatus => {
  const expected = journal.length;
  const applied = appliedTimestamps.length;
  const appliedSet = new Set(appliedTimestamps);
  if (journal.some((entry) => !appliedSet.has(entry.when))) return { state: 'pending', applied, expected };
  const known = new Set(journal.map((entry) => entry.when));
  if (applied > expected || appliedTimestamps.some((when) => !known.has(when))) return { state: 'ahead', applied, expected };
  return { state: 'current', applied, expected };
};

const probeFailure = (error: unknown, depth = 0): boolean => {
  if (depth > 5) return false;
  const parsed = z.object({ code: z.string().optional(), message: z.string().optional(), cause: z.unknown().optional() }).safeParse(error);
  if (!parsed.success) return false;
  const { code, message, cause } = parsed.data;
  return code?.startsWith('08') === true || ['57014', '55P03', '57P01', '57P02', '57P03', 'ECONNRESET', 'EPIPE', 'ETIMEDOUT'].includes(code ?? '')
    || message === 'Query read timeout' || (cause !== undefined && probeFailure(cause, depth + 1));
};

export const createMigrationStatusReader = (db: Db, migrationsSchema: string, journal: unknown = journalJson, strictProbe = false) => async (): Promise<MigrationStatus> => {
  const parsedJournal = journalSchema.safeParse(journal);
  if (!parsedJournal.success) return { state: 'unknown', applied: 0, expected: 0 };
  const { entries } = parsedJournal.data;
  try {
    const { rows: [table] } = presenceSchema.parse(await db.execute(sql`SELECT to_regclass(${`${migrationsSchema}.${MIGRATIONS_TABLE}`}) IS NOT NULL AS present`));
    if (!table.present) return compareMigrations(entries, []);
    const { rows } = appliedSchema.parse(await db.execute(sql`SELECT created_at::text AS created_at FROM ${sql.identifier(migrationsSchema)}.${sql.identifier(MIGRATIONS_TABLE)}`));
    return compareMigrations(entries, rows.map((row) => row.created_at));
  } catch (error) {
    if (strictProbe && probeFailure(error)) throw error;
    return { state: 'unknown', applied: 0, expected: entries.length };
  }
};
