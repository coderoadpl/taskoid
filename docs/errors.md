# Taskoid API errors

The shared REST and CLI contract follows [ADR-0013](decisions/0013-rfc-9457-problem-details.md)
and [PRD §8.1](PRD.md). Application errors use RFC 9457 and the
`application/problem+json` media type: `type`, `title`, `status`, `detail`,
`instance`, `ok: false`, `code`, `requestId`, `retryable`, and optional `details`.

Clients make decisions based on `code`, not the text in `detail`. `type` links to
a section of this document on GitHub. `instance` contains the request path
without query parameters, and `requestId` matches the `X-Request-Id` header.
Every error has `Cache-Control: no-store`. CLI `--json` preserves server
problems unchanged. For a local error, it creates a problem with
`instance: "urn:taskoid:cli"` and its own request id. Successes still use
`{ok: true, data}`.

`retryable: true` indicates a transient error; retries still follow idempotency
and backoff rules. `false` rules out automatically retrying the same request
under unchanged conditions. Better Auth's own `/api/auth/*` responses are
outside this contract.

## validation

- HTTP: 400
- CLI exit: 2
- retryable: false
- Meaning: Invalid input; `details.fields` identifies the affected fields.

## unauthorized

- HTTP: 401
- CLI exit: 3
- retryable: false
- Meaning: The token is missing, invalid, or expired.

## auth_required

- HTTP: 401
- CLI exit: 3
- retryable: false
- Meaning: Interactive sign-in is required; `details.loginUrl` may provide the URL.

## forbidden

- HTTP: 403
- CLI exit: 4
- retryable: false
- Meaning: The user does not have access to the resource.

## insufficient_scope

- HTTP: 403
- CLI exit: 4
- retryable: false
- Meaning: The token lacks the scope identified in `details.required`.

## proposal_required

- HTTP: 403
- CLI exit: 11
- retryable: false
- Meaning: The agent must submit a Plan first; `details.hint` provides guidance.

## sign_in_denied

- HTTP: 403
- CLI exit: 4
- retryable: false
- Meaning: The upstream identity is not the pinned owner of this instance; `details.reason` names the failed check.

## recent_auth_required

- HTTP: 403
- CLI exit: 3
- retryable: false
- Meaning: The action needs a session signed in within `details.maxAgeSeconds` seconds; sign in again and retry.

## not_found

- HTTP: 404
- CLI exit: 5
- retryable: false
- Meaning: The resource does not exist or is outside the set of resources allowed by the token.

## workspace_not_found

- HTTP: 404
- CLI exit: 7
- retryable: false
- Meaning: The specified workspace was not found.

## conflict

- HTTP: 409
- CLI exit: 6
- retryable: false
- Meaning: A state or natural-key conflict occurred; `details.reason` identifies the cause.

## idempotency_in_progress

- HTTP: 409
- CLI exit: 6
- retryable: true
- Meaning: A request with this idempotency key is still in progress.

## precondition_failed

- HTTP: 412
- CLI exit: 6
- retryable: false
- Meaning: The `If-Match` condition is stale; read the resource again before writing.

## cursor_expired

- HTTP: 410
- CLI exit: 6
- retryable: false
- Meaning: The change cursor is older than the retention window; a new sync snapshot is required.

## payload_too_large

- HTTP: 413
- CLI exit: 2
- retryable: false
- Meaning: The request or attachment exceeds the size limit.

## idempotency_key_reused

- HTTP: 422
- CLI exit: 2
- retryable: false
- Meaning: The same idempotency key was used with a different request body.

## sensitive_content_rejected

- HTTP: 422
- CLI exit: 12
- retryable: false
- Meaning: Project policy rejected sensitive content.

## quota_exceeded

- HTTP: 402
- CLI exit: 13
- retryable: false
- Meaning: The hosted plan quota has been exhausted.

## rate_limited

- HTTP: 429
- CLI exit: 9
- retryable: true
- Meaning: The rate limit was exceeded; honor `Retry-After` before retrying, if present.

## unavailable

- HTTP: 503
- CLI exit: 8
- retryable: true
- Meaning: A dependency is unavailable or the service is not ready.

## sign_in_unavailable

- HTTP: 503
- CLI exit: 8
- retryable: false
- Meaning: The upstream identity provider could not complete the sign-in; `details.reason` names the failure and an operator has to restore the provider before another attempt can succeed.

## internal

- HTTP: 500
- CLI exit: 10
- retryable: false
- Meaning: An unexpected error occurred; the request id links the report to the logs.
