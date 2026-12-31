import { randomUUID } from 'node:crypto';

import { toProblem } from '@taskoid/contract';
import { appError, err, ok, validation, type AppError, type ErrorCode, type Result } from '@taskoid/domain';
import { z } from 'zod';

import { runCommand, type CommandOutcome } from './broker-process.js';

export const TRANSPORT_ENV = 'TASKOID_TRANSPORT';
export const NO_TRANSPORT = 'none';
export const BROKER_PROBE_TIMEOUT_MS = 30_000;
export const BROKER_BRIEF_TIMEOUT_MS = 90_000;

const ZTAB_COMMAND = 'ztab';
const ZTAB_PREFIX = 'ztab:';
const ZTAB_WAIT_SECONDS = 45;
const ZTAB_TIMEOUT_MS = 75_000;

export const transportSchema = z.string().regex(
  /^ztab:[a-z0-9][a-z0-9-]{0,62}\/[a-z0-9][a-z0-9-]{0,62}$/,
  'transport must be ztab:<pool>/<secret>',
);
export const transportSettingSchema = z.union([z.literal(NO_TRANSPORT), transportSchema], {
  error: `transport must be ztab:<pool>/<secret> or ${NO_TRANSPORT}`,
});

export const resolveTransport = (
  profile: { transport?: string | undefined },
  env: Readonly<Record<string, string | undefined>>,
): Result<string | null, AppError> => {
  const setting = env[TRANSPORT_ENV];
  if (setting === undefined) return ok(profile.transport ?? null);
  const parsed = transportSettingSchema.safeParse(setting);
  if (!parsed.success) {
    return err(validation('Invalid CLI arguments', {
      formErrors: [], fieldErrors: { [TRANSPORT_ENV]: parsed.error.issues.map((issue) => issue.message) },
    }));
  }
  return ok(parsed.data === NO_TRANSPORT ? null : parsed.data);
};

const envelopeSchema = z.discriminatedUnion('ok', [
  z.looseObject({ ok: z.literal(true), data: z.unknown() }),
  z.looseObject({ ok: z.literal(false), error: z.looseObject({ code: z.string(), message: z.string(), details: z.unknown().optional() }) }),
]);
const pendingSchema = z.looseObject({ status: z.literal('submitted'), awaiting: z.literal('owner'), projectId: z.string(), operationId: z.string() });
const executedSchema = z.looseObject({
  status: z.literal('executed'),
  result: z.looseObject({
    response: z.looseObject({
      status: z.number().int().min(200).max(599),
      headers: z.record(z.string(), z.string()),
      body: z.discriminatedUnion('encoding', [
        z.looseObject({ encoding: z.literal('json'), value: z.unknown() }),
        z.looseObject({ encoding: z.literal('text'), value: z.string() }),
      ]).nullable(),
      bodyOmitted: z.looseObject({ reason: z.string() }).nullable(),
    }),
  }),
});
const errorDetailsSchema = z.looseObject({
  reason: z.string().optional(), status: z.string().optional(), header: z.string().optional(), requestSent: z.boolean().optional(),
  projectId: z.string().optional(), operationId: z.string().optional(),
}).catch({});

type BrokerErrorDetails = z.output<typeof errorDetailsSchema>;
type BrokerResponse = z.output<typeof executedSchema>['result']['response'];

interface Failure {
  code: ErrorCode;
  message: string;
  reason: string;
  /** False only when the broker proves that Taskoid never received the request. */
  mayHaveRun: boolean;
  broker?: BrokerErrorDetails;
}

const FORBIDDEN_CODES: ReadonlySet<string> = new Set([
  'forbidden', 'constraint_violation', 'approval_required', 'approval_invalid', 'scope_missing', 'egress_refused', 'not_found',
]);
const REFUSED_BEFORE_SENDING: ReadonlySet<string> = new Set([
  'validation', 'forbidden', 'constraint_violation', 'approval_required', 'scope_missing', 'not_found',
]);
const ENDED_WITHOUT_RUNNING: ReadonlySet<string> = new Set(['rejected', 'cancelled', 'expired']);

const refusal = (code: string, message: string, details: BrokerErrorDetails): Failure => {
  const base = { reason: details.reason ?? code, mayHaveRun: details.requestSent ?? !REFUSED_BEFORE_SENDING.has(code), broker: details };
  if (details.reason === 'forbidden_header') {
    const header = details.header ?? 'a Taskoid header';
    return { ...base, code: 'forbidden', message: `The ztab secret does not admit the request header ${header}; its owner has to allow it (--allow-header ${header})` };
  }
  if (details.reason === 'request_too_large') return { ...base, code: 'payload_too_large', message: `ztab refused the request: ${message}` };
  if (details.reason === 'not_executed' && ENDED_WITHOUT_RUNNING.has(details.status ?? '')) {
    return { ...base, code: 'forbidden', mayHaveRun: false, message: `The ztab request was ${details.status ?? 'refused'} before it ran` };
  }
  if (FORBIDDEN_CODES.has(code)) return { ...base, code: 'forbidden', message: `ztab policy refused the request (${code}): ${message}` };
  switch (code) {
    case 'validation': return { ...base, code: 'validation', message: `ztab rejected the request: ${message}` };
    case 'unauthorized':
    case 'credential_expired': return { ...base, code: 'unauthorized', message: `ztab has no valid credential on this machine: ${message}` };
    case 'rate_limited':
    case 'queue_full': return { ...base, code: 'rate_limited', message: `ztab limits the request rate: ${message}` };
    default: return { ...base, code: 'unavailable', message: `ztab could not complete the request (${code}): ${message}` };
  }
};

const NULL_BODY_STATUSES: ReadonlySet<number> = new Set([204, 205, 304]);

