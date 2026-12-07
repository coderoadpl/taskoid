import { problemSchema, toProblem, type Problem } from '@taskoid/contract';
import { appError, type AppError } from '@taskoid/domain';

export const SCHEMA_VERSION = '1';
export const MAX_RESULT_CHARS = 28_000;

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

export const serializedSize = (value: unknown) => JSON.stringify(value).length;

interface ArraySlot { array: unknown[]; length: number }
interface StringSlot { holder: Record<string, unknown> | unknown[]; key: string | number; length: number }

const collect = (value: unknown, arrays: ArraySlot[], strings: StringSlot[]) => {
  if (Array.isArray(value)) {
    if (value.length > 0) arrays.push({ array: value, length: serializedSize(value) });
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

export const truncateToBudget = (
  data: unknown, fits: (candidate: unknown) => boolean, options: { keepArrays?: boolean } = {},
): { data: unknown; truncated: boolean } => {
  if (fits(data)) return { data, truncated: false };
  const copy: unknown = JSON.parse(JSON.stringify(data));
  while (!fits(copy)) {
    const arrays: ArraySlot[] = [];
    const strings: StringSlot[] = [];
    collect(copy, arrays, strings);
    const array = options.keepArrays === true ? undefined : largest(arrays);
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

export interface PagedData {
  items: readonly unknown[];
  build: (items: unknown[], dropped: boolean) => Record<string, unknown>;
  resumeAfter: (index: number) => string | null;
}

const toolResult = (structuredContent: Record<string, unknown>, isError: boolean): CallToolResult => ({
  content: [{ type: 'text', text: JSON.stringify(structuredContent) }],
  structuredContent,
  ...(isError ? { isError: true as const } : {}),
});

const withinBudget = (result: CallToolResult) => serializedSize(result) <= MAX_RESULT_CHARS;

const successOf = (data: unknown, meta: ResultMeta) => toolResult({ ok: true, data, meta }, false);

const pagedResult = (paged: PagedData, requestId: string, nextCursor: string | null): CallToolResult => {
  const items = [...paged.items];
  const render = (count: number) => {
    const dropped = count < items.length;
    const meta: ResultMeta = {
      requestId, schemaVersion: SCHEMA_VERSION, nextCursor: dropped ? paged.resumeAfter(count - 1) : nextCursor, truncated: dropped,
    };
    return successOf(markUntrusted(paged.build(items.slice(0, count), dropped)), meta);
  };
  const full = render(items.length);
  if (withinBudget(full) || items.length === 0) return full;
  let low = 1;
  let high = items.length - 1;
  while (low < high) {
    const middle = Math.ceil((low + high) / 2);
    if (withinBudget(render(middle))) low = middle;
    else high = middle - 1;
  }
  const kept = render(low);
  if (withinBudget(kept)) return kept;
  const meta: ResultMeta = { requestId, schemaVersion: SCHEMA_VERSION, nextCursor: paged.resumeAfter(0), truncated: true };
  const shrunk = truncateToBudget(markUntrusted(paged.build(items.slice(0, 1), true)), (candidate) => withinBudget(successOf(candidate, meta)), { keepArrays: true });
  return successOf(shrunk.data, meta);
};

export const successResult = (data: unknown, requestId: string, nextCursor: string | null = null, paged?: PagedData): CallToolResult => {
  if (paged !== undefined) return pagedResult(paged, requestId, nextCursor);
  const meta = (truncated: boolean): ResultMeta => ({ requestId, schemaVersion: SCHEMA_VERSION, nextCursor, truncated });
  const shaped = truncateToBudget(markUntrusted(data), (candidate) => withinBudget(successOf(candidate, meta(true))));
  return successOf(shaped.data, meta(shaped.truncated));
};

export const problemOf = (error: AppError, instance: string, requestId: string): Problem => {
  const parsed = problemSchema.safeParse(error);
  return parsed.success ? parsed.data : toProblem(error, { instance, requestId });
};

export const errorResult = (error: AppError, instance: string, requestId: string): CallToolResult => {
  const problem = problemOf(error, instance, requestId);
  const meta = (truncated: boolean): ResultMeta => ({ requestId, schemaVersion: SCHEMA_VERSION, nextCursor: null, truncated });
  const failureOf = (candidate: unknown, truncated: boolean) => toolResult({ ok: false, error: candidate, meta: meta(truncated) }, true);
  const shaped = truncateToBudget(problem, (candidate) => withinBudget(failureOf(candidate, true)));
  return failureOf(shaped.data, shaped.truncated);
};

export const proposalResult = (data: unknown, instance: string, requestId: string): CallToolResult => {
  const result = successOf(data, { requestId, schemaVersion: SCHEMA_VERSION, nextCursor: null, truncated: false });
  if (withinBudget(result)) return result;
  const tooLarge = appError('payload_too_large', `The proposed plan exceeds the ${MAX_RESULT_CHARS}-character result limit; split it into fewer operations`);
  return errorResult(tooLarge, instance, requestId);
};
