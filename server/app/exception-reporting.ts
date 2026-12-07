import { z } from 'zod';

import { captureServerException } from './observability.js';
import { recordException } from './telemetry.js';

const databaseNames = new Set(['DrizzleQueryError', 'DatabaseError', 'NeonDbError']);
const identifier = z.string().regex(/^[\p{L}_][\p{L}\p{N}_$]{0,62}$/u).optional().catch(undefined);
const sqlState = z.string().regex(/^(?!E)[0-9A-Z]{5}$/u).optional().catch(undefined);
const nodeErrno = z.string().regex(/^E[A-Z0-9_]{1,31}$/u).optional().catch(undefined);
const safeClassName = z.string().regex(/^[A-Za-z_][A-Za-z0-9_]{0,62}$/u).optional().catch(undefined);
const rawDiagnostics = z.object({
  code: z.string().optional().catch(undefined),
  errno: z.string().optional().catch(undefined),
  schema: identifier,
  table: identifier,
  column: identifier,
  constraint: identifier,
});

const isDatabaseLayer = (layer: object, parsed: z.output<typeof rawDiagnostics>): string | undefined => {
  const className = layer instanceof Error ? safeClassName.parse(layer.constructor.name) : undefined;
  const errorName = layer instanceof Error ? safeClassName.parse(layer.name) : undefined;
  const driverName = [className, errorName].find((candidate) => candidate !== undefined && databaseNames.has(candidate));
  const looksLikeSql = 'query' in layer || 'sql' in layer || 'params' in layer || 'parameters' in layer;
  const looksLikePg = parsed.code !== undefined && (
    'severity' in layer
    || 'detail' in layer
    || parsed.schema !== undefined
    || parsed.table !== undefined
    || parsed.column !== undefined
    || parsed.constraint !== undefined
  );
  if (!driverName && !looksLikeSql && !looksLikePg) return undefined;
  return driverName ?? className ?? errorName ?? 'DatabaseError';
};

const databaseFailure = (error: Error): Error => {
  const seen = new Set<object>();
  let cause: unknown = error;
  let name: string | undefined;
  let code: string | undefined;
  let errno: string | undefined;
  let schema: string | undefined;
  let table: string | undefined;
  let column: string | undefined;
  let constraint: string | undefined;
  while (cause && typeof cause === 'object' && !seen.has(cause)) {
    seen.add(cause);
    const parsed = rawDiagnostics.safeParse(cause);
    const meta = parsed.success ? parsed.data : {};
    const layerName = isDatabaseLayer(cause, meta);
    if (layerName !== undefined) {
      name ??= layerName;
      code ??= sqlState.parse(meta.code);
      errno ??= nodeErrno.parse(meta.errno ?? meta.code);
      schema ??= meta.schema;
      table ??= meta.table;
      column ??= meta.column;
      constraint ??= meta.constraint;
    } else if (name !== undefined) {
      errno ??= nodeErrno.parse(meta.errno ?? meta.code);
    }
    cause = 'cause' in cause ? cause.cause : undefined;
  }
  if (name === undefined) return error;

  const context = [
    code && `SQLSTATE ${code}`,
    !code && errno && `errno ${errno}`,
    schema && `schema ${schema}`,
    table && `table ${table}`,
    column && `column ${column}`,
    constraint && `constraint ${constraint}`,
  ].filter(Boolean).join(', ');
  const message = context ? `Database operation failed (${context})` : 'Database operation failed';
  const safe = Object.assign(new Error(message), {
    name,
    ...(code ? { code } : {}),
    ...(errno ? { errno } : {}),
    ...(schema ? { schema } : {}),
    ...(table ? { table } : {}),
    ...(column ? { column } : {}),
    ...(constraint ? { constraint } : {}),
  });
  safe.stack = safe.toString();
  return safe;
};

export const safeException = (error: unknown): unknown => {
  try {
    return error instanceof Error ? databaseFailure(error) : error;
  } catch {
    const fallback = new Error('Unhandled exception (diagnostics unavailable)');
    fallback.stack = fallback.toString();
    return fallback;
  }
};

export const reportUnhandledException = (error: unknown, context: Parameters<typeof captureServerException>[1]): void => {
  const safe = safeException(error);
  recordException(safe);
  captureServerException(safe, context);
};
