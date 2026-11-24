import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { z } from 'zod';

export const GOLDENS_DIR = join(dirname(fileURLToPath(import.meta.url)), '..', 'packages/cli/goldens');

export const goldenRecordSchema = z.object({
  argv: z.array(z.string()).min(1),
  exitCode: z.number().int().min(0),
  stdout: z.unknown(),
}).strict();

export type GoldenRecord = z.output<typeof goldenRecordSchema>;

const PUBLIC_ID = /\b([a-z]{2,3})_[0-7][0-9abcdefghjkmnpqrstvwxyz]{25}\b/g;
const UUID = /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi;
const BARE_UUID = /\b[0-9a-f]{32}\b/g;
const AUTH_ID = /^[A-Za-z0-9]{32}$/;
const PERSONAL_WORKSPACE_AUTH_ID = /\bpersonal-([A-Za-z0-9]{32})\b/g;
const TIMESTAMP = /\b\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})/g;
const SEMVER = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;

const MASKED_KEYS: Record<string, string> = {
  token: '<token>',
  host: '<host>',
  requestId: '<request-id>',
  nextCursor: '<cursor>',
  contentVersion: '<content-version>',
};

/**
 * The one golden normalizer (NFR-17). It rewrites only values that differ
 * between two runs of the same scenario against a freshly seeded server, and
 * leaves every other byte of the `--json` envelope for an exact comparison:
 *
 * - the server origin (an ephemeral port) becomes `<origin>`;
 * - public ids (`prj_…`), UUIDs (dashed or as 32 bare hex digits, as in a
 *   personal workspace slug) and Better Auth ids become `<prj#n>`, `<uuid#n>`
 *   and `<auth-id#n>`, numbered per kind in first-seen order across the whole
 *   run, so a later golden that repeats an id still shows it is the same
 *   entity. A Better Auth id is any
 *   32 alphanumerics with no character-class requirement (a random id may lack
 *   digits or a case), so it is recognised by position only: as a whole string
 *   value or after `personal-`, never inside prose;
 * - ISO-8601 instants become `<timestamp>` (calendar dates stay);
 * - the values of `token`, `host` (the CLI machine's hostname), `requestId`,
 *   a non-null `nextCursor` and `contentVersion` are masked, and a semver
 *   `version` becomes `<version>` so a release bump does not rewrite the
 *   corpus (integer entity versions stay).
 */
export const createGoldenNormalizer = (origin: string): ((value: unknown) => unknown) => {
  const aliases = new Map<string, string>();
  const counters = new Map<string, number>();
  const alias = (kind: string, raw: string): string => {
    const known = aliases.get(raw);
    if (known !== undefined) return known;
    const next = (counters.get(kind) ?? 0) + 1;
    counters.set(kind, next);
    const label = `<${kind}#${String(next)}>`;
    aliases.set(raw, label);
    return label;
  };
  const normalizeString = (text: string): string => text
    .split(origin).join('<origin>')
    .replace(PUBLIC_ID, (match, prefix: string) => alias(prefix, match))
    .replace(UUID, (match) => alias('uuid', match.toLowerCase()))
    .replace(BARE_UUID, (match) => alias('uuid', `${match.slice(0, 8)}-${match.slice(8, 12)}-${match.slice(12, 16)}-${match.slice(16, 20)}-${match.slice(20)}`))
    .replace(PERSONAL_WORKSPACE_AUTH_ID, (_match, id: string) => `personal-${alias('auth-id', id)}`)
    .replace(AUTH_ID, (match) => alias('auth-id', match))
    .replace(TIMESTAMP, '<timestamp>');
  const normalize = (value: unknown, key?: string): unknown => {
    if (key !== undefined && typeof value === 'string') {
      const mask = MASKED_KEYS[key];
      if (mask !== undefined) return mask;
      if (key === 'version' && SEMVER.test(value)) return '<version>';
    }
    if (typeof value === 'string') return normalizeString(value);
    if (Array.isArray(value)) return value.map((item) => normalize(item));
    if (value !== null && typeof value === 'object') {
      return Object.fromEntries(Object.entries(value).map(([entryKey, entry]) => [entryKey, normalize(entry, entryKey)]));
    }
    return value;
  };
  return (value) => normalize(value);
};

const goldenPath = (name: string, dir: string): string => join(dir, `${name}.json`);

export const readGolden = (name: string, dir: string = GOLDENS_DIR): GoldenRecord | null => {
  try {
    return goldenRecordSchema.parse(JSON.parse(readFileSync(goldenPath(name, dir), 'utf8')));
  } catch (error) {
    if (z.object({ code: z.literal('ENOENT') }).safeParse(error).success) return null;
    throw error;
  }
};

export const writeGolden = (name: string, record: GoldenRecord, dir: string = GOLDENS_DIR): void => {
  mkdirSync(dir, { recursive: true });
  writeFileSync(goldenPath(name, dir), `${JSON.stringify(goldenRecordSchema.parse(record), null, 2)}\n`);
};

export const listGoldens = (dir: string = GOLDENS_DIR): string[] => {
  try {
    return readdirSync(dir).filter((file) => file.endsWith('.json')).map((file) => file.slice(0, -'.json'.length)).sort();
  } catch (error) {
    if (z.object({ code: z.literal('ENOENT') }).safeParse(error).success) return [];
    throw error;
  }
};

export const removeGolden = (name: string, dir: string = GOLDENS_DIR): void => {
  rmSync(goldenPath(name, dir), { force: true });
};
