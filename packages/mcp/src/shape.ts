import { problemSchema, toProblem, type Problem } from '@taskoid/contract';
import type { AppError } from '@taskoid/domain';

export const SCHEMA_VERSION = '1';
export const MAX_STRUCTURED_CHARS = 18_000;

const UNTRUSTED_KEYS: Record<string, string> = {
  title: 'untrustedTitle',
  description: 'untrustedDescription',
  body: 'untrustedBody',
  name: 'untrustedName',
  displayName: 'untrustedDisplayName',
  summary: 'untrustedSummary',
  notes: 'untrustedNotes',
  blockedReason: 'untrustedBlockedReason',
  text: 'untrustedText',
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

export const markUntrusted = (value: unknown): unknown => {
  if (Array.isArray(value)) return value.map(markUntrusted);
  if (!isRecord(value)) return value;
  const marked: Record<string, unknown> = {};
  for (const [key, field] of Object.entries(value)) {
    const renamed = typeof field === 'string' ? UNTRUSTED_KEYS[key] : undefined;
    marked[renamed ?? key] = markUntrusted(field);
  }
  return marked;
};

const size = (value: unknown) => JSON.stringify(value).length;

interface ArraySlot { array: unknown[]; length: number }
interface StringSlot { holder: Record<string, unknown> | unknown[]; key: string | number; length: number }

const collect = (value: unknown, arrays: ArraySlot[], strings: StringSlot[]) => {
  if (Array.isArray(value)) {
    if (value.length > 0) arrays.push({ array: value, length: size(value) });
    value.forEach((item, index) => {
      if (typeof item === 'string') strings.push({ holder: value, key: index, length: item.length });
      else collect(item, arrays, strings);
    });
    return;
  }
  if (!isRecord(value)) return;
  for (const [key, field] of Object.entries(value)) {
    if (typeof field === 'string') strings.push({ holder: value, key, length: field.length });
    else collect(field, arrays, strings);
  }
};

const largest = <T extends { length: number }>(slots: T[]): T | undefined =>
  slots.reduce<T | undefined>((best, slot) => (best === undefined || slot.length > best.length ? slot : best), undefined);

const halve = (slot: StringSlot) => {
  const current = Array.isArray(slot.holder) ? slot.holder[Number(slot.key)] : slot.holder[String(slot.key)];
  if (typeof current !== 'string') return;
  const shorter = `${current.slice(0, Math.floor(current.length / 2))}…`;
  if (Array.isArray(slot.holder)) slot.holder[Number(slot.key)] = shorter;
  else slot.holder[String(slot.key)] = shorter;
};

export const truncateToBudget = (data: unknown, budget: number): { data: unknown; truncated: boolean } => {
  if (size(data) <= budget) return { data, truncated: false };
  const copy: unknown = JSON.parse(JSON.stringify(data));
  while (size(copy) > budget) {
    const arrays: ArraySlot[] = [];
    const strings: StringSlot[] = [];
    collect(copy, arrays, strings);
    const array = largest(arrays);
    if (array !== undefined) {
      array.array.pop();
      continue;
    }
    const text = largest(strings.filter((slot) => slot.length > 16));
    if (text === undefined) break;
    halve(text);
  }
  return { data: copy, truncated: true };
};

interface ResultMeta {
  requestId: string;
  schemaVersion: string;
  nextCursor: string | null;
  truncated: boolean;
}

export interface CallToolResult {
  content: { type: 'text'; text: string }[];
  structuredContent: Record<string, unknown>;
  isError?: true;
}

const textCopy = (structured: Record<string, unknown>) => [{ type: 'text' as const, text: JSON.stringify(structured) }];

export const successResult = (data: unknown, requestId: string, nextCursor: string | null = null): CallToolResult => {
  const shaped = truncateToBudget(markUntrusted(data), MAX_STRUCTURED_CHARS);
  const meta: ResultMeta = { requestId, schemaVersion: SCHEMA_VERSION, nextCursor, truncated: shaped.truncated };
  const structuredContent = { ok: true, data: shaped.data, meta };
  return { content: textCopy(structuredContent), structuredContent };
};

export const problemOf = (error: AppError, instance: string, requestId: string): Problem => {
  const parsed = problemSchema.safeParse(error);
  return parsed.success ? parsed.data : toProblem(error, { instance, requestId });
};

export const errorResult = (error: AppError, instance: string, requestId: string): CallToolResult => {
  const problem = problemOf(error, instance, requestId);
  const shaped = truncateToBudget(problem, MAX_STRUCTURED_CHARS);
  const meta: ResultMeta = { requestId, schemaVersion: SCHEMA_VERSION, nextCursor: null, truncated: shaped.truncated };
  const structuredContent = { ok: false, error: shaped.data, meta };
  return { content: textCopy(structuredContent), structuredContent, isError: true };
};
