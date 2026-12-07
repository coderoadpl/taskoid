import { z } from 'zod';

import { captureServerException } from './observability.js';
import { recordException } from './telemetry.js';

const databaseNames = new Set(['DrizzleQueryError', 'DatabaseError', 'NeonDbError']);
const identifier = z.string().regex(/^[\p{L}_][\p{L}\p{N}_$]{0,62}$/u).optional().catch(undefined);
const diagnostics = z.object({
  code: z.string().regex(/^[0-9A-Z]{5}$/u).optional().catch(undefined),
  table: identifier,
  constraint: identifier,
});

const databaseFailure = (error: Error) => {
  const seen = new Set<object>();
  let cause: unknown = error;
  let name: string | undefined;
  let code: string | undefined;
  let table: string | undefined;
  let constraint: string | undefined;
  while (cause && typeof cause === 'object' && !seen.has(cause)) {
    seen.add(cause);
    const className = cause instanceof Error ? cause.constructor.name : undefined;
    const errorName = cause instanceof Error ? cause.name : undefined;
    const metadata = diagnostics.safeParse(cause);
    const driverName = [className, errorName].find((candidate) => candidate !== undefined && databaseNames.has(candidate));
    if (driverName || 'query' in cause || 'sql' in cause || 'params' in cause || 'parameters' in cause
      || (metadata.data?.code !== undefined && ('severity' in cause || 'detail' in cause || metadata.data.table !== undefined || metadata.data.constraint !== undefined))) {
      name ??= driverName ?? className ?? 'DatabaseError';
    }
    code ??= metadata.data?.code;
    table ??= metadata.data?.table;
    constraint ??= metadata.data?.constraint;
    cause = 'cause' in cause ? cause.cause : undefined;
  }
  if (name === undefined) return error;

  const context = [code && `SQLSTATE ${code}`, table && `table ${table}`, constraint && `constraint ${constraint}`].filter(Boolean).join(', ');
  const safe = Object.assign(new Error(context ? `Database operation failed (${context})` : 'Database operation failed'), { name, code, table, constraint });
  const header = `${Error.prototype.toString.call(error)}\n`;
  const stack = error.stack;
  safe.stack = `${safe.toString()}\n${stack?.startsWith(header) ? stack.slice(header.length) : ''}`.trimEnd();
  return safe;
};

export const reportUnhandledException = (error: Error, context: Parameters<typeof captureServerException>[1]): void => {
  const safe = databaseFailure(error);
  recordException(safe);
  captureServerException(safe, context);
};
