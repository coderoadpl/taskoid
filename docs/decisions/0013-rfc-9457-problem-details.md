# ADR-0013: RFC 9457 problem details as the one error shape (D13)

Status: Accepted 2026-11-18, M0

Amends: the foundation's error envelope `{ ok: false, error: { code, message,
details? } }` and its closed taxonomy of eight codes —
[foundation PRD §3.3 Error taxonomy and result envelope](../foundation/prd-agentproofarch-foundation.md#33-error-taxonomy-and-result-envelope)
and [architecture.md §Errors](../foundation/architecture.md#errors).

Divergence: D13 of [PRD §11.2](../PRD.md) · Relies on: Q12 ★A

## Context and why

The foundation's envelope serves its own compiled clients well. Taskoid's error
consumers also include the generated Swift client, third-party agents reading
the OpenAPI document (ADR-0001), the CLI's `--json` output and MCP tool results.
R03 recommends one error object across REST, CLI and MCP, and RFC 9457 is the
shape generic HTTP tooling already understands
[R03 §5](../research/03-agent-native-integration.md).

The taxonomy also has to grow. Scoped tokens (ADR-0004) need
`insufficient_scope`; Plans (Q12 ★A) need `proposal_required`; idempotency
(ADR-0006) needs `idempotency_key_reused` and `idempotency_in_progress`; rate
limits, quotas, stale preconditions, expired cursors and sensitive-content
rejection need their own codes (PRD §8.1 rule 10).

## Decision

1. Errors are `application/problem+json` with `type`, `title`, `status`,
   `detail` and `instance`, plus the extensions `ok: false`, `code`,
   `requestId`, `retryable` and `details`. Success keeps the foundation's
   `{ ok: true, data }`.
2. Clients branch on `code`, never on `detail`. `detail` takes the place of the
   foundation's user-facing `message`.
3. `ErrorCode` stays a closed union, extended to the PRD §8.1 table. The
   unknown-tenant code becomes `workspace_not_found`. The HTTP-status
   and CLI exit-code maps stay exhaustive `Record`s, so a code without a mapping
   does not compile.
4. Use-cases still return `Result<T, AppError>`; the problem document is built
   once at the response seam (`respond()` and `app.onError`). Nothing throws
   across a boundary.
5. The CLI's `--json` and MCP tool errors carry the same object.

## Consequences

- Error responses keep `Cache-Control: no-store` through the same seam
  (architecture.md §HTTP caching).
- Widening the enum is breaking for old readers (architecture.md §API
  versioning); the full set lands in M1, before any external consumer exists.

## Enforcement

| Milestone | Enforcer |
|---|---|
| M0 | Nothing changes: the envelope and the eight codes are unchanged, and the exhaustive `HTTP_STATUS_BY_ERROR_CODE` and `EXIT_CODE_BY_ERROR_CODE` maps keep forcing a mapping for every code. |
| M1 (US-006), implemented | The maps cover the extended union (compile-forced); a contract test asserts every non-2xx response of the registry is `application/problem+json` and parses with the shared problem schema; CLI golden tests pin the `--json` error object and exit codes; smoke asserts the unauthorized problem with exit 3. |
| M3 (US-035) | MCP golden tests assert tool errors carry the same object. |

The M1 error contract includes v1 routes, the legacy foundation routes and the
internal app. Better Auth's own `/api/auth/*` responses are outside this contract.
The two infallible registry reads (liveness and client config) are exercised
through an unsupported method in the error sweep; their normal GET responses
remain covered by the app tests. All other registry entries are exercised with
their registered method, using unauthenticated requests, invalid paths or a
failing health dependency.

The shared `problemSchema` and `toProblem` live in
`packages/contract/src/envelope.ts`; `respond.ts` is the HTTP serialization seam.
`X-Request-Id` echoes the problem's `requestId`, including body-limit errors.
Correlation uses the stable Hono request wrapper, so buffering a streamed body
cannot split the response id from the OTel span or Sentry event. Unhandled
exceptions in either app fall back to a structured stderr record containing only
`level`, the app error `code` and `requestId` when neither Sentry nor a recording
OTel span is available. Exception values and their properties (including name,
message, stack and cause) are never serialized into this fallback: database
errors can embed request data in SQL parameters and repeat it in the stack.
The record omits request headers, bodies, query parameters and identity; the
client still receives only the generic `internal` problem. The sinkless app
and observability tests pin this allowlist and request-id correlation.
`scripts/errors-doc.test.ts` checks the [error catalogue](../errors.md) against
every code, HTTP status, CLI exit and retryability mapping. The catalogue's
GitHub URL is the problem-type base until a product domain is selected (Q1 ★A).
