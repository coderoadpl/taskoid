# ADR-0006: Idempotency-Key on every write, plus natural-key upserts (D6)

Status: Accepted 2026-11-18, M0

Amends: the foundation practice of idempotency by natural key only, with the
processed-events table reserved for inbound webhooks —
[architecture.md §Background jobs and webhooks](../foundation/architecture.md#background-jobs-and-webhooks)
and [architecture.md §Transactions](../foundation/architecture.md#transactions).

Divergence: D6 of [PRD §11.2](../PRD.md)

## Context and why

The foundation has no generic idempotency mechanism. Use-cases are idempotent
where a natural key exists (`ensureMember`, re-granting an admin), and inbound
webhooks dedupe through a processed-events table
([R09 "Pagination, idempotency, concurrency"](../research/09-agentproofarch-foundation.md)).
A plain `POST` that creates a task has no natural key, so a retry creates a
duplicate.

Agents retry on timeouts, and hooks replay their outbox after an unknown outcome
(ADR-0003). Duplicate tasks from agent retries was pain 5 in
[R00](../research/00-owner-pain-points.md), and P3 says that retries never
duplicate. R03 recommends a stored key per request with receipts that outlive the
replay cache [R03 Recommendation](../research/03-agent-native-integration.md).

## Decision

1. Every `POST`, `PATCH`, `PUT` and `DELETE` under `/api/v1` accepts an
   `Idempotency-Key` header (1–255 characters). The CLI, MCP and the native
   outboxes always send one.
2. The server stores `(workspaceId, tokenId or session user, key) → request hash,
   status, response` for 24 h. The record commits in the same atomic statement
   as the domain change (the foundation's MUST-ATOMIC idiom), so a crash can
   never leave a change without its record.
3. Same key and same body: the original response, with `Idempotent-Replayed:
   true`. Same key and a different body: 422 `idempotency_key_reused`. A
   duplicate still in flight: 409 `idempotency_in_progress`.
4. Receipts (key, hash, resulting ids) outlive the 24 h cache by 30 days (31 days
   total). A replay after 24 h returns non-retryable 409 `conflict` with
   `details.reason: "idempotency_receipt_retained"`, never another write.
   `purge_idempotency_records()` clears cached response fields after 24 h and
   deletes receipts after 31 days; it is callable by future JobsPort work, with
   no scheduler in m1-04. Until purge runs, expired receipts remain conservative
   duplicate guards. Errors never become completed receipts.
5. Natural keys still work without a header: `POST /tasks` with an `externalRef`
   is an upsert unique on `(workspace_id, source, id)`, which keeps importers
   idempotent.

## Consequences

- The processed-events pattern the foundation uses for inbound webhooks becomes
  the general write path; inbound webhooks keep their own table.
- Offline-created ids survive replay because the replayed response carries the
  original ids (PRD §10.2).
- Optimistic concurrency is decided in [ADR-0015](0015-etag-if-match-concurrency.md):
  `ETag`/`If-Match` guard versioned writes, not HTTP cache revalidation.
  Tenant JSON stays `no-store`, without `Last-Modified` or 304 responses.

## Enforcement

| Milestone | Enforcer |
|---|---|
| M0 | Nothing changes: no `/api/v1` write exists yet. |
| M1 (US-016), m1-04 | `write-pipeline.integration.test.ts`: `registry write %s replays three times byte-for-byte and creates one resource and event`, `rejects key reuse with another canonical body with 422`, `two concurrent requests with one key never create two resources`, `returns retryable 409 while an identical principal key is locked in flight`, `retains late-replay receipts for 31 days and purges without a scheduler`. `write-pipeline.test.ts` proves one driver round-trip; `config-regression/must-atomic.test.ts` binds rows, audit and receipt to that port. |
| M3 (US-033, US-039) | Golden tests: a replayed hook outbox and a re-run Todoist import both produce zero duplicates. |

## Shared write seam (m1-04)

`planTask(ctx, input, snapshot, reads)` is pure. Its `ChangeSet` carries rows and field-level
audit entries. `executePlan` either returns a dry-run preview without touching the
port, or calls `ProjectCatalog.apply` once with the full plan, request metadata
and exact serialized response. The SQL CTE commits domain rows, the per-tenant
audit counter, audit events and the completed receipt together on both drivers.
The in-flight state is protected by a transaction-scoped try-advisory lock; no
committed unfinished claim survives a crash. A unique scoped receipt claim also
guards a statement whose snapshot predates another request’s commit.

The key is scoped to the session user (`user:<id>`); token principals arrive with
PAT authentication. The request hash covers method, path and canonical JSON
(sorted object keys, ordered arrays, without trimming input fields).
`dry-run leaves tasks audit and receipts unchanged and does not consume its key`
proves the US-023 boundary. Resource templates start on this same seam.

Routes supply the response serializer from `server/app/respond.ts`; core planning
never chooses HTTP statuses, headers or envelopes. Each `domainWrite` passed to
`applyWrite` must use `eligible` and `RETURNING` exactly one row per planned row.
`taskoid_assert_write_count` aborts the entire statement on a mismatch, including
its receipt and audit counter. The integration test `rolls back all effects when
domain RETURNING has %i rows instead of one` covers both missing and extra rows.
Unknown or repeated write-query parameters are validation errors, never ignored
preview intent. Registry replay fixtures also exercise dry runs before applying.

## Zadania i etykiety (m1-07)

Naturalny klucz `externalRefs(source, id)` działa w obrębie workspace bez
nagłówka Idempotency-Key: istniejące zadanie wraca z HTTP 200, bez drugiego
zapisu i audytu. Wspólny licznik rewizji workspace zabezpiecza snapshot planu;
po konflikcie odczyt i plan powstają ponownie. Licznik projektu, nowe zadanie,
indeks zewnętrznych odwołań, audyt i receipt zapisują się w jednym CTE.
Podgląd nie rezerwuje ref ani klucza idempotencji.

Dowód: `tasks-labels.integration.test.ts` sprawdza dwanaście równoległych
utworzeń (kolejne, różne refy) oraz dwanaście równoległych upsertów
(jedno zadanie i jedno zdarzenie). Korpus wszystkich zapisów API obejmuje
również tworzenie, zmianę i usunięcie etykiety.
