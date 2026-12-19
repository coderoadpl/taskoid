import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { z } from 'zod';

export const GOLDENS_DIR = join(dirname(fileURLToPath(import.meta.url)), '..', 'packages/cli/goldens');

const argvSchema = z.array(z.string()).min(1);
const exitCodeSchema = z.number().int().min(0);

export const goldenRecordSchema = z.union([
  z.object({ argv: argvSchema, exitCode: exitCodeSchema, stdout: z.unknown() }).strict(),
  z.object({ transport: z.literal('stdio'), argv: argvSchema, stdin: z.array(z.unknown()).min(1), exitCode: exitCodeSchema, stdout: z.array(z.unknown()) }).strict(),
]);

export type GoldenRecord = z.output<typeof goldenRecordSchema>;

const PUBLIC_ID = /\b([a-z]{2,3})_[0-7][0-9abcdefghjkmnpqrstvwxyz]{25}\b/g;
const UUID = /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi;
const BARE_UUID = /\b[0-9a-f]{32}\b/g;
const AUTH_ID = /^[A-Za-z0-9]{32}$/;
const PERSONAL_WORKSPACE_AUTH_ID = /\bpersonal-([A-Za-z0-9]{32})\b/g;
const TIMESTAMP = /\b\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})/g;
const SEMVER = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

const MASKED_KEYS: Record<string, string> = {
  token: '<token>',
  host: '<host>',
  requestId: '<request-id>',
  nextCursor: '<cursor>',
  contentVersion: '<content-version>',
  secret: '<secret>',
  displayPrefix: '<token-prefix>',
  tokenPrefix: '<token-prefix>',
};

const parseJsonDocument = (text: string): { value: unknown } | null => {
  const trimmed = text.trim();
  if (!trimmed.startsWith('{') && !trimmed.startsWith('[')) return null;
  try {
    const value: unknown = JSON.parse(trimmed);
    return { value };
  } catch {
    return null;
  }
};

// The normalization contract lives in docs/development.md (CLI goldens). A
// Better Auth id is 32 alphanumerics with no guaranteed digit or letter case,
// so a character-class test cannot tell it from a word; it is matched by
// position only (a whole string value, or after `personal-`).
export const createGoldenNormalizer = (
  origin: string,
  workDirs: readonly string[] = [],
  { preserveTimestamps = false }: { preserveTimestamps?: boolean } = {},
): ((value: unknown) => unknown) => {
  const workDirsLongestFirst = [...new Set(workDirs)].filter((dir) => dir !== '').sort((left, right) => right.length - left.length);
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
  const normalizeString = (text: string): string => {
    const masked = workDirsLongestFirst
      .reduce((masked, dir) => masked.split(dir).join('<work-dir>'), text)
      .split(origin).join('<origin>')
      .replace(PUBLIC_ID, (match, prefix: string) => alias(prefix, match))
      .replace(UUID, (match) => alias('uuid', match.toLowerCase()))
      .replace(BARE_UUID, (match) => alias('uuid', `${match.slice(0, 8)}-${match.slice(8, 12)}-${match.slice(12, 16)}-${match.slice(16, 20)}-${match.slice(20)}`))
      .replace(PERSONAL_WORKSPACE_AUTH_ID, (_match, id: string) => `personal-${alias('auth-id', id)}`)
      .replace(AUTH_ID, (match) => alias('auth-id', match));
    return preserveTimestamps ? masked : masked.replace(TIMESTAMP, '<timestamp>');
  };
  const normalize = (value: unknown, key?: string): unknown => {
    if (key !== undefined && typeof value === 'string') {
      if (Object.hasOwn(MASKED_KEYS, key)) return MASKED_KEYS[key];
      if (key === 'version' && SEMVER.test(value)) return '<version>';
      if (key === 'today' && ISO_DATE.test(value)) return '<today>';
    }
    if (typeof value === 'string') {
      const embedded = parseJsonDocument(value);
      return embedded === null ? normalizeString(value) : JSON.stringify(normalize(embedded.value));
    }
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
