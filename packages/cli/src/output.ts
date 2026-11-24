import { EXIT_CODE_BY_ERROR_CODE, problemSchema, toProblem } from '@taskoid/contract';
import type { AppError, Result } from '@taskoid/domain';

/**
 * Single output funnel for every command:
 *  --json  → exactly one JSON document on stdout (the agent contract),
 *  human   → readable line(s) on stdout, errors on stderr.
 * Exit code is always mapped from the error taxonomy — never ad hoc.
 */
export const emit = <T>(
  result: Result<T, AppError> & { idempotentReplayed?: boolean },
  json: boolean,
  human: (value: T) => string,
): void => {
  if (json) {
    const problem = result.ok ? undefined : problemSchema.safeParse(result.error);
    const envelope = result.ok
      ? { ok: true, data: result.value, ...(result.idempotentReplayed ? { idempotentReplayed: true } : {}) }
      : problem?.success
        ? problem.data
        : toProblem(result.error, { instance: 'urn:taskoid:cli', requestId: crypto.randomUUID() });
    console.log(JSON.stringify(envelope, null, 2));
  } else if (result.ok) {
    console.log(human(result.value));
  } else {
    console.error(`error(${result.error.code}): ${result.error.message}`);
  }
  if (!result.ok) process.exitCode = EXIT_CODE_BY_ERROR_CODE[result.error.code];
};