const toResponse = ({ status, headers, body }: BrokerResponse): Response => {
  const text = body === null ? '' : body.encoding === 'json' ? JSON.stringify(body.value) : body.value;
  return new Response(NULL_BODY_STATUSES.has(status) ? null : text, { status, headers });
};

const parseJson = (text: string): unknown => {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
};

const interpret = (outcome: CommandOutcome, command: string, timeoutMs: number): Response | Failure => {
  switch (outcome.kind) {
    case 'unstartable': return {
      code: 'unavailable', reason: outcome.missing ? 'broker_missing' : 'broker_not_started', mayHaveRun: false,
      message: outcome.missing
        ? `The ${command} command was not found on PATH; install it, or select another transport with \`taskoid origin use <url> --transport\``
        : `The ${command} command could not be started: ${outcome.message}`,
    };
    case 'timeout': return { code: 'unavailable', reason: 'broker_timeout', mayHaveRun: true, message: `${command} did not finish within ${String(timeoutMs)} ms` };
    case 'overflow': return { code: 'internal', reason: 'response_too_large', mayHaveRun: true, message: `${command} printed more output than the CLI accepts` };
    case 'exited': break;
  }
  const envelope = envelopeSchema.safeParse(parseJson(outcome.stdout));
  const unexpected: Failure = { code: 'internal', reason: 'broker_output_invalid', mayHaveRun: true, message: `${command} did not print the JSON answer the CLI expects` };
  if (!envelope.success) return unexpected;
  if (!envelope.data.ok) {
    const { code, message, details } = envelope.data.error;
    return refusal(code, message, errorDetailsSchema.parse(details));
  }
  const pending = pendingSchema.safeParse(envelope.data.data);
  if (pending.success) {
    const { projectId, operationId } = pending.data;
    return {
      code: 'conflict', reason: 'broker_approval_pending', mayHaveRun: true, broker: { projectId, operationId },
      message: `The ztab request waits for its owner to approve project ${projectId} and runs only then`,
    };
  }
  const executed = executedSchema.safeParse(envelope.data.data);
  if (!executed.success) return unexpected;
  const { response } = executed.data.result;
  if (response.bodyOmitted !== null) {
    const { reason } = response.bodyOmitted;
    const answer = `The answer (HTTP ${String(response.status)})`;
    return reason === 'too_large'
      ? { code: 'internal', reason: 'response_too_large', mayHaveRun: true, message: `${answer} is larger than ztab delivers; ask for less, for example with --limit` }
      : { code: 'internal', reason: 'response_not_delivered', mayHaveRun: true, message: `${answer} had a body that ztab did not deliver (${reason})` };
  }
  return toResponse(response);
};

const failureResponse = (failure: Failure, path: string, method: string, idempotencyKey: string | null): Response => {
  const { projectId, operationId } = failure.broker ?? {};
  const write = method !== 'GET' && method !== 'HEAD';
  const uncertain = write && failure.mayHaveRun;
  const sameKey = idempotencyKey === null
    ? 'check whether it was applied before you repeat it'
    : `repeat it only with the same idempotency key (--idempotency-key ${idempotencyKey})`;
  const problem = toProblem(appError(failure.code, uncertain ? `${failure.message}. The write may still be applied: ${sameKey}` : failure.message, {
    broker: ZTAB_COMMAND,
    reason: failure.reason,
    ...(write ? { mayHaveRun: failure.mayHaveRun } : {}),
    ...(write && idempotencyKey !== null ? { idempotencyKey } : {}),
    ...(projectId === undefined ? {} : { projectId }),
    ...(operationId === undefined ? {} : { operationId }),
  }), { instance: path, requestId: `local-${randomUUID()}` });
  return new Response(JSON.stringify(problem), { status: problem.status, headers: { 'content-type': 'application/problem+json' } });
};

/** ztab holds the token, so it gets no Taskoid setting, least of all a credential. */
const brokerEnv = (env: NodeJS.ProcessEnv): NodeJS.ProcessEnv =>
  Object.fromEntries(Object.entries(env).filter(([name]) => !name.toUpperCase().startsWith('TASKOID_')));

const requestUrl = (input: Parameters<typeof fetch>[0]): string =>
  typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;

/**
 * A `fetch` that hands every request to `ztab call`, which adds the API token.
 * One request starts one command and is never repeated here. Broker failures
 * come back as problem responses, so the API client and the MCP server map them
 * like any server error.
 */
export const createZtabFetch = (transport: string, options: { command?: string; timeoutMs?: number } = {}): typeof fetch => async (input, init) => {
  const command = options.command ?? ZTAB_COMMAND;
  const timeoutMs = options.timeoutMs ?? ZTAB_TIMEOUT_MS;
  const url = requestUrl(input);
  const method = init?.method ?? 'GET';
  const headers = new Headers(init?.headers);
  if (headers.has('authorization')) throw new Error('refusing to pass an Authorization header to ztab');
  const body = typeof init?.body === 'string' ? init.body : null;
  // ztab sets the content type of a --json-body itself.
  headers.delete('content-type');
  const outcome = await runCommand({
    command,
    args: [
      '--json', 'call', transport.slice(ZTAB_PREFIX.length), method, url, '--wait', '--wait-timeout', String(ZTAB_WAIT_SECONDS),
      ...[...headers].flatMap(([name, value]) => ['--header', `${name}: ${value}`]),
      ...(body === null ? [] : ['--json-body', '-']),
    ],
    env: brokerEnv(process.env),
    input: body,
    timeoutMs,
    signal: init?.signal ?? null,
  });
  const result = interpret(outcome, command, timeoutMs);
  return result instanceof Response ? result : failureResponse(result, new URL(url).pathname, method, headers.get('idempotency-key'));
};
