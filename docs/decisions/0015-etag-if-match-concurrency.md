# ADR-0015: ETag and If-Match are optimistic-concurrency tokens, not caching (D15)

Status: Accepted 2026-11-23, M1

Amends: the foundation's blanket prohibition of `ETag` on JSON responses in
[architecture.md §HTTP caching](../foundation/architecture.md#http-caching),
without changing its tenant-scoped `Cache-Control: no-store` policy or adding
HTTP cache revalidation.

Divergence: D15, additional to the D1–D14 register in [PRD §11.2](../PRD.md).
This ADR records the conflict already present in PRD §8.1 rule 6; it does not
change that register.

## Context and why

PRD §8.1 rule 6 and US-017 require single-resource versions and conditional
writes so a stale editor cannot overwrite a newer title or description. The
foundation bans `ETag`, `Last-Modified` and 304 responses together because
TanStack Query already owns the client read cache. That cache rule accidentally
also excludes `ETag` as the standard optimistic-concurrency token.

Concurrency and caching solve different problems. A version precondition guards
a database write; it neither authorizes storage of a response nor revalidates a
cached representation. Taskoid needs the former and retains the ban on the latter.
[ADR-0006](0006-idempotency-keys.md) handles duplicate requests, not stale edits.

## Decision

1. For resources with a `version`, single-resource reads and write responses
   carrying that resource return a strong `ETag: "<version>"`. Lists, collection
   pages and responses without a single versioned resource do not carry an ETag.
2. Every ETag-carrying response remains `Cache-Control: no-store`. Tenant JSON,
   including errors, stays `no-store`. No JSON route emits `Last-Modified`,
   implements `If-None-Match` revalidation or answers 304. Public foundation
   responses retain their existing explicit cache policy, without gaining ETags.
3. `PATCH` and `DELETE` of a versioned resource accept `If-Match`; intent
   sub-resource `POST`s that change a task accept it as well (for example
   complete, reopen, cancel and restore). The header carries one quoted strong
   version token. Weak validators (`W/"…"`), malformed tokens, wildcard and
   validator lists are rejected with 400 `validation`, not treated as absent.
4. Authorization precedes version disclosure. The version comparison and write
   are atomic. A stale version returns 412 `precondition_failed` with
   `details.current` containing the current authorized resource; no state change
   or success audit event occurs. A successful mutation increments the version
   and returns the updated resource and its ETag.
5. Without `If-Match`, `PATCH` merges only supplied fields: field-level
   last-writer-wins, not whole-object replacement. Web and native editors send
   `If-Match` for title and description edits as required by the PRD. Absence of
   the header does not bypass authorization or domain transition guards on any
   write.
6. Idempotent replay under ADR-0006 returns the original status, body and ETag;
   it does not reapply the mutation or reinterpret its saved precondition against
   a later version.

## Consequences

- Versioned resources and repository writes need an atomic version predicate and
  increment; a read-then-unconditional-write sequence is insufficient.
- Clients retain the returned version token for editing, not as an HTTP cache
  validator. TanStack Query remains the only client read-cache mechanism.
- 412 is a domain conflict a caller can resolve against `details.current`; it is
  not a retry instruction to overwrite the current resource blindly.
- D15 makes the formerly unresolved ETag question in ADR-0006 explicit. Runtime
  enforcement lands with US-017; this hygiene change does not introduce version
  columns, response headers or conditional-write behavior prematurely.

## Enforcement

| Milestone | Enforcer |
|---|---|
| M1 hygiene | `doc-lint` / ADR lint requires this indexed ADR, its Status and its Amends link into the foundation. |
| M1 (US-017) | Contract tests cover fresh and stale `If-Match` on PATCH, DELETE and task-changing intent POSTs; stale writes return 412 `precondition_failed` with `details.current` and no mutation. Tests reject weak/malformed validators, preserve field-level last-writer-wins without the header, and prove concurrent writers cannot both consume one version. A registry-driven response probe asserts every ETag-carrying response is `no-store`, only single-resource reads/write responses carry ETag, no JSON response carries `Last-Modified`, and no route answers 304 even with matching `If-None-Match`. Replay tests preserve the original ETag. |

## US-017: Tasks (m1-08)

A single-task GET, create, PATCH, and complete/cancel/reopen return a strong
ETag and `no-store`. The shared parser rejects weak and multiple validators,
and the idempotency hash includes any supplied `If-Match`. Replay is checked
before version comparison, preserving the original ETag. The catalog revision
ties version reads and planning to the atomic write; a concurrent write forces
a fresh plan that checks the version again. A PostgreSQL test proves two
writers cannot consume the same version. The OpenAPI contract describes the
headers and 412; a registry-driven probe forbids 304 and revalidation headers.

Dry-run responses do not carry ETags because they show a plan, not a persisted
version. Task DELETE is not yet a public route at this milestone (trash is in
the next story). When added, it is subject to the same precondition and the
probe in the M1 table. This is not an exception to the If-Match rule for an
existing DELETE route.

## Catalog responses (m1-08)

Single-resource reads and persisted write responses for projects, labels,
statuses, and sections return the resource-version ETag, even after deletion or
archiving. Collections, errors, and dry-run responses remain without ETags. The
header is stored in the idempotency receipt, so replay preserves it without
reading a newer version. A registry probe checks that the ETag matches
`version`, that the response uses `no-store`, that there are no 304s, and that
OpenAPI declares the headers.

### Decisions

- Expose `version` in new status and section responses, but let decoders and
  OpenAPI accept older receipts without it. Do not add a made-up version or
  header to stored bytes.

## Task trash (m1-09)

`DELETE /api/v1/tasks/{id}` and `POST /api/v1/tasks/{id}/restore` honor `If-Match`
and return the ETag of the saved version; deletion and restoration both
increment the version. The registry probe and OpenAPI contract cover both
routes. `POST /api/v1/tasks/bulk` neither returns an ETag nor accepts an
`If-Match` header: operations have their own `ifMatch`, and the header on a bulk
request returns 400 `validation`. `POST /api/v1/audit/{id}/revert` returns an
entity without an ETag because its type depends on the event.
